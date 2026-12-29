//! Echo cancellation, noise suppression, the high-pass filter and, where asked for, automatic
//! gain (sonora), with what the speaker played as the echo's reference.

use ringbuf::traits::Consumer;
use sonora::AudioProcessing;
use sonora::StreamConfig;
use sonora::config::AdaptiveDigital;
use sonora::config::EchoCanceller;
use sonora::config::GainController2;
use sonora::config::HighPassFilter;
use sonora::config::NoiseSuppression;
use sonora::config::NoiseSuppressionLevel;

use super::BLOCK;
use super::BLOCKS_PER_SERVICE;
use super::RATE;
use super::level::Level;
use super::rate::Rate;

/// What is done to the microphone. Echo is taken out only where it can hear the speaker.
fn settings(acoustic: bool, auto_gain: bool) -> sonora::Config {
    // Calls are often made with music or a television on.
    let noise = NoiseSuppression {
        level: NoiseSuppressionLevel::High,
        ..Default::default()
    };
    // It also raises talk across the room to the user's own level.
    let gain = || GainController2 {
        adaptive_digital: Some(AdaptiveDigital::default()),
        ..Default::default()
    };
    sonora::Config {
        noise_suppression: Some(noise),
        echo_canceller: acoustic.then(EchoCanceller::default),
        gain_controller2: auto_gain.then(gain),
        high_pass_filter: Some(HighPassFilter::default()),
        ..Default::default()
    }
}

pub struct Canceller {
    processing: AudioProcessing,
    reference: Rate,
    /// Measured where the canceller hears it, not as speech arrives in bursts.
    pub speaker: Level,
}

impl Canceller {
    pub fn new(speaker_rate: u32, acoustic: bool, auto_gain: bool) -> anyhow::Result<Self> {
        let processing = AudioProcessing::builder()
            .config(settings(acoustic, auto_gain))
            .capture_config(StreamConfig::new(RATE, 1))
            .render_config(StreamConfig::new(RATE, 1))
            .build();
        Ok(Self {
            processing,
            reference: Rate::new(speaker_rate, RATE)?,
            speaker: Level::default(),
        })
    }

    /// Takes what the speaker played.
    pub fn hear(&mut self, played: &mut impl Consumer<Item = f32>) -> anyhow::Result<()> {
        self.reference.feed_from(played)?;
        for _ in 0..BLOCKS_PER_SERVICE {
            let Some(block) = self.reference.block::<BLOCK>() else {
                break;
            };
            self.speaker.add(&block);
            self.processing
                .process_render_f32(&[&block], &mut [&mut [0.0; BLOCK]])
                .map_err(|_| anyhow::anyhow!("the echo reference was not taken"))?;
        }
        Ok(())
    }

    /// A block of the microphone, cleaned. `delay` is how long in milliseconds what was
    /// written for the speaker takes to be heard.
    pub fn clean(&mut self, block: &[f32; BLOCK], delay: i32) -> anyhow::Result<[f32; BLOCK]> {
        // Out of range only if the clamp at the caller is wrong.
        let _ = self.processing.set_stream_delay_ms(delay);
        let mut clean = [0.0; BLOCK];
        self.processing
            .process_capture_f32(&[block], &mut [&mut clean])
            .map_err(|_| anyhow::anyhow!("the microphone audio was not processed"))?;
        Ok(clean)
    }
}

#[cfg(test)]
mod tests {
    use ringbuf::HeapRb;
    use ringbuf::traits::Producer;
    use ringbuf::traits::Split;

    use super::super::tests::SPEAKER_RATES;
    use super::*;

    /// The loudest sample in the last of eight seconds of talk across the room, about -46 dBFS
    /// in bursts like syllables.
    fn loudest_of_a_quiet_voice(auto_gain: bool) -> f32 {
        let mut canceller = Canceller::new(RATE, false, auto_gain).unwrap();
        let voice: [f32; BLOCK] = std::array::from_fn(|index| (index as f32 * 0.05).sin() * 0.007);
        (0..800).fold(0.0, |loudest, step| {
            let block = if step % 40 < 25 { voice } else { [0.0; BLOCK] };
            let clean = canceller.clean(&block, 20).unwrap();
            if step < 700 {
                return 0.0;
            }
            clean
                .iter()
                .fold(loudest, |most, s| f32::max(most, s.abs()))
        })
    }

    #[test]
    fn a_quiet_voice_is_raised_only_when_gain_is_asked_for() {
        let plain = loudest_of_a_quiet_voice(false);
        assert!(plain < 0.01, "raised to {plain}");
        let raised = loudest_of_a_quiet_voice(true);
        assert!(raised > 0.03, "raised to only {raised}");
    }

    #[test]
    fn the_speaker_is_measured_the_same_at_every_rate() {
        let measure = |rate: u32| {
            let mut canceller = Canceller::new(rate, true, false).unwrap();
            let (mut device, mut played) = HeapRb::<f32>::new(rate as usize).split();
            for tick in 0..100 {
                let block: Vec<f32> = (0..rate as usize / 100)
                    .map(|index| {
                        let at = (tick * rate as usize / 100 + index) as f32 / rate as f32;
                        (at * 440.0 * std::f32::consts::TAU).sin() * 0.25
                    })
                    .collect();
                device.push_slice(&block);
                canceller.hear(&mut played).unwrap();
            }
            canceller.speaker.take()
        };
        let expected = measure(RATE);
        for rate in SPEAKER_RATES {
            let level = measure(rate);
            assert!((level - expected).abs() < 0.005, "{level} at {rate} Hz");
        }
    }
}
