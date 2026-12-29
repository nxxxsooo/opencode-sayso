//! What the devices' callbacks do, apart from any device: nothing here blocks, and nothing
//! allocates once it is made.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

use cpal::FromSample;
use cpal::Sample;
use ringbuf::HeapCons;
use ringbuf::HeapProd;
use ringbuf::traits::Consumer;
use ringbuf::traits::Observer;
use ringbuf::traits::Producer;

/// A request that what waits to be played be dropped: the processing side asks, and the
/// speaker's callback answers once it has.
#[derive(Default)]
pub struct Flush(AtomicBool);

impl Flush {
    pub fn ask(&self) {
        self.0.store(true, Ordering::Release);
    }

    /// Asked for, and not yet done.
    pub fn pending(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }

    fn done(&self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Mixes interleaved frames of the microphone down to one channel. What the ring has no room
/// for is lost.
pub fn capture<T>(data: &[T], channels: usize, ring: &mut HeapProd<f32>)
where
    T: Sample,
    f32: FromSample<T>,
{
    ring.push_iter(data.chunks(channels.max(1)).map(|frame| {
        let sum: f32 = frame.iter().map(|sample| sample.to_sample::<f32>()).sum();
        sum / frame.len() as f32
    }));
}

/// The speaker's side: takes speech from its ring, and reports what it gave the device.
pub struct Renderer {
    to_play: HeapCons<f32>,
    played: HeapProd<f32>,
    flush: Arc<Flush>,
    /// Some while nothing is being played: for how many samples something has been waiting.
    holding: Option<usize>,
    /// Waiting this much, or this long, starts the playing.
    enough: usize,
    patience: usize,
}

impl Renderer {
    pub fn new(
        to_play: HeapCons<f32>,
        played: HeapProd<f32>,
        flush: Arc<Flush>,
        rate: u32,
    ) -> Self {
        Self {
            to_play,
            played,
            flush,
            holding: Some(0),
            enough: rate as usize * 60 / 1000,
            patience: rate as usize / 10,
        }
    }

    /// Fills `out` with one channel of what is to be heard next.
    pub fn render(&mut self, out: &mut [f32]) {
        if self.flush.pending() {
            self.to_play.clear();
            self.holding = Some(0);
            self.flush.done();
        }
        if let Some(waited) = self.holding {
            let waiting = self.to_play.occupied_len();
            let waited = if waiting == 0 {
                0
            } else {
                waited.saturating_add(out.len())
            };
            let start = waiting > 0 && (waiting >= self.enough || waited >= self.patience);
            self.holding = (!start).then_some(waited);
        }
        let mut read = 0;
        if self.holding.is_none() {
            read = self.to_play.pop_slice(out);
            if read < out.len() && (read == 0 || self.to_play.is_empty()) {
                self.holding = Some(0);
            }
        }
        out[read..].fill(0.0);
        self.played.push_slice(out);
    }

    /// Fills interleaved frames for a device, every channel alike. `mono` is room for one
    /// channel, which does not grow while the buffer fits in what it was made with.
    pub fn fill<T>(&mut self, data: &mut [T], channels: usize, mono: &mut Vec<f32>)
    where
        T: Sample + FromSample<f32>,
    {
        let channels = channels.max(1);
        mono.resize(data.len() / channels, 0.0);
        self.render(mono);
        for (frame, sample) in data.chunks_mut(channels).zip(mono.iter()) {
            frame.fill(T::from_sample(sample.clamp(-1.0, 1.0)));
        }
    }
}

#[cfg(test)]
mod tests {
    use ringbuf::HeapRb;
    use ringbuf::traits::Split;

    use super::*;

    const RATE: u32 = 384_000;
    /// Frames to a callback: from a third of a millisecond to a tenth of a second.
    const SIZES: [usize; 5] = [128, 512, 4_096, 8_192, 38_400];

    struct Speaker {
        ring: HeapProd<f32>,
        renderer: Renderer,
        reference: HeapCons<f32>,
        flush: Arc<Flush>,
    }

    fn speaker(rate: u32) -> Speaker {
        let (ring, to_play) = HeapRb::<f32>::new(rate as usize * 4).split();
        let (played, reference) = HeapRb::<f32>::new(rate as usize).split();
        let flush = Arc::new(Flush::default());
        Speaker {
            ring,
            renderer: Renderer::new(to_play, played, flush.clone(), rate),
            reference,
            flush,
        }
    }

    /// Samples that say where they are, within full scale.
    fn marked(count: usize) -> Vec<f32> {
        (0..count)
            .map(|index| 0.1 + (index % 9_973) as f32 / 20_000.0)
            .collect()
    }

    #[test]
    fn speech_plays_whole_and_in_order_whatever_the_callback_size() {
        for size in SIZES {
            let mut speaker = speaker(RATE);
            let speech = marked(RATE as usize);
            speaker.ring.push_slice(&speech);
            let mut mono = Vec::with_capacity(RATE as usize);
            let room = mono.as_ptr();
            let mut data = vec![0.0f32; size * 2];
            let mut heard: Vec<f32> = Vec::new();
            let mut reference: Vec<f32> = Vec::new();
            while heard.len() < speech.len() {
                speaker.renderer.fill(&mut data, 2, &mut mono);
                heard.extend(data.iter().step_by(2));
                reference.extend(speaker.reference.pop_iter());
            }
            assert_eq!(heard[..speech.len()], speech[..], "at {size} frames");
            assert!(heard[speech.len()..].iter().all(|sample| *sample == 0.0));
            assert_eq!(reference, heard, "at {size} frames");
            assert_eq!(mono.as_ptr(), room, "the callback allocated");
        }
    }

    #[test]
    fn playing_starts_at_sixty_milliseconds_waiting_or_a_hundred_waited() {
        let ms = RATE as usize / 1000;
        for size in SIZES {
            let mut out = vec![0.0; size];
            let mut enough = speaker(RATE);
            enough.ring.push_slice(&vec![0.5; 60 * ms]);
            enough.renderer.render(&mut out);
            assert_eq!(out[0], 0.5, "at {size} frames");

            let mut short = speaker(RATE);
            short.ring.push_slice(&vec![0.5; 20 * ms]);
            let mut silent = 0;
            loop {
                short.renderer.render(&mut out);
                if out[0] != 0.0 {
                    break;
                }
                silent += size;
            }
            assert_eq!(silent, (100 * ms).div_ceil(size) * size - size);
            let first = size.min(20 * ms);
            assert!(out[..first].iter().all(|sample| *sample == 0.5));
            assert!(out[first..].iter().all(|sample| *sample == 0.0));
        }
    }

    #[test]
    fn running_dry_waits_again_before_playing() {
        let ms = RATE as usize / 1000;
        let mut speaker = speaker(RATE);
        let mut out = vec![0.0; 10 * ms];
        speaker.ring.push_slice(&vec![0.5; 65 * ms]);
        for _ in 0..7 {
            speaker.renderer.render(&mut out);
        }
        // The last of it, padded with silence.
        assert_eq!((out[5 * ms - 1], out[5 * ms]), (0.5, 0.0));
        speaker.ring.push_slice(&vec![0.5; 10 * ms]);
        speaker.renderer.render(&mut out);
        assert!(out.iter().all(|sample| *sample == 0.0));
    }

    #[test]
    fn a_clear_empties_the_ring_before_it_is_acknowledged() {
        for size in SIZES {
            let mut speaker = speaker(RATE);
            speaker.ring.push_slice(&marked(RATE as usize));
            let mut out = vec![0.0; size];
            speaker.renderer.render(&mut out);
            speaker.flush.ask();
            speaker.renderer.render(&mut out);
            assert!(!speaker.flush.pending());
            assert!(speaker.ring.is_empty());
            assert!(out.iter().all(|sample| *sample == 0.0));
        }
    }

    #[test]
    fn every_channel_of_the_speaker_gets_the_same() {
        let mut speaker = speaker(RATE);
        speaker.ring.push_slice(&vec![2.0; RATE as usize / 10]);
        let mut data = vec![7_i16; 512 * 8];
        speaker.renderer.fill(&mut data, 8, &mut Vec::new());
        // Held within full scale.
        assert!(data.iter().all(|sample| *sample == i16::MAX));
    }

    #[test]
    fn channels_are_mixed_to_one_and_a_full_ring_loses_the_rest() {
        let (mut ring, mut taken) = HeapRb::<f32>::new(3).split();
        // Six channels, four frames.
        let data: Vec<f32> = (0..24)
            .map(|index| (index / 6) as f32 * 0.1 + if index % 6 == 0 { 0.6 } else { 0.0 })
            .collect();
        capture(&data, 6, &mut ring);
        let mixed: Vec<f32> = taken.pop_iter().collect();
        assert_eq!(mixed.len(), 3);
        for (frame, sample) in mixed.iter().enumerate() {
            assert!((sample - (frame as f32 * 0.1 + 0.1)).abs() < 1e-6);
        }
        capture(&[i16::MIN, 0, 16_384, 16_384], 2, &mut ring);
        assert_eq!(taken.pop_iter().collect::<Vec<_>>(), [-0.5, 0.5]);
        capture(&[0_u16, u16::MAX / 2 + 1], 1, &mut ring);
        assert_eq!(taken.pop_iter().collect::<Vec<_>>(), [-1.0, 0.0]);
    }
}
