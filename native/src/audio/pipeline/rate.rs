//! A stream of mono samples brought from one rate to another, 10 ms of input at a time.

use std::collections::VecDeque;

use ringbuf::traits::Consumer;
use rubato::Resampler;
use rubato::audioadapter_buffers::direct::InterleavedSlice;

pub struct Rate {
    /// None where the two rates are the same.
    filter: Option<Filter>,
    ready: VecDeque<f32>,
}

struct Filter {
    sinc: rubato::Async<f32>,
    waiting: VecDeque<f32>,
    out: Vec<f32>,
}

impl Rate {
    pub fn new(from: u32, to: u32) -> anyhow::Result<Self> {
        let filter = (from != to)
            .then(|| {
                let sinc = rubato::Async::new_sinc(
                    f64::from(to) / f64::from(from),
                    1.0,
                    &rubato::SincInterpolationParameters::default(),
                    from.div_ceil(100) as usize,
                    1,
                    rubato::FixedAsync::Input,
                )
                .map_err(|error| anyhow::anyhow!("no resampler from {from} to {to} Hz: {error}"))?;
                anyhow::Ok(Filter {
                    out: vec![0.0; sinc.output_frames_max()],
                    waiting: VecDeque::new(),
                    sinc,
                })
            })
            .transpose()?;
        Ok(Self {
            filter,
            ready: VecDeque::new(),
        })
    }

    pub fn feed(&mut self, samples: &[f32]) -> anyhow::Result<()> {
        let Some(filter) = &mut self.filter else {
            self.ready.extend(samples);
            return Ok(());
        };
        filter.waiting.extend(samples);
        let failed = |_| anyhow::anyhow!("resampler buffers do not fit");
        loop {
            let chunk = filter.sinc.input_frames_next();
            if filter.waiting.len() < chunk {
                return Ok(());
            }
            let input = InterleavedSlice::new(&filter.waiting.make_contiguous()[..chunk], 1, chunk)
                .map_err(failed)?;
            let room = filter.out.len();
            let mut output = InterleavedSlice::new_mut(&mut filter.out, 1, room).map_err(failed)?;
            let (used, made) = filter
                .sinc
                .process_into_buffer(&input, &mut output, None)
                .map_err(|error| anyhow::anyhow!("resampling failed: {error}"))?;
            filter.waiting.drain(..used);
            self.ready.extend(&filter.out[..made]);
        }
    }

    /// Everything a device has left in its ring.
    pub fn feed_from(&mut self, ring: &mut impl Consumer<Item = f32>) -> anyhow::Result<()> {
        let mut samples = [0.0; 4_096];
        loop {
            match ring.pop_slice(&mut samples) {
                0 => return Ok(()),
                read => self.feed(&samples[..read])?,
            }
        }
    }

    /// Brings out what is still inside, by feeding silence: the rest of the last chunk, and one
    /// more, which is longer than the filter keeps anything back (128 samples of its input).
    pub fn finish(&mut self) -> anyhow::Result<()> {
        let Some(filter) = &self.filter else {
            return Ok(());
        };
        let chunk = filter.sinc.input_frames_next();
        let short = (chunk - filter.waiting.len() % chunk) % chunk;
        self.feed(&vec![0.0; short + chunk])
    }

    pub fn reset(&mut self) {
        self.ready.clear();
        if let Some(filter) = &mut self.filter {
            filter.waiting.clear();
            filter.sinc.reset();
        }
    }

    #[cfg(test)]
    pub fn ready(&self) -> usize {
        self.ready.len()
    }

    /// The oldest `count` of what is ready, or all of it where that is less.
    pub fn take(&mut self, count: usize) -> impl Iterator<Item = f32> + '_ {
        self.ready.drain(..count.min(self.ready.len()))
    }

    /// The next `N` samples, once there are that many.
    pub fn block<const N: usize>(&mut self) -> Option<[f32; N]> {
        if self.ready.len() < N {
            return None;
        }
        let mut block = [0.0; N];
        for (slot, sample) in block.iter_mut().zip(self.ready.drain(..N)) {
            *slot = sample;
        }
        Some(block)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::SPEAKER_RATES;
    use super::*;

    fn all(rate: &mut Rate) -> Vec<f32> {
        rate.take(usize::MAX).collect()
    }

    #[test]
    fn what_is_not_taken_stays_in_order() {
        let mut rate = Rate::new(48_000, 48_000).unwrap();
        rate.feed(&[1.0, 2.0, 3.0, 4.0]).unwrap();
        assert_eq!(rate.take(0).count(), 0);
        assert_eq!(rate.take(2).collect::<Vec<_>>(), [1.0, 2.0]);
        assert_eq!(rate.block::<3>(), None);
        assert_eq!(rate.block::<2>(), Some([3.0, 4.0]));
        rate.finish().unwrap();
        assert_eq!(rate.ready(), 0);
    }

    #[test]
    fn finishing_brings_out_everything_and_leaves_silence_behind() {
        for to in SPEAKER_RATES {
            // Just short of, just past and exactly a whole number of chunks.
            for length in [2_399, 2_401, 2_400, 2_477] {
                let mut rate = Rate::new(24_000, to).unwrap();
                rate.feed(&vec![0.5; length]).unwrap();
                let expected = (length as f64 * f64::from(to) / 24_000.0) as usize;
                assert!(rate.ready() < expected, "nothing was held back");
                rate.finish().unwrap();
                assert!(rate.ready() >= expected, "{length} samples at {to} Hz");
                all(&mut rate);
                rate.feed(&[0.0; 2_400]).unwrap();
                assert!(all(&mut rate).iter().all(|sample| sample.abs() < 1e-4));
            }
        }
    }

    #[test]
    fn after_a_reset_it_is_as_new() {
        for to in SPEAKER_RATES {
            let mut used = Rate::new(48_000, to).unwrap();
            used.feed(&[1.0; 4_801]).unwrap();
            used.reset();
            assert_eq!(used.ready(), 0);
            let mut new = Rate::new(48_000, to).unwrap();
            used.feed(&[0.25; 4_800]).unwrap();
            new.feed(&[0.25; 4_800]).unwrap();
            assert_eq!(all(&mut used), all(&mut new), "to {to} Hz");
        }
    }
}
