//! Speech on its way to the speaker. It waits at the wire rate and is brought to the device's
//! only as the ring has room, so a long reply costs little memory and an interruption drops it
//! at once.

use std::collections::VecDeque;
use std::time::Duration;

use ringbuf::HeapProd;
use ringbuf::traits::Observer;
use ringbuf::traits::Producer;

use super::WIRE_RATE;
use super::rate::Rate;

/// The most speech that may wait.
const BACKLOG: usize = WIRE_RATE as usize * 300;
/// How full the ring is kept, in milliseconds: little for an interruption to take back.
const FULL_MS: usize = 100;
/// With the ring this low and nothing new for this long, the utterance is over.
const LOW_MS: usize = 60;
const QUIET: Duration = Duration::from_millis(40);
/// How much of the backlog is converted at a time: 20 ms.
const PIECE: usize = 480;

pub struct Speaker {
    backlog: VecDeque<i16>,
    rate: Rate,
    limit: usize,
    /// The ring's two marks, in samples of the device.
    full: usize,
    low: usize,
    /// The resampler still holds the end of what it was given.
    unfinished: bool,
    last_arrival: Option<Duration>,
}

impl Speaker {
    pub fn new(device_rate: u32) -> anyhow::Result<Self> {
        let per_ms = device_rate as usize / 1000;
        Ok(Self {
            backlog: VecDeque::new(),
            rate: Rate::new(WIRE_RATE, device_rate)?,
            limit: BACKLOG,
            full: per_ms * FULL_MS,
            low: per_ms * LOW_MS,
            unfinished: false,
            last_arrival: None,
        })
    }

    /// Returns how many of the oldest samples no longer had room.
    pub fn say(&mut self, speech: &[i16], now: Duration) -> usize {
        self.last_arrival = Some(now);
        self.backlog.extend(speech);
        let over = self.backlog.len().saturating_sub(self.limit);
        self.backlog.drain(..over);
        over
    }

    pub fn forget(&mut self) {
        self.backlog.clear();
        self.rate.reset();
        self.unfinished = false;
    }

    pub fn top_up(&mut self, ring: &mut HeapProd<f32>, now: Duration) -> anyhow::Result<()> {
        loop {
            let wanted = self
                .full
                .saturating_sub(ring.occupied_len())
                .min(ring.vacant_len());
            let written = ring.push_iter(self.rate.take(wanted));
            if written == wanted {
                return Ok(());
            }
            if !self.backlog.is_empty() {
                let mut piece = [0.0; PIECE];
                let count = PIECE.min(self.backlog.len());
                for (slot, sample) in piece.iter_mut().zip(self.backlog.drain(..count)) {
                    *slot = f32::from(sample) / 32_768.0;
                }
                self.rate.feed(&piece[..count])?;
                self.unfinished = true;
                continue;
            }
            let quiet = self
                .last_arrival
                .is_none_or(|at| now.saturating_sub(at) >= QUIET);
            if !(self.unfinished && quiet && ring.occupied_len() <= self.low) {
                return Ok(());
            }
            self.rate.finish()?;
            self.unfinished = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use ringbuf::HeapCons;
    use ringbuf::HeapRb;
    use ringbuf::traits::Consumer;
    use ringbuf::traits::Split;

    use super::super::tests::SPEAKER_RATES;
    use super::*;

    const TICK: Duration = Duration::from_millis(10);
    /// 440 Hz at this height.
    const HEIGHT: i16 = 8_000;

    fn tone(samples: usize) -> Vec<i16> {
        (0..samples)
            .map(|index| {
                let turns = index as f32 * 440.0 / WIRE_RATE as f32;
                ((turns * std::f32::consts::TAU).sin() * f32::from(HEIGHT)) as i16
            })
            .collect()
    }

    fn ring(rate: u32) -> (HeapProd<f32>, HeapCons<f32>) {
        HeapRb::<f32>::new(rate as usize * 4).split()
    }

    /// A speaker and the ring it fills, with a device that takes 10 ms at a time.
    struct Device {
        speaker: Speaker,
        fills: HeapProd<f32>,
        takes: HeapCons<f32>,
        block: usize,
        now: Duration,
        /// What each block took.
        blocks: Vec<usize>,
        heard: Vec<f32>,
    }

    impl Device {
        fn new(rate: u32) -> Self {
            let (fills, takes) = ring(rate);
            Self {
                speaker: Speaker::new(rate).unwrap(),
                fills,
                takes,
                block: rate as usize / 100,
                now: Duration::ZERO,
                blocks: Vec::new(),
                heard: Vec::new(),
            }
        }

        fn say(&mut self, speech: &[i16]) {
            self.speaker.say(speech, self.now);
        }

        fn run(&mut self, ticks: usize) {
            let mut out = vec![0.0; self.block];
            for _ in 0..ticks {
                self.speaker.top_up(&mut self.fills, self.now).unwrap();
                let read = self.takes.pop_slice(&mut out);
                self.blocks.push(read);
                self.heard.extend_from_slice(&out[..read]);
                self.now += TICK;
            }
        }

        /// Whether all that was said came out without a gap: no block short but the last.
        fn gapless(&self) -> bool {
            let last = self.blocks.iter().rposition(|read| *read > 0).unwrap_or(0);
            self.blocks[..last].iter().all(|read| *read == self.block)
        }
    }

    /// Plays pieces that arrive `ahead` times faster than they play, as a reply does.
    fn play<'a>(rate: u32, pieces: impl IntoIterator<Item = &'a [i16]>, ahead: usize) -> Device {
        let mut device = Device::new(rate);
        let mut pieces = pieces.into_iter().peekable();
        while pieces.peek().is_some() {
            let mut arrived = 0;
            while arrived < WIRE_RATE as usize / 100 * ahead {
                let Some(piece) = pieces.next() else { break };
                device.say(piece);
                arrived += piece.len();
            }
            device.run(1);
        }
        while device.speaker.unfinished || !device.fills.is_empty() {
            device.run(1);
        }
        device
    }

    fn uneven(speech: &[i16]) -> Vec<&[i16]> {
        let mut rest = speech;
        [1, 7, 333, 480, 1_001, 4_099]
            .iter()
            .cycle()
            .map_while(|size: &usize| {
                let (piece, tail) = rest.split_at((*size).min(rest.len()));
                rest = tail;
                (!piece.is_empty()).then_some(piece)
            })
            .collect()
    }

    #[test]
    fn however_speech_is_cut_up_it_plays_the_same() {
        let speech = tone(WIRE_RATE as usize);
        for rate in SPEAKER_RATES.into_iter().chain([WIRE_RATE]) {
            let whole = play(rate, [speech.as_slice()], 2);
            let cut = play(rate, uneven(&speech), 2);
            assert_eq!(whole.heard, cut.heard, "at {rate} Hz");
        }
    }

    #[test]
    fn a_reply_plays_whole_with_no_gap_and_no_jump() {
        let speech = tone(WIRE_RATE as usize * 2);
        for rate in SPEAKER_RATES {
            let device = play(rate, speech.chunks(480), 2);
            assert!(device.gapless(), "a gap at {rate} Hz");
            let expected = rate as usize * 2;
            let length = device.heard.len();
            assert!(
                length >= expected && length < expected + rate as usize / 20,
                "{length} samples for {expected} at {rate} Hz"
            );
            // A dropped or repeated piece would move further in one sample than the tone does.
            let step = f32::from(HEIGHT) / 32_768.0 * 440.0 * std::f32::consts::TAU / rate as f32;
            let furthest = device
                .heard
                .windows(2)
                .map(|pair| (pair[1] - pair[0]).abs())
                .fold(0.0, f32::max);
            assert!(furthest < step * 1.5, "a jump of {furthest} at {rate} Hz");
        }
    }

    #[test]
    fn a_short_pause_in_delivery_ends_nothing() {
        let speech = tone(WIRE_RATE as usize);
        for rate in SPEAKER_RATES {
            let mut device = Device::new(rate);
            device.say(&speech[..PIECE]);
            device
                .speaker
                .top_up(&mut device.fills, device.now)
                .unwrap();
            device.now = QUIET - Duration::from_millis(1);
            device
                .speaker
                .top_up(&mut device.fills, device.now)
                .unwrap();
            assert!(device.speaker.unfinished, "too early to call it the end");
            device.say(&speech[PIECE..]);
            device.run(130);
            assert_eq!(device.heard, play(rate, [speech.as_slice()], 2).heard);
        }
    }

    #[test]
    fn the_end_follows_on_when_the_service_comes_late() {
        for rate in SPEAKER_RATES {
            for extra in (0..60).step_by(5) {
                let mut device = Device::new(rate);
                device.say(&tone(WIRE_RATE as usize / 1000 * (500 + extra)));
                let mut out = vec![0.0; device.block];
                // A busy computer: the device takes 50 ms between one service and the next.
                for _ in 0..20 {
                    device
                        .speaker
                        .top_up(&mut device.fills, device.now)
                        .unwrap();
                    for _ in 0..5 {
                        device.blocks.push(device.takes.pop_slice(&mut out));
                        device.now += TICK;
                    }
                }
                assert!(!device.speaker.unfinished);
                assert!(device.gapless(), "{} ms at {rate} Hz", 500 + extra);
            }
        }
    }

    #[test]
    fn the_end_of_an_utterance_is_heard_and_not_carried_into_the_next() {
        for rate in SPEAKER_RATES {
            // A length that leaves part of a chunk inside the resampler.
            let speech = tone(WIRE_RATE as usize / 10 + 77);
            let length = speech.len() * rate as usize / WIRE_RATE as usize;
            let ms = rate as usize / 1000;
            let mut device = Device::new(rate);
            device.say(&speech);
            device.run(40);
            assert!(!device.speaker.unfinished && device.fills.is_empty());
            let tail = &device.heard[length - 4 * ms..length - 2 * ms];
            assert!(
                tail.iter().any(|sample| sample.abs() > 0.05),
                "at {rate} Hz"
            );
            let before = device.heard.len();
            device.say(&[0; 2_400]);
            device.run(40);
            let next = &device.heard[before..];
            assert!(next.len() >= rate as usize / 10);
            assert!(next.iter().all(|sample| sample.abs() < 1e-4));
        }
    }

    #[test]
    fn the_ring_holds_a_tenth_of_a_second_and_the_rest_waits() {
        for rate in SPEAKER_RATES {
            let mut device = Device::new(rate);
            device.say(&tone(WIRE_RATE as usize * 30));
            device
                .speaker
                .top_up(&mut device.fills, device.now)
                .unwrap();
            assert_eq!(device.fills.occupied_len(), rate as usize / 1000 * FULL_MS);
            assert!(device.speaker.backlog.len() > WIRE_RATE as usize * 29);
            assert!(device.speaker.rate.ready() < rate as usize / 10);
        }
    }

    #[test]
    fn past_its_limit_the_backlog_loses_the_oldest() {
        let mut speaker = Speaker::new(48_000).unwrap();
        speaker.limit = 1_000;
        let now = Duration::ZERO;
        assert_eq!(speaker.say(&[1; 900], now), 0);
        assert_eq!(speaker.say(&[2; 300], now), 200);
        assert_eq!(speaker.backlog.len(), 1_000);
        assert_eq!(speaker.backlog.front(), Some(&1));
        assert_eq!(speaker.backlog.back(), Some(&2));
        assert_eq!(speaker.say(&[3; 5_000], now), 5_000);
        assert!(speaker.backlog.iter().all(|sample| *sample == 3));
    }
}
