//! The microphone a call listens to: the system's default input, for as long as that is the
//! same one, and then whatever has become it.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;

use ringbuf::HeapCons;

use super::EndpointInfo;
use super::worker::Worker;

/// How often the default input is compared with the one that is open.
const LOOK_EVERY: Duration = Duration::from_millis(500);
/// How long a new default has to stay the same before it is opened.
const SETTLE: Duration = Duration::from_secs(1);
/// How long after one that did not open it is tried again.
const RETRY_EVERY: Duration = Duration::from_secs(3);

/// The system's microphones, or a test's.
pub trait Microphones: Send + Sync {
    /// What tells the default input from any other; None where there is none.
    fn default_id(&self) -> Option<String>;
    /// Opens the default input. Nothing is started once `cancelled` is set.
    fn open(&self, cancelled: &Arc<AtomicBool>) -> anyhow::Result<Microphone>;
}

/// An open microphone. Dropping `stream` closes it.
pub struct Microphone {
    pub id: Option<String>,
    pub info: EndpointInfo,
    pub ring: HeapCons<f32>,
    /// Set by the stream when it will deliver no more, or not as it was opened.
    pub lost: Arc<AtomicBool>,
    pub stream: Worker,
}

/// A microphone that has taken another's place.
pub struct Changed {
    pub info: EndpointInfo,
    pub ring: HeapCons<f32>,
}

/// What is held of the open microphone once its ring is in use.
struct Open {
    id: Option<String>,
    lost: Arc<AtomicBool>,
    _stream: Worker,
}

impl Open {
    fn new(microphone: Microphone) -> (Self, Changed) {
        let Microphone {
            id,
            info,
            ring,
            lost,
            stream,
        } = microphone;
        let open = Self {
            id,
            lost,
            _stream: stream,
        };
        (open, Changed { info, ring })
    }
}

/// Decides, each time it is looked at, whether another microphone is to be opened.
struct Follower {
    microphones: Arc<dyn Microphones>,
    open: Open,
    /// The default that is to be opened, and since when it has been the default.
    wanted: Option<(Option<String>, Duration)>,
    /// When the wanted one last did not open.
    failed: Option<Duration>,
}

impl Follower {
    fn look(&mut self, now: Duration, cancelled: &Arc<AtomicBool>) -> Option<Changed> {
        let default = self.microphones.default_id();
        let lost = self.open.lost.load(Ordering::Acquire);
        // With no default at all, one that still delivers is better than none.
        if !lost && (default.is_none() || default == self.open.id) {
            self.wanted = None;
            return None;
        }
        match &self.wanted {
            Some((wanted, since)) if *wanted == default => {
                if now.saturating_sub(*since) < SETTLE {
                    return None;
                }
            }
            _ => {
                self.wanted = Some((default, now));
                self.failed = None;
                return None;
            }
        }
        if self
            .failed
            .is_some_and(|at| now.saturating_sub(at) < RETRY_EVERY)
        {
            return None;
        }
        match self.microphones.open(cancelled) {
            Ok(microphone) => {
                let (open, changed) = Open::new(microphone);
                self.open = open;
                self.wanted = None;
                self.failed = None;
                Some(changed)
            }
            Err(_) => {
                self.failed = Some(now);
                None
            }
        }
    }
}

/// An open microphone that follows the default, on a thread of its own.
pub struct Followed {
    worker: Worker,
    changes: mpsc::Receiver<Changed>,
}

impl Followed {
    /// Opens the default input, and returns it with what follows it from then on.
    pub fn open(
        microphones: Arc<dyn Microphones>,
    ) -> anyhow::Result<(Self, EndpointInfo, HeapCons<f32>)> {
        let first = microphones.open(&Arc::default())?;
        let (open, Changed { info, ring }) = Open::new(first);
        let mut follower = Follower {
            microphones,
            open,
            wanted: None,
            failed: None,
        };
        let (changed, changes) = mpsc::channel();
        let worker = Worker::spawn("audio-follow", move |stop| {
            let began = Instant::now();
            loop {
                std::thread::park_timeout(LOOK_EVERY);
                if stop.load(Ordering::Acquire) {
                    break;
                }
                if let Some(change) = follower.look(began.elapsed(), stop) {
                    let _ = changed.send(change);
                }
            }
        })?;
        Ok((Self { worker, changes }, info, ring))
    }

    /// The latest microphone to have taken over since this was last asked.
    pub fn changed(&self) -> Option<Changed> {
        self.changes.try_iter().last()
    }

    /// Has the microphone closed, without waiting for it.
    pub fn close(&self) {
        self.worker.ask_to_stop();
    }
}

#[cfg(test)]
pub mod fake {
    //! Microphones that a test plugs in, switches and unplugs.

    use std::sync::Mutex;

    use ringbuf::HeapRb;
    use ringbuf::traits::Producer;
    use ringbuf::traits::Split;

    use super::*;

    #[derive(Default)]
    pub struct State {
        pub default: Option<&'static str>,
        /// The names of those that do not open.
        pub broken: Vec<&'static str>,
        /// Every one that was opened, in order.
        pub opened: Vec<&'static str>,
        /// The ones open now.
        pub open: Vec<&'static str>,
        /// The `lost` flag of the latest opened.
        pub lost: Arc<AtomicBool>,
    }

    #[derive(Clone, Default)]
    pub struct Fake(pub Arc<Mutex<State>>);

    impl Fake {
        pub fn new(default: &'static str) -> Self {
            let fake = Self::default();
            fake.switch(default);
            fake
        }

        pub fn switch(&self, to: &'static str) {
            self.0.lock().unwrap().default = Some(to);
        }

        pub fn opened(&self) -> Vec<&'static str> {
            self.0.lock().unwrap().opened.clone()
        }

        pub fn open_now(&self) -> Vec<&'static str> {
            self.0.lock().unwrap().open.clone()
        }
    }

    /// The height of what each delivers, so that what arrives says where it is from.
    pub fn height(name: &str) -> f32 {
        if name == "built-in" { 0.0 } else { 0.25 }
    }

    impl Microphones for Fake {
        fn default_id(&self) -> Option<String> {
            self.0.lock().unwrap().default.map(Into::into)
        }

        fn open(&self, _cancelled: &Arc<AtomicBool>) -> anyhow::Result<Microphone> {
            let mut state = self.0.lock().unwrap();
            let name = state
                .default
                .ok_or_else(|| anyhow::anyhow!("no microphone found"))?;
            anyhow::ensure!(!state.broken.contains(&name), "{name} does not open");
            state.opened.push(name);
            state.open.push(name);
            let lost = Arc::new(AtomicBool::new(false));
            state.lost = lost.clone();
            let rate = if name == "built-in" { 48_000 } else { 44_100 };
            let (mut feed, ring) = HeapRb::<f32>::new(rate as usize * 2).split();
            let shared = self.0.clone();
            let dead = lost.clone();
            // A tone of 440 Hz, 10 ms at a time, until it is lost.
            let stream = Worker::spawn("fake-microphone", move |stop| {
                let mut at = 0u32;
                while !stop.load(Ordering::Acquire) {
                    if !dead.load(Ordering::Acquire) {
                        let block: Vec<f32> = (0..rate / 100)
                            .map(|index| {
                                let turns = (at + index) as f32 * 440.0 / rate as f32;
                                (turns * std::f32::consts::TAU).sin() * height(name)
                            })
                            .collect();
                        at += rate / 100;
                        feed.push_slice(&block);
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
                let mut state = shared.lock().unwrap();
                let index = state.open.iter().position(|open| *open == name).unwrap();
                state.open.remove(index);
            })?;
            let channels = 1;
            Ok(Microphone {
                id: Some(name.into()),
                info: EndpointInfo {
                    name: name.into(),
                    rate,
                    channels,
                },
                ring,
                lost,
                stream,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fake::Fake;
    use super::*;

    /// A follower that is looked at when the test says, as its thread does.
    struct Watched {
        fake: Fake,
        follower: Follower,
        now: Duration,
    }

    impl Watched {
        fn new() -> Self {
            let fake = Fake::new("built-in");
            let (open, _) = Open::new(fake.open(&Arc::default()).unwrap());
            let follower = Follower {
                microphones: Arc::new(fake.clone()),
                open,
                wanted: None,
                failed: None,
            };
            Self {
                fake,
                follower,
                now: Duration::ZERO,
            }
        }

        /// Looks for this long, and returns the names of what took over.
        fn look(&mut self, millis: u64) -> Vec<String> {
            let mut took_over = Vec::new();
            for _ in 0..millis / LOOK_EVERY.as_millis() as u64 {
                self.now += LOOK_EVERY;
                let change = self.follower.look(self.now, &Arc::default());
                took_over.extend(change.map(|change| change.info.name));
            }
            took_over
        }
    }

    #[test]
    fn a_new_default_takes_over_once_it_has_settled() {
        let mut watched = Watched::new();
        assert!(watched.look(10_000).is_empty());
        watched.fake.switch("headset");
        assert!(watched.look(1_000).is_empty());
        assert_eq!(watched.fake.open_now(), ["built-in"]);
        assert_eq!(watched.look(500), ["headset"]);
        // The old one is closed once the new one is open.
        assert_eq!(watched.fake.open_now(), ["headset"]);
        assert!(watched.look(10_000).is_empty());

        watched.fake.switch("built-in");
        assert_eq!(watched.look(2_000), ["built-in"]);
    }

    #[test]
    fn a_change_taken_back_opens_nothing() {
        let mut watched = Watched::new();
        watched.fake.switch("headset");
        watched.look(1_000);
        watched.fake.switch("built-in");
        assert!(watched.look(10_000).is_empty());
        assert_eq!(watched.fake.opened(), ["built-in"]);
    }

    #[test]
    fn a_burst_of_changes_ends_on_the_last() {
        let mut watched = Watched::new();
        for name in ["headset", "built-in", "headset", "usb"] {
            watched.fake.switch(name);
            assert!(watched.look(500).is_empty());
        }
        assert_eq!(watched.look(5_000), ["usb"]);
        assert_eq!(watched.fake.opened(), ["built-in", "usb"]);
    }

    #[test]
    fn one_that_does_not_open_leaves_the_old_and_is_tried_again_now_and_then() {
        let mut watched = Watched::new();
        watched.fake.0.lock().unwrap().broken = vec!["headset"];
        watched.fake.switch("headset");
        assert!(watched.look(10_000).is_empty());
        assert_eq!(watched.fake.open_now(), ["built-in"]);
        let tried = watched.follower.failed.unwrap();
        assert!(watched.look(2_500).is_empty());
        assert!(watched.now - tried < RETRY_EVERY * 2);
        watched.fake.0.lock().unwrap().broken.clear();
        assert_eq!(watched.look(3_000), ["headset"]);
    }

    #[test]
    fn a_lost_one_is_replaced_or_opened_again() {
        let mut watched = Watched::new();
        // Invalid where it is, as after a change of its rate.
        watched
            .fake
            .0
            .lock()
            .unwrap()
            .lost
            .store(true, Ordering::Release);
        assert_eq!(watched.look(2_000), ["built-in"]);

        // Gone, with nothing to take its place for a while.
        {
            let mut state = watched.fake.0.lock().unwrap();
            state.default = None;
            state.lost.store(true, Ordering::Release);
        }
        assert!(watched.look(10_000).is_empty());
        watched.fake.switch("headset");
        assert_eq!(watched.look(2_000), ["headset"]);
    }

    #[test]
    fn with_no_default_one_that_delivers_stays() {
        let mut watched = Watched::new();
        watched.fake.0.lock().unwrap().default = None;
        assert!(watched.look(10_000).is_empty());
        assert_eq!(watched.fake.open_now(), ["built-in"]);
    }

    #[test]
    fn closed_it_opens_nothing_more() {
        let fake = Fake::new("built-in");
        let (followed, _, _ring) = Followed::open(Arc::new(fake.clone())).unwrap();
        followed.close();
        fake.switch("headset");
        std::thread::sleep(SETTLE + LOOK_EVERY * 3);
        assert_eq!(fake.opened(), ["built-in"]);
        assert!(fake.open_now().is_empty());
        assert!(followed.changed().is_none());
    }
}
