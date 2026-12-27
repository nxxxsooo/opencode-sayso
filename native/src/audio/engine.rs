//! The audio engine: echo cancellation, resampling and level metering.
//!
//! Capture:  device rate -> 48 kHz -> echo and noise processing (10 ms) -> 24 kHz PCM16 (20 ms) -> relay
//! Playback: relay (24 kHz PCM16) -> queue -> device rate -> speaker ring
//! The rendered speaker signal is fed back as the echo-cancellation reference.

use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc as std_mpsc;
use std::thread::JoinHandle;
use std::time::Duration;
use std::time::Instant;

use ringbuf::traits::Consumer;
use ringbuf::traits::Observer;
use ringbuf::traits::Producer;
use sonora::AudioProcessing;
use sonora::StreamConfig;
use sonora::config::AdaptiveDigital;
use sonora::config::EchoCanceller;
use sonora::config::GainController2;
use sonora::config::HighPassFilter;
use sonora::config::NoiseSuppression;
use sonora::config::NoiseSuppressionLevel;

use super::io::AudioIo;
use super::resample::Converter;
use crate::link::Incoming;
use crate::protocol::Emitter;

const RATE: u32 = 48_000;
const BLOCK: usize = 480; // 10 ms at 48 kHz
/// Sample rate of the audio exchanged with the plugin.
pub const WIRE_RATE: u32 = 24_000;
/// Samples in one microphone frame sent to the plugin: 20 ms.
const WIRE_FRAME: usize = 480;
/// Speech arrives faster than it plays. This much may wait before the oldest is dropped.
const MAX_QUEUED_MS: usize = 300_000;
/// The speaker ring is kept only this full: an interruption has little to throw away, and
/// the echo canceller's delay estimate stays small.
const RING_TARGET_MS: usize = 100;
/// With the ring this low and nothing new for `FLUSH_IDLE`, the utterance is over: its end is
/// flushed out of the converter while it can still follow on without a gap.
const RING_LOW_MS: usize = 60;
const FLUSH_IDLE: Duration = Duration::from_millis(40);
const CLEAR_ACK_TIMEOUT: Duration = Duration::from_secs(1);
const LEVEL_INTERVAL: Duration = Duration::from_millis(50);
/// Raw microphone input that swings less than this (about -76 dBFS) carries no sound at all:
/// a wireless receiver whose transmitter is off, a hardware mute. The noise of a quiet room
/// on a working microphone is well above it.
const SILENT_SWING: f32 = 1.5e-4;
const MAX_BLOCKS_PER_SERVICE: usize = 2;
const MAX_MESSAGES_PER_SERVICE: usize = 64;
const SERVICE_INTERVAL: Duration = Duration::from_millis(5);

#[derive(Default)]
pub struct EngineControl {
    pub muted: AtomicBool,
    pub deaf: AtomicBool,
    pub stop: AtomicBool,
}

pub struct Engine {
    pub control: Arc<EngineControl>,
    thread: Option<JoinHandle<()>>,
}

impl Engine {
    pub fn start(
        mut io: AudioIo,
        incoming: std_mpsc::Receiver<Incoming>,
        outgoing: std_mpsc::SyncSender<Vec<u8>>,
        emitter: Emitter,
        muted: bool,
        auto_gain: bool,
    ) -> anyhow::Result<Self> {
        let control = Arc::new(EngineControl::default());
        control.muted.store(muted, Ordering::Release);
        let rings = io
            .rings
            .take()
            .ok_or_else(|| anyhow::anyhow!("audio already started"))?;
        let state = State::new(io.input.rate, io.output.rate, io.acoustic, auto_gain)?;
        let thread_control = control.clone();
        let thread = std::thread::Builder::new()
            .name("audio-engine".into())
            .spawn(move || {
                let mut state = state;
                let mut rings = rings;
                let mut io = io;
                if let Err(error) = state.run(
                    &mut rings,
                    &mut io,
                    &incoming,
                    &outgoing,
                    &emitter,
                    &thread_control,
                ) {
                    emitter.error(format!("audio engine stopped: {error}"), true);
                }
                drop(io);
            })?;
        Ok(Self {
            control,
            thread: Some(thread),
        })
    }

    pub fn deafen(&self) {
        self.control.deaf.store(true, Ordering::Release);
    }

    pub fn set_muted(&self, muted: bool) {
        self.control.muted.store(muted, Ordering::Release);
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.control.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

struct Meter {
    sum: f64,
    count: usize,
}

impl Meter {
    fn new() -> Self {
        Self { sum: 0.0, count: 0 }
    }

    fn add(&mut self, samples: &[f32]) {
        for sample in samples {
            self.sum += f64::from(*sample) * f64::from(*sample);
        }
        self.count += samples.len();
    }

    /// Returns a perceptual 0..1 level (-60 dBFS .. 0 dBFS) and resets.
    fn take(&mut self) -> f64 {
        let level = if self.count == 0 {
            0.0
        } else {
            let rms = (self.sum / self.count as f64).sqrt();
            let db = 20.0 * rms.max(1e-9).log10();
            ((db + 60.0) / 60.0).clamp(0.0, 1.0)
        };
        self.sum = 0.0;
        self.count = 0;
        level
    }
}

/// The microphone as the device delivers it, before echo cancellation and noise
/// suppression: what tells a dead input from a quiet one.
struct InputMeter {
    meter: Meter,
    low: f32,
    high: f32,
}

impl InputMeter {
    fn new() -> Self {
        Self {
            meter: Meter::new(),
            low: f32::INFINITY,
            high: f32::NEG_INFINITY,
        }
    }

    fn add(&mut self, samples: &[f32]) {
        self.meter.add(samples);
        for sample in samples {
            self.low = self.low.min(*sample);
            self.high = self.high.max(*sample);
        }
    }

    /// Returns the level like `Meter::take`, and whether nothing was heard since the last
    /// call. The swing is measured rather than the level, so a constant offset is silence too.
    fn take(&mut self) -> (f64, bool) {
        let silent = self.high - self.low < SILENT_SWING * 2.0;
        self.low = f32::INFINITY;
        self.high = f32::NEG_INFINITY;
        (self.meter.take(), silent)
    }
}

/// Speech waiting for the speaker. It is kept at the wire rate and converted only as the
/// speaker ring has room, so a long reply costs little memory and an interruption drops it
/// all at once.
struct Playback {
    queue: VecDeque<i16>,
    converter: Converter,
    limit: usize,
    target: usize,
    low: usize,
    /// The converter still holds the end of what was pushed.
    unflushed: bool,
    last_push: Option<Instant>,
    scratch: Vec<f32>,
}

impl Playback {
    fn new(output_rate: u32) -> anyhow::Result<Self> {
        let per_ms = output_rate as usize / 1000;
        Ok(Self {
            queue: VecDeque::new(),
            converter: Converter::new(WIRE_RATE, output_rate)?,
            limit: WIRE_RATE as usize / 1000 * MAX_QUEUED_MS,
            target: per_ms * RING_TARGET_MS,
            low: per_ms * RING_LOW_MS,
            unflushed: false,
            last_push: None,
            scratch: Vec::with_capacity(WIRE_FRAME),
        })
    }

    /// Returns how many of the oldest samples had to be dropped to stay within the limit.
    fn push(&mut self, samples: &[i16], now: Instant) -> usize {
        self.last_push = Some(now);
        self.queue.extend(samples);
        let excess = self.queue.len().saturating_sub(self.limit);
        self.queue.drain(..excess);
        excess
    }

    fn clear(&mut self) {
        self.queue.clear();
        self.converter.clear();
        self.unflushed = false;
    }

    /// Tops the speaker ring up to its target level.
    fn fill(&mut self, sink: &mut ringbuf::HeapProd<f32>, now: Instant) -> anyhow::Result<()> {
        loop {
            let room = self
                .target
                .saturating_sub(sink.occupied_len())
                .min(sink.vacant_len());
            let ready = room.min(self.converter.available());
            if ready > 0 {
                let samples: Vec<f32> = self.converter.drain(ready).collect();
                sink.push_slice(&samples);
            }
            if ready == room {
                return Ok(());
            }
            if self.queue.is_empty() {
                let idle = self
                    .last_push
                    .is_none_or(|at| now.saturating_duration_since(at) >= FLUSH_IDLE);
                if self.unflushed && idle && sink.occupied_len() <= self.low {
                    self.unflushed = false;
                    self.converter.flush()?;
                    continue;
                }
                return Ok(());
            }
            let count = WIRE_FRAME.min(self.queue.len());
            self.scratch.clear();
            self.scratch.extend(
                self.queue
                    .drain(..count)
                    .map(|sample| f32::from(sample) / 32768.0),
            );
            self.converter.push(&self.scratch)?;
            self.unflushed = true;
        }
    }
}

struct State {
    capture: Converter,
    reference: Converter,
    uplink: Converter,
    playback: Playback,
    apm: AudioProcessing,
    output_rate: u32,
    clear_started: Option<Instant>,
    overflowed: bool,
    input: InputMeter,
    mic: Meter,
    speaker: Meter,
    scratch: Vec<f32>,
}

impl State {
    fn new(
        input_rate: u32,
        output_rate: u32,
        acoustic: bool,
        auto_gain: bool,
    ) -> anyhow::Result<Self> {
        let apm = AudioProcessing::builder()
            .config(sonora::Config {
                echo_canceller: acoustic.then(EchoCanceller::default),
                high_pass_filter: Some(HighPassFilter::default()),
                // Voice calls often happen with music or a TV in the room; favor clarity.
                noise_suppression: Some(NoiseSuppression {
                    level: NoiseSuppressionLevel::High,
                    ..Default::default()
                }),
                // Only when asked for: it raises talk across the room to the user's own level.
                gain_controller2: auto_gain.then(|| GainController2 {
                    adaptive_digital: Some(AdaptiveDigital::default()),
                    ..Default::default()
                }),
                ..Default::default()
            })
            .capture_config(StreamConfig::new(RATE, 1))
            .render_config(StreamConfig::new(RATE, 1))
            .build();
        Ok(Self {
            capture: Converter::new(input_rate, RATE)?,
            reference: Converter::new(output_rate, RATE)?,
            uplink: Converter::new(RATE, WIRE_RATE)?,
            playback: Playback::new(output_rate)?,
            apm,
            output_rate,
            clear_started: None,
            overflowed: false,
            input: InputMeter::new(),
            mic: Meter::new(),
            speaker: Meter::new(),
            scratch: vec![0.0; 8192],
        })
    }

    fn run(
        &mut self,
        rings: &mut super::io::Rings,
        io: &mut AudioIo,
        incoming: &std_mpsc::Receiver<Incoming>,
        outgoing: &std_mpsc::SyncSender<Vec<u8>>,
        emitter: &Emitter,
        control: &EngineControl,
    ) -> anyhow::Result<()> {
        // What the microphone picked up before the call connected is not part of it.
        rings.capture.clear();
        let mut last_levels = Instant::now();
        let mut was_muted = control.muted.load(Ordering::Acquire);
        while !control.stop.load(Ordering::Acquire) {
            if control.deaf.load(Ordering::Acquire) {
                io.close_input();
            }
            // Service incoming audio before DSP work: a capture backlog must not delay speech.
            if self.service_playback(&mut rings.playback, incoming, &io.control)? > 0
                && !self.overflowed
            {
                self.overflowed = true;
                emitter.emit(serde_json::json!({
                    "type": "warning",
                    "message": "Too much speech is waiting to be played; the oldest was dropped",
                }));
            }

            // Speaker reference first so capture blocks see an up-to-date echo model.
            loop {
                let read = rings.reference.pop_slice(&mut self.scratch);
                if read == 0 {
                    break;
                }
                self.reference.push(&self.scratch[..read])?;
            }
            let mut block = [0.0f32; BLOCK];
            let mut processed = [0.0f32; BLOCK];
            for _ in 0..MAX_BLOCKS_PER_SERVICE {
                if !self.reference.take_exact(&mut block) {
                    break;
                }
                // Metered here, where it is heard, rather than when it arrives in a burst.
                self.speaker.add(&block);
                self.apm
                    .process_render_f32(&[&block], &mut [&mut processed])
                    .map_err(|_| anyhow::anyhow!("echo reference processing failed"))?;
            }

            // Capture.
            loop {
                let read = rings.capture.pop_slice(&mut self.scratch);
                if read == 0 {
                    break;
                }
                self.capture.push(&self.scratch[..read])?;
            }
            let muted = control.muted.load(Ordering::Acquire);
            if muted != was_muted {
                self.uplink.clear();
                was_muted = muted;
            }
            let playback_delay_ms =
                rings.playback.occupied_len() as f64 * 1000.0 / f64::from(self.output_rate);
            let delay = (playback_delay_ms + 20.0).clamp(0.0, 500.0) as i32;
            for _ in 0..MAX_BLOCKS_PER_SERVICE {
                if !self.capture.take_exact(&mut block) {
                    break;
                }
                self.input.add(&block);
                let _ = self.apm.set_stream_delay_ms(delay);
                self.apm
                    .process_capture_f32(&[&block], &mut [&mut processed])
                    .map_err(|_| anyhow::anyhow!("capture processing failed"))?;
                if muted || processed.iter().any(|sample| !sample.is_finite()) {
                    processed.fill(0.0);
                } else {
                    self.mic.add(&processed);
                }
                for frame in self.uplink_frames(&processed)? {
                    // A relay that falls behind loses microphone audio rather than delaying it.
                    let _ = outgoing.try_send(frame);
                }
            }

            if last_levels.elapsed() >= LEVEL_INTERVAL {
                last_levels = Instant::now();
                let (input, silent) = self.input.take();
                emitter.emit(serde_json::json!({
                    "type": "levels",
                    "input": (input * 1000.0).round() / 1000.0,
                    "silent": silent,
                    "mic": (self.mic.take() * 1000.0).round() / 1000.0,
                    "speaker": (self.speaker.take() * 1000.0).round() / 1000.0,
                    "muted": muted,
                }));
            }
            std::thread::sleep(SERVICE_INTERVAL);
        }
        Ok(())
    }

    /// Converts processed microphone audio to whole 20 ms PCM16 frames; a remainder waits for
    /// the next block.
    fn uplink_frames(&mut self, processed: &[f32]) -> anyhow::Result<Vec<Vec<u8>>> {
        self.uplink.push(processed)?;
        let mut frames = Vec::new();
        let mut frame = [0.0f32; WIRE_FRAME];
        while self.uplink.take_exact(&mut frame) {
            frames.push(to_pcm16(&frame));
        }
        Ok(frames)
    }

    /// Returns how many queued samples were dropped to stay within the queue limit.
    fn service_playback(
        &mut self,
        sink: &mut ringbuf::HeapProd<f32>,
        incoming: &std_mpsc::Receiver<Incoming>,
        playback: &super::io::PlaybackControl,
    ) -> anyhow::Result<usize> {
        // Leave the producer idle until the renderer acknowledges clearing its ring.
        if playback.clear.load(Ordering::Acquire) {
            if self
                .clear_started
                .is_some_and(|started| started.elapsed() >= CLEAR_ACK_TIMEOUT)
            {
                anyhow::bail!("speaker did not acknowledge playback clear within 1 second");
            }
            return Ok(0);
        }
        self.clear_started = None;
        let now = Instant::now();
        let mut dropped = 0;
        for _ in 0..MAX_MESSAGES_PER_SERVICE {
            match incoming.try_recv() {
                Ok(Incoming::Audio(samples)) => dropped += self.playback.push(&samples, now),
                Ok(Incoming::Clear) => {
                    // Whatever follows the clear in the queue belongs to the next reply.
                    self.playback.clear();
                    playback.clear.store(true, Ordering::Release);
                    self.clear_started = Some(Instant::now());
                    return Ok(dropped);
                }
                Err(_) => break,
            }
        }
        self.playback.fill(sink, now)?;
        Ok(dropped)
    }
}

fn to_pcm16(samples: &[f32]) -> Vec<u8> {
    samples
        .iter()
        .flat_map(|sample| ((sample.clamp(-1.0, 1.0) * f32::from(i16::MAX)) as i16).to_le_bytes())
        .collect()
}

#[cfg(test)]
mod tests {
    use ringbuf::traits::Split;

    use super::super::io::PlaybackControl;
    use super::super::io::Renderer;
    use super::*;

    fn tone(samples: usize, rate: u32) -> Vec<i16> {
        (0..samples)
            .map(|index| {
                let phase = index as f32 / rate as f32 * 440.0 * std::f32::consts::TAU;
                (phase.sin() * 8000.0) as i16
            })
            .collect()
    }

    const TICK: Duration = Duration::from_millis(10);

    /// Plays `chunks` through a device at `rate`. They arrive `ahead` times faster than they
    /// play, as speech from Grok does.
    fn play(chunks: &[&[i16]], rate: u32, ahead: usize) -> Vec<f32> {
        let mut playback = Playback::new(rate).unwrap();
        let (mut sink, mut ring) = ringbuf::HeapRb::<f32>::new(rate as usize * 4).split();
        let mut heard = Vec::new();
        let mut out = vec![0.0; rate as usize / 100];
        let mut chunks = chunks.iter().peekable();
        let mut now = Instant::now();
        let mut quiet = 0;
        while quiet < 20 {
            let mut arrived = 0;
            while arrived < WIRE_RATE as usize / 100 * ahead {
                let Some(chunk) = chunks.next() else { break };
                playback.push(chunk, now);
                arrived += chunk.len();
            }
            playback.fill(&mut sink, now).unwrap();
            let read = ring.pop_slice(&mut out);
            heard.extend_from_slice(&out[..read]);
            quiet = if read == 0 && chunks.peek().is_none() {
                quiet + 1
            } else {
                0
            };
            now += TICK;
        }
        assert!(playback.queue.is_empty() && !playback.unflushed);
        heard
    }

    fn pieces(speech: &[i16]) -> Vec<&[i16]> {
        let mut pieces = Vec::new();
        let mut rest = speech;
        for size in [1usize, 7, 333, 480, 1001, 4099].iter().cycle() {
            if rest.is_empty() {
                break;
            }
            let (piece, tail) = rest.split_at((*size).min(rest.len()));
            pieces.push(piece);
            rest = tail;
        }
        pieces
    }

    #[test]
    fn irregular_chunks_play_exactly_like_one_continuous_stream() {
        let speech = tone(WIRE_RATE as usize, WIRE_RATE);
        for rate in [48_000, 44_100, WIRE_RATE] {
            let whole = play(&[&speech], rate, 2);
            let chunked = play(&pieces(&speech), rate, 2);
            assert!(whole.len() >= rate as usize, "all of the speech is played");
            assert_eq!(whole, chunked, "at {rate} Hz");
        }
    }

    #[test]
    fn playback_neither_drifts_nor_jumps_between_frames() {
        let speech = tone(WIRE_RATE as usize * 2, WIRE_RATE);
        let frames: Vec<&[i16]> = speech.chunks(WIRE_FRAME).collect();
        for rate in [48_000u32, 44_100] {
            let heard = play(&frames, rate, 2);
            let expected = rate as usize * 2;
            assert!(
                heard.len() >= expected && heard.len() < expected + rate as usize / 20,
                "{} samples for {expected} at {rate} Hz",
                heard.len()
            );
            // A 440 Hz tone at this level never moves faster than this between samples; a
            // dropped or repeated frame would.
            let step = 8000.0 / 32768.0 * 440.0 * std::f32::consts::TAU / rate as f32;
            let jump = heard
                .windows(2)
                .map(|pair| (pair[1] - pair[0]).abs())
                .fold(0.0f32, f32::max);
            assert!(jump < step * 1.5, "jump of {jump} at {rate} Hz");
        }
    }

    #[test]
    fn a_pause_in_delivery_does_not_flush_while_the_speaker_still_has_audio() {
        let rate = 48_000;
        let mut playback = Playback::new(rate).unwrap();
        let (mut sink, mut ring) = ringbuf::HeapRb::<f32>::new(rate as usize).split();
        let speech = tone(WIRE_RATE as usize, WIRE_RATE);
        let mut now = Instant::now();
        // The first 20 ms arrive alone: the reply has only just begun.
        playback.push(&speech[..480], now);
        playback.fill(&mut sink, now).unwrap();
        assert!(playback.unflushed);
        now += FLUSH_IDLE - Duration::from_millis(1);
        playback.fill(&mut sink, now).unwrap();
        assert!(playback.unflushed, "too early to call it the end");
        playback.push(&speech[480..], now);
        let mut heard = Vec::new();
        let mut out = vec![0.0; 480];
        for _ in 0..130 {
            playback.fill(&mut sink, now).unwrap();
            let read = ring.pop_slice(&mut out);
            heard.extend_from_slice(&out[..read]);
            now += TICK;
        }
        assert_eq!(heard, play(&[&speech], rate, 2));
    }

    #[test]
    fn the_end_follows_on_when_the_engine_is_served_late() {
        let rate = 48_000;
        for extra in (0..60).step_by(5) {
            let mut playback = Playback::new(rate).unwrap();
            let (mut sink, mut ring) = ringbuf::HeapRb::<f32>::new(rate as usize).split();
            let mut now = Instant::now();
            playback.push(
                &tone(WIRE_RATE as usize / 1000 * (500 + extra), WIRE_RATE),
                now,
            );
            let mut out = vec![0.0; 480];
            let mut ended = false;
            // A busy computer: the speaker takes 50 ms between one look and the next.
            for _ in 0..20 {
                playback.fill(&mut sink, now).unwrap();
                for _ in 0..5 {
                    let read = ring.pop_slice(&mut out);
                    assert!(
                        !ended || read == 0,
                        "a gap before the end of {} ms",
                        500 + extra
                    );
                    ended |= read < out.len();
                    now += TICK;
                }
            }
            assert!(ended && !playback.unflushed);
        }
    }

    #[test]
    fn the_end_of_an_utterance_is_played_and_not_carried_into_the_next() {
        let rate = 48_000;
        // An odd length leaves a remainder that does not fill a resampler chunk.
        let speech = tone(WIRE_RATE as usize / 10 + 77, WIRE_RATE);
        let first = play(&[&speech], rate, 2);
        assert!(first.len() >= speech.len() * 2);
        let tail = &first[speech.len() * 2 - 200..speech.len() * 2 - 100];
        assert!(tail.iter().any(|sample| sample.abs() > 0.05));

        let mut playback = Playback::new(rate).unwrap();
        let (mut sink, mut ring) = ringbuf::HeapRb::<f32>::new(rate as usize).split();
        let mut now = Instant::now();
        playback.push(&speech, now);
        let mut out = vec![0.0; 480];
        for _ in 0..40 {
            playback.fill(&mut sink, now).unwrap();
            ring.pop_slice(&mut out);
            now += TICK;
        }
        assert!(!playback.unflushed && ring.is_empty());
        playback.push(&vec![0i16; 2400], now);
        let mut next = Vec::new();
        for _ in 0..40 {
            playback.fill(&mut sink, now).unwrap();
            let read = ring.pop_slice(&mut out);
            next.extend_from_slice(&out[..read]);
            now += TICK;
        }
        assert!(next.len() >= 4800);
        assert!(next.iter().all(|sample| sample.abs() < 1e-4));
    }

    #[test]
    fn the_speaker_ring_holds_only_a_little_while_the_rest_waits() {
        let rate = 48_000;
        let mut playback = Playback::new(rate).unwrap();
        let (mut sink, _ring) = ringbuf::HeapRb::<f32>::new(rate as usize * 4).split();
        let now = Instant::now();
        playback.push(&tone(WIRE_RATE as usize * 30, WIRE_RATE), now);
        playback.fill(&mut sink, now).unwrap();
        assert_eq!(sink.occupied_len(), rate as usize / 1000 * RING_TARGET_MS);
        assert!(playback.queue.len() > WIRE_RATE as usize * 29);
        assert!(playback.converter.available() < rate as usize / 10);
    }

    #[test]
    fn a_stalled_speaker_bounds_the_queue_and_keeps_the_newest_speech() {
        let mut playback = Playback::new(48_000).unwrap();
        playback.limit = 1000;
        let now = Instant::now();
        assert_eq!(playback.push(&vec![1; 900], now), 0);
        assert_eq!(playback.push(&vec![2; 300], now), 200);
        assert_eq!(playback.queue.len(), 1000);
        assert_eq!(playback.queue.front(), Some(&1));
        assert_eq!(playback.queue.back(), Some(&2));
        assert_eq!(playback.push(&vec![3; 5000], now), 5000);
        assert!(playback.queue.iter().all(|sample| *sample == 3));
    }

    #[test]
    fn an_interruption_drops_the_queue_the_converter_and_the_speaker_ring() {
        let rate = 48_000;
        let mut state = State::new(RATE, rate, true, false).unwrap();
        let control = Arc::new(PlaybackControl::default());
        let (mut sink, ring) = ringbuf::HeapRb::<f32>::new(rate as usize * 4).split();
        let (reference, _) = ringbuf::HeapRb::<f32>::new(rate as usize).split();
        let mut renderer = Renderer::new(ring, reference, control.clone(), rate);
        let (tx, incoming) = std_mpsc::channel();
        tx.send(Incoming::Audio(tone(WIRE_RATE as usize * 5, WIRE_RATE)))
            .unwrap();
        state
            .service_playback(&mut sink, &incoming, &control)
            .unwrap();
        let mut out = vec![0.0f32; 480];
        renderer.render(&mut out);
        assert!(out.iter().any(|sample| sample.abs() > 0.01));
        assert!(!state.playback.queue.is_empty() && sink.occupied_len() > 0);

        tx.send(Incoming::Clear).unwrap();
        tx.send(Incoming::Audio(vec![0; 4800])).unwrap();
        state
            .service_playback(&mut sink, &incoming, &control)
            .unwrap();
        assert!(state.playback.queue.is_empty());
        assert_eq!(state.playback.converter.available(), 0);
        assert!(control.clear.load(Ordering::Acquire));
        // Nothing is refilled until the renderer has emptied its ring.
        state
            .service_playback(&mut sink, &incoming, &control)
            .unwrap();
        assert!(state.playback.queue.is_empty());
        renderer.render(&mut out);
        assert!(out.iter().all(|sample| *sample == 0.0));
        assert!(!control.clear.load(Ordering::Acquire));
        assert_eq!(sink.occupied_len(), 0);
        // Only what followed the clear is played afterwards.
        for _ in 0..30 {
            state
                .service_playback(&mut sink, &incoming, &control)
                .unwrap();
            renderer.render(&mut out);
            assert!(out.iter().all(|sample| sample.abs() < 1e-4));
        }
    }

    #[test]
    fn microphone_audio_leaves_in_whole_frames_without_drift() {
        let mut state = State::new(RATE, RATE, true, false).unwrap();
        let block: Vec<f32> = (0..BLOCK)
            .map(|index| (index as f32 / 50.0).sin())
            .collect();
        let mut frames = 0;
        for _ in 0..500 {
            for frame in state.uplink_frames(&block).unwrap() {
                assert_eq!(frame.len(), WIRE_FRAME * 2);
                frames += 1;
            }
        }
        // 5 s in, 5 s out, less what the resampler still holds.
        assert!((248..=250).contains(&frames), "{frames} frames");
    }

    #[test]
    fn a_quiet_voice_is_not_raised() {
        let loudest = loudest_of_a_quiet_voice(false);
        assert!(loudest < 0.01, "raised to {loudest}");
    }

    #[test]
    fn a_quiet_voice_is_raised_when_gain_is_asked_for() {
        let loudest = loudest_of_a_quiet_voice(true);
        assert!(loudest > 0.03, "raised to only {loudest}");
    }

    /// The loudest sample that comes out in the last of eight seconds of a quiet voice.
    fn loudest_of_a_quiet_voice(auto_gain: bool) -> f32 {
        let mut state = State::new(RATE, RATE, false, auto_gain).unwrap();
        // Bursts like syllables, at about -46 dBFS: talk across the room.
        let block: Vec<f32> = (0..BLOCK)
            .map(|index| (index as f32 * 0.05).sin() * 0.007)
            .collect();
        let mut processed = [0.0; BLOCK];
        let mut loudest = 0.0f32;
        for step in 0..800 {
            let input = if step % 40 < 25 {
                block.as_slice()
            } else {
                &[0.0; BLOCK]
            };
            state
                .apm
                .process_capture_f32(&[input], &mut [&mut processed])
                .unwrap();
            loudest = processed
                .iter()
                .fold(loudest, |most, sample| most.max(sample.abs()));
        }
        loudest
    }

    #[test]
    fn a_dead_input_is_told_from_a_quiet_room() {
        let mut meter = InputMeter::new();
        assert!(meter.take().1, "nothing delivered at all");

        meter.add(&[0.0; BLOCK]);
        assert_eq!(meter.take(), (0.0, true), "digital silence");

        // One step of a 16-bit converter either way, on top of a constant offset.
        let dither: Vec<f32> = (0..BLOCK)
            .map(|index| 0.01 + (index % 3) as f32 / 32768.0 - 1.0 / 32768.0)
            .collect();
        meter.add(&dither);
        assert!(meter.take().1, "dither around an offset");

        // A quiet room: noise around -66 dBFS, far below speech.
        let room: Vec<f32> = (0..BLOCK)
            .map(|index| ((index * 7919) % 200) as f32 / 100.0 * 0.001 - 0.001)
            .collect();
        meter.add(&room);
        let (level, silent) = meter.take();
        assert!(!silent, "room noise is sound");
        assert!(level < 0.1, "but shows as next to nothing: {level}");

        // Silence again once it has been reported.
        meter.add(&[0.0; BLOCK]);
        assert!(meter.take().1);
    }

    #[test]
    fn pcm16_is_little_endian_and_clamped() {
        assert_eq!(
            to_pcm16(&[0.0, 2.0, -2.0]),
            vec![0, 0, 0xff, 0x7f, 0x01, 0x80]
        );
    }

    #[test]
    fn clear_ack_timeout_fails_instead_of_leaving_audio_silently_stalled() {
        let mut state = State::new(RATE, RATE, true, false).unwrap();
        let playback = Arc::new(PlaybackControl::default());
        playback.clear.store(true, Ordering::Release);
        state.clear_started = Some(Instant::now() - CLEAR_ACK_TIMEOUT - Duration::from_millis(1));
        let (mut sink, _) = ringbuf::HeapRb::<f32>::new(2).split();
        let (_tx, incoming) = std_mpsc::channel();

        let error = state
            .service_playback(&mut sink, &incoming, &playback)
            .unwrap_err();
        assert!(
            error
                .to_string()
                .contains("did not acknowledge playback clear")
        );
    }

    // Offline: no microphone, devices, credentials or network. Run explicitly to
    // check the DSP budget when evaluating a helper build on a target machine.
    #[test]
    #[ignore = "manual DSP timing diagnostic"]
    fn one_second_dsp_budget() {
        let mut state = State::new(RATE, RATE, true, false).unwrap();
        let input: Vec<f32> = (0..BLOCK)
            .map(|i| ((i as f32 / RATE as f32) * 440.0 * std::f32::consts::TAU).sin() * 0.1)
            .collect();
        let mut processed = [0.0; BLOCK];
        let started = Instant::now();
        for _ in 0..100 {
            state
                .apm
                .process_render_f32(&[&input], &mut [&mut processed])
                .unwrap();
            state
                .apm
                .process_capture_f32(&[&input], &mut [&mut processed])
                .unwrap();
            state.uplink_frames(&processed).unwrap();
        }
        eprintln!(
            "DSP processing for 1000 ms of audio: {} ms",
            started.elapsed().as_millis()
        );
    }
}
