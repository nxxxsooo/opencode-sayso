//! How loud a stretch of sound was.

/// The loudness of what was added since it was last taken: 0 at -60 dBFS and under, 1 at full
/// scale.
#[derive(Default)]
pub struct Level {
    squares: f64,
    count: usize,
}

impl Level {
    pub fn add(&mut self, samples: &[f32]) {
        for sample in samples {
            self.squares += f64::from(*sample) * f64::from(*sample);
        }
        self.count += samples.len();
    }

    pub fn take(&mut self) -> f64 {
        let Self { squares, count } = std::mem::take(self);
        if count == 0 {
            return 0.0;
        }
        let decibels = 20.0 * (squares / count as f64).sqrt().max(1e-9).log10();
        ((decibels + 60.0) / 60.0).clamp(0.0, 1.0)
    }
}

/// A swing under this, about -76 dBFS either way, is no sound at all: a wireless receiver with
/// its transmitter off, a hardware mute. A quiet room on a working microphone is well above.
const SILENT_SWING: f32 = 3e-4;

/// A level that also tells a dead input from a quiet one. It goes by the swing, so that a
/// constant offset is silence too.
#[derive(Default)]
pub struct InputLevel {
    level: Level,
    extremes: Option<(f32, f32)>,
}

impl InputLevel {
    pub fn add(&mut self, samples: &[f32]) {
        self.level.add(samples);
        for &sample in samples {
            let (low, high) = self.extremes.unwrap_or((sample, sample));
            self.extremes = Some((low.min(sample), high.max(sample)));
        }
    }

    /// The level, and whether nothing was heard.
    pub fn take(&mut self) -> (f64, bool) {
        let silent = self
            .extremes
            .take()
            .is_none_or(|(low, high)| high - low < SILENT_SWING);
        (self.level.take(), silent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dead_input_is_told_from_a_quiet_room() {
        let mut input = InputLevel::default();
        assert!(input.take().1, "nothing was delivered");
        input.add(&[0.0; 480]);
        assert_eq!(input.take(), (0.0, true));
        // One step of a 16-bit converter either way, on top of an offset.
        let dither: Vec<f32> = (0..480)
            .map(|index| 0.01 + (index % 3) as f32 / 32_768.0 - 1.0 / 32_768.0)
            .collect();
        input.add(&dither);
        assert!(input.take().1);
        // Noise around -66 dBFS, far below speech.
        let room: Vec<f32> = (0..480)
            .map(|index| ((index * 7_919) % 200) as f32 / 100_000.0 - 0.001)
            .collect();
        input.add(&room);
        let (level, silent) = input.take();
        assert!(!silent && level < 0.1, "{level}");
        input.add(&[0.0; 480]);
        assert!(input.take().1, "silence again once reported");
    }
}
