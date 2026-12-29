//! The microphone on its way to the plugin: brought to the processing rate, measured as the
//! device gave it, and sent in 20 ms frames of PCM16 at the wire rate.

use ringbuf::traits::Consumer;

use super::BLOCK;
use super::RATE;
use super::WIRE_RATE;
use super::level::InputLevel;
use super::level::Level;
use super::rate::Rate;

/// 20 ms at the wire rate.
const FRAME: usize = 480;

pub struct Microphone {
    taken: Rate,
    going: Rate,
    muted: bool,
    pub input: InputLevel,
    pub sent: Level,
}

impl Microphone {
    pub fn new(device_rate: u32, muted: bool) -> anyhow::Result<Self> {
        Ok(Self {
            taken: Rate::new(device_rate, RATE)?,
            going: Rate::new(RATE, WIRE_RATE)?,
            muted,
            input: InputLevel::default(),
            sent: Level::default(),
        })
    }

    /// Another device from here on: nothing of the one before is measured with it or sent
    /// after this.
    pub fn change(&mut self, device_rate: u32) -> anyhow::Result<()> {
        self.taken = Rate::new(device_rate, RATE)?;
        self.going.reset();
        self.input = InputLevel::default();
        Ok(())
    }

    pub fn take_in(
        &mut self,
        device: &mut impl Consumer<Item = f32>,
        muted: bool,
    ) -> anyhow::Result<()> {
        self.taken.feed_from(device)?;
        if muted != self.muted {
            self.going.reset();
            self.muted = muted;
        }
        Ok(())
    }

    /// The next 10 ms, as the device gave them.
    pub fn block(&mut self) -> Option<[f32; BLOCK]> {
        let block = self.taken.block()?;
        self.input.add(&block);
        Some(block)
    }

    /// Sends a cleaned block on. Muted, and where it is not a number, silence goes instead.
    pub fn send(
        &mut self,
        mut block: [f32; BLOCK],
        send: &mut impl FnMut(Vec<u8>),
    ) -> anyhow::Result<()> {
        if self.muted || !block.iter().all(|sample| sample.is_finite()) {
            block = [0.0; BLOCK];
        } else {
            self.sent.add(&block);
        }
        self.going.feed(&block)?;
        while let Some(frame) = self.going.block::<FRAME>() {
            send(pcm16(&frame));
        }
        Ok(())
    }
}

/// Little-endian 16-bit, held within full scale.
fn pcm16(samples: &[f32]) -> Vec<u8> {
    samples
        .iter()
        .map(|sample| (sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16)
        .flat_map(i16::to_le_bytes)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frames(microphone: &mut Microphone, blocks: usize) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        for _ in 0..blocks {
            let block = std::array::from_fn(|index| (index as f32 / 50.0).sin());
            microphone
                .send(block, &mut |frame| frames.push(frame))
                .unwrap();
        }
        frames
    }

    #[test]
    fn frames_are_whole_and_keep_pace() {
        let mut microphone = Microphone::new(RATE, false).unwrap();
        let frames = frames(&mut microphone, 500);
        assert!(frames.iter().all(|frame| frame.len() == FRAME * 2));
        // Five seconds in and out, less what the resampler still holds.
        assert!((248..=250).contains(&frames.len()), "{}", frames.len());
    }

    #[test]
    fn muted_it_goes_on_sending_silence() {
        let mut microphone = Microphone::new(RATE, true).unwrap();
        let frames = frames(&mut microphone, 100);
        assert!(frames.len() >= 48);
        assert!(frames.iter().flatten().all(|byte| *byte == 0));
        assert_eq!(microphone.sent.take(), 0.0);
    }

    #[test]
    fn samples_are_little_endian_and_clamped() {
        assert_eq!(pcm16(&[0.0, 2.0, -2.0]), [0, 0, 0xff, 0x7f, 0x01, 0x80]);
    }
}
