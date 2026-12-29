//! What the helper does to the sound of a call, as "Audio pipeline" in docs/architecture.md
//! describes it. It has no thread and reads no clock: whoever owns it services it and says what
//! time it is.

mod canceller;
mod level;
mod microphone;
mod rate;
mod speaker;

use std::time::Duration;

use ringbuf::traits::Observer;

use self::canceller::Canceller;
use self::microphone::Microphone;
use self::speaker::Speaker;
use super::devices::Flush;
use super::devices::Rings;

/// The rate of the audio exchanged with the plugin.
pub const WIRE_RATE: u32 = 24_000;
/// The rate the sound is processed at, and 10 ms of it.
const RATE: u32 = 48_000;
const BLOCK: usize = 480;
const BLOCKS_PER_SERVICE: usize = 2;
const MESSAGES_PER_SERVICE: usize = 64;
/// How long the speaker's device has to empty its ring at an interruption.
const EMPTYING_PATIENCE: Duration = Duration::from_secs(1);

/// What the plugin sends, in its order.
pub enum FromPlugin {
    /// Speech to play, at the wire rate.
    Speech(Vec<i16>),
    /// The user spoke over it: nothing sent before this is to be heard.
    Interrupt,
}

/// What a call's sound is made with.
pub struct Setup {
    pub microphone_rate: u32,
    pub speaker_rate: u32,
    /// The microphone can hear the speaker, so there is an echo to cancel.
    pub acoustic: bool,
    pub auto_gain: bool,
    pub muted: bool,
}

/// How loud it has been, from 0 to 1.
pub struct Levels {
    /// The microphone as the device gave it, and whether that had no sound in it at all.
    pub input: f64,
    pub silent: bool,
    /// The microphone as it was sent.
    pub microphone: f64,
    pub speaker: f64,
}

pub struct Pipeline {
    speaker: Speaker,
    canceller: Canceller,
    microphone: Microphone,
    speaker_rate: u32,
    /// Since when the device has been asked to empty the speaker ring.
    emptying: Option<Duration>,
}

impl Pipeline {
    pub fn new(setup: &Setup) -> anyhow::Result<Self> {
        Ok(Self {
            speaker: Speaker::new(setup.speaker_rate)?,
            canceller: Canceller::new(setup.speaker_rate, setup.acoustic, setup.auto_gain)?,
            microphone: Microphone::new(setup.microphone_rate, setup.muted)?,
            speaker_rate: setup.speaker_rate,
            emptying: None,
        })
    }

    /// Moves along what has arrived, as of `now`: speech towards the speaker, then what the
    /// speaker played to the canceller, then the microphone towards `send`. `receive` gives what
    /// the plugin has sent. Returns how many samples of waiting speech had to be dropped.
    pub fn service(
        &mut self,
        now: Duration,
        rings: &mut Rings,
        device: &Flush,
        receive: impl FnMut() -> Option<FromPlugin>,
        muted: bool,
        mut send: impl FnMut(Vec<u8>),
    ) -> anyhow::Result<usize> {
        // Speech first: a backlog of microphone audio must not delay it.
        let dropped = self.play(now, rings, device, receive)?;
        // Then the reference, so that the microphone is cleaned of the latest echo.
        self.canceller.hear(&mut rings.reference)?;
        self.microphone.take_in(&mut rings.capture, muted)?;
        let waiting = rings.playback.occupied_len() as f64 * 1000.0 / f64::from(self.speaker_rate);
        let delay = (waiting + 20.0).clamp(0.0, 500.0) as i32;
        for _ in 0..BLOCKS_PER_SERVICE {
            let Some(block) = self.microphone.block() else {
                break;
            };
            let clean = self.canceller.clean(&block, delay)?;
            self.microphone.send(clean, &mut send)?;
        }
        Ok(dropped)
    }

    fn play(
        &mut self,
        now: Duration,
        rings: &mut Rings,
        device: &Flush,
        mut receive: impl FnMut() -> Option<FromPlugin>,
    ) -> anyhow::Result<usize> {
        if device.pending() {
            if self
                .emptying
                .is_some_and(|since| now.saturating_sub(since) >= EMPTYING_PATIENCE)
            {
                anyhow::bail!(
                    "the speaker did not drop its audio within a second of being told to"
                );
            }
            return Ok(0);
        }
        self.emptying = None;
        let mut dropped = 0;
        for _ in 0..MESSAGES_PER_SERVICE {
            match receive() {
                Some(FromPlugin::Speech(speech)) => dropped += self.speaker.say(&speech, now),
                Some(FromPlugin::Interrupt) => {
                    self.speaker.forget();
                    device.ask();
                    self.emptying = Some(now);
                    // What follows belongs to the next reply, and waits for the empty ring.
                    return Ok(dropped);
                }
                None => break,
            }
        }
        self.speaker.top_up(&mut rings.playback, now)?;
        Ok(dropped)
    }

    /// The rings' microphone is another one from here on, at this rate.
    pub fn change_microphone(&mut self, rate: u32) -> anyhow::Result<()> {
        self.microphone.change(rate)
    }

    /// The levels since they were last asked for.
    pub fn levels(&mut self) -> Levels {
        let (input, silent) = self.microphone.input.take();
        Levels {
            input,
            silent,
            microphone: self.microphone.sent.take(),
            speaker: self.canceller.speaker.take(),
        }
    }
}

#[cfg(test)]
mod replay;

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;
    use std::sync::Arc;

    use ringbuf::HeapRb;
    use ringbuf::traits::Split;

    use super::super::devices::Renderer;
    use super::*;

    pub(super) const SPEAKER_RATES: [u32; 5] = [44_100, 48_000, 96_000, 192_000, 384_000];

    fn rings(rate: u32) -> (Rings, Renderer, Arc<Flush>) {
        let device = Arc::new(Flush::default());
        let (_, capture) = HeapRb::<f32>::new(96_000).split();
        let (playback, out) = HeapRb::<f32>::new(rate as usize * 4).split();
        let (reference_in, reference) = HeapRb::<f32>::new(rate as usize).split();
        let renderer = Renderer::new(out, reference_in, device.clone(), rate);
        let rings = Rings {
            capture,
            playback,
            reference,
        };
        (rings, renderer, device)
    }

    fn pipeline(rate: u32) -> Pipeline {
        Pipeline::new(&Setup {
            microphone_rate: RATE,
            speaker_rate: rate,
            acoustic: true,
            auto_gain: false,
            muted: false,
        })
        .unwrap()
    }

    #[test]
    fn an_interruption_silences_the_speaker_and_only_what_follows_is_heard() {
        for rate in SPEAKER_RATES {
            let (mut rings, mut renderer, device) = rings(rate);
            let mut pipeline = pipeline(rate);
            let mut from_plugin =
                VecDeque::from([FromPlugin::Speech(vec![8_000; WIRE_RATE as usize * 5])]);
            let mut out = vec![0.0f32; rate as usize / 100];
            let mut at = Duration::ZERO;
            let mut tick = |pipeline: &mut Pipeline,
                            rings: &mut Rings,
                            from_plugin: &mut VecDeque<FromPlugin>| {
                at += Duration::from_millis(10);
                pipeline
                    .service(
                        at,
                        rings,
                        &device,
                        || from_plugin.pop_front(),
                        false,
                        |_| {},
                    )
                    .unwrap();
            };
            for _ in 0..20 {
                tick(&mut pipeline, &mut rings, &mut from_plugin);
                renderer.render(&mut out);
            }
            assert!(out.iter().all(|sample| *sample > 0.1), "at {rate} Hz");

            from_plugin.push_back(FromPlugin::Interrupt);
            from_plugin.push_back(FromPlugin::Speech(vec![0; 4_800]));
            tick(&mut pipeline, &mut rings, &mut from_plugin);
            // Nothing is written before the device has emptied the ring.
            let held = rings.playback.occupied_len();
            tick(&mut pipeline, &mut rings, &mut from_plugin);
            assert_eq!(rings.playback.occupied_len(), held);
            for _ in 0..40 {
                renderer.render(&mut out);
                assert!(
                    out.iter().all(|sample| sample.abs() < 1e-4),
                    "heard at {rate} Hz"
                );
                tick(&mut pipeline, &mut rings, &mut from_plugin);
            }
            assert!(from_plugin.is_empty());
        }
    }

    #[test]
    fn a_speaker_that_never_empties_its_ring_fails_the_call() {
        let (mut rings, _renderer, device) = rings(RATE);
        let mut pipeline = pipeline(RATE);
        let mut from_plugin = Some(FromPlugin::Interrupt);
        let mut at = |millis: u64| {
            pipeline.service(
                Duration::from_millis(millis),
                &mut rings,
                &device,
                || from_plugin.take(),
                false,
                |_| {},
            )
        };
        at(0).unwrap();
        at(999).unwrap();
        let error = at(1_000).unwrap_err();
        assert!(error.to_string().contains("did not drop its audio"));
    }
}
