//! The audio path replayed on a virtual clock: recorded-style input, a speaker that echoes
//! into the microphone, no devices, no threads and no waiting. Echo cancellation runs, which
//! it never does in a call whose microphone is a file.
//!
//! What comes out is compared with `tests/golden/replay-*.json`, taken from the helper as it was
//! before the audio path was redesigned. A debug and a release build differ in the last bit of
//! a sample, so each has its own file. `SAYSO_GOLDEN=write cargo test [--release] replay` takes
//! one anew.

use std::collections::VecDeque;
use std::f64::consts::TAU;
use std::sync::Arc;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;

use ringbuf::HeapRb;
use ringbuf::traits::Observer;
use ringbuf::traits::Producer;
use ringbuf::traits::Split;
use serde_json::Value;
use serde_json::json;

use super::FromPlugin;
use super::Pipeline;
use super::Setup;
use super::WIRE_RATE;
use crate::audio::devices::Flush;
use crate::audio::devices::Renderer;
use crate::audio::devices::Rings;

const GOLDEN: &str = if cfg!(debug_assertions) {
    concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/golden/replay-debug.json"
    )
} else {
    concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/golden/replay-release.json"
    )
};

/// The echo of the speaker at the microphone: delay in milliseconds, and how much of it.
const ROOM: [(usize, f32); 5] = [(22, 0.35), (25, 0.2), (33, 0.12), (49, -0.07), (81, 0.04)];

/// Something like speech, the same on every run: a buzz shaped by two resonances, in
/// syllables, with a pause after every few and some breath in it.
fn speech(rate: u32, seconds: f64, pitch: f64, level: f64, seed: u32) -> Vec<f32> {
    let mut noise = seed;
    let mut next = move || {
        noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        f64::from(noise >> 16) / 32_768.0 - 1.0
    };
    let count = (f64::from(rate) * seconds) as usize;
    let mut phase = 0.0;
    (0..count)
        .map(|index| {
            let time = index as f64 / f64::from(rate);
            let syllable = (time / 0.19) as usize;
            let within = (time / 0.19).fract();
            let envelope = if syllable % 7 == 6 {
                0.0
            } else {
                0.5 - 0.5 * (TAU * within).cos()
            };
            let tone = pitch * (1.0 + 0.08 * (TAU * 1.3 * time).sin());
            phase += TAU * tone / f64::from(rate);
            let first = 450.0 + 90.0 * (syllable % 5) as f64;
            let second = 1_300.0 + 220.0 * (syllable % 4) as f64;
            let mut sum = 0.0;
            for harmonic in 1..24 {
                let at = tone * f64::from(harmonic);
                let weight = 1.0 / (1.0 + ((at - first) / 160.0).powi(2))
                    + 0.6 / (1.0 + ((at - second) / 240.0).powi(2));
                sum += weight * (phase * f64::from(harmonic)).sin();
            }
            ((sum * 0.6 + next() * 0.08) * envelope * level) as f32
        })
        .collect()
}

fn pcm16(samples: &[f32]) -> Vec<i16> {
    samples
        .iter()
        .map(|sample| (sample.clamp(-1.0, 1.0) * 32_767.0) as i16)
        .collect()
}

struct Case {
    name: &'static str,
    /// The speaker's rate, and the microphone's where that is not set apart.
    rate: u32,
    microphone: Option<u32>,
    seconds: usize,
    /// Whether the microphone hears the speaker.
    acoustic: bool,
    auto_gain: bool,
    /// What the user says, and from which millisecond.
    user: Option<(usize, f64, f64)>,
    /// Replies: the millisecond they arrive, all at once, and how long they are.
    replies: &'static [(usize, f64)],
    /// The first reply comes as it is made: 20 ms at a time, late now and then.
    trickle: bool,
    /// The millisecond the queued speech is thrown away.
    clear: Option<usize>,
    /// Muted from and to these milliseconds.
    mute: Option<(usize, usize)>,
}

const QUIET: Case = Case {
    name: "",
    rate: 48_000,
    microphone: None,
    seconds: 10,
    acoustic: true,
    auto_gain: false,
    user: None,
    replies: &[],
    trickle: false,
    clear: None,
    mute: None,
};

const SPOKEN: Option<(usize, f64, f64)> = Some((4_000, 3.0, 0.2));

/// A 48 kHz microphone beside a speaker at another rate: what a USB converter gives.
const fn speaker_at(name: &'static str, rate: u32) -> Case {
    Case {
        name,
        rate,
        microphone: Some(48_000),
        user: SPOKEN,
        replies: &[(100, 8.0)],
        ..QUIET
    }
}

const CASES: [Case; 17] = [
    Case {
        name: "echo_only",
        replies: &[(100, 8.0)],
        ..QUIET
    },
    Case {
        name: "user_alone",
        user: SPOKEN,
        ..QUIET
    },
    Case {
        name: "speech_over_echo",
        user: SPOKEN,
        replies: &[(100, 8.0)],
        ..QUIET
    },
    Case {
        name: "interruption",
        user: Some((2_000, 1.2, 0.2)),
        replies: &[(100, 8.0), (3_500, 2.0)],
        clear: Some(2_400),
        ..QUIET
    },
    Case {
        name: "long_reply",
        seconds: 44,
        replies: &[(100, 40.0)],
        ..QUIET
    },
    Case {
        name: "quiet_voice",
        user: Some((1_000, 8.0, 0.012)),
        ..QUIET
    },
    Case {
        name: "quiet_voice_with_gain",
        auto_gain: true,
        user: Some((1_000, 8.0, 0.012)),
        ..QUIET
    },
    Case {
        name: "device_rate_44100",
        rate: 44_100,
        user: SPOKEN,
        replies: &[(100, 8.0)],
        ..QUIET
    },
    Case {
        name: "no_echo_path",
        acoustic: false,
        user: SPOKEN,
        replies: &[(100, 8.0)],
        ..QUIET
    },
    Case {
        name: "reply_as_it_is_made",
        replies: &[(100, 6.0)],
        trickle: true,
        ..QUIET
    },
    Case {
        name: "muted_for_a_while",
        user: SPOKEN,
        mute: Some((5_000, 6_000)),
        ..QUIET
    },
    speaker_at("speaker_44100", 44_100),
    speaker_at("speaker_96000", 96_000),
    speaker_at("speaker_192000", 192_000),
    speaker_at("speaker_384000", 384_000),
    Case {
        user: Some((2_000, 1.2, 0.2)),
        replies: &[(100, 8.0), (3_500, 2.0)],
        clear: Some(2_400),
        ..speaker_at("speaker_384000_interrupted", 384_000)
    },
    Case {
        user: None,
        ..speaker_at("speaker_384000_echo_only", 384_000)
    },
];

struct Heard {
    /// Microphone audio as sent to the plugin.
    uplink: Vec<i16>,
    /// Microphone audio as the device delivered it.
    microphone: Vec<f32>,
    speaker: Vec<f32>,
    levels: Vec<[f64; 4]>,
    /// Samples waiting in the speaker ring after each 10 ms.
    queued: Vec<u32>,
    /// How long each service of the rings took.
    took: Vec<Duration>,
}

fn run(case: &Case) -> Heard {
    let rate = case.rate as usize;
    let block = rate / 100;
    let mic_rate = case.microphone.unwrap_or(case.rate);
    let mic = mic_rate as usize;
    let flush = Arc::new(Flush::default());
    let (mut capture_in, capture) = HeapRb::<f32>::new(mic * 2).split();
    let (playback, playback_out) = HeapRb::<f32>::new(rate * 4).split();
    let (reference_in, reference) = HeapRb::<f32>::new(rate).split();
    let mut rings = Rings {
        capture,
        playback,
        reference,
    };
    let mut renderer = Renderer::new(playback_out, reference_in, flush.clone(), case.rate);
    let (tx, incoming) = mpsc::channel();
    let mut pipeline = Pipeline::new(&Setup {
        microphone_rate: mic_rate,
        speaker_rate: case.rate,
        acoustic: case.acoustic,
        auto_gain: case.auto_gain,
        muted: false,
    })
    .unwrap();

    let user = case.user.map(|(from, seconds, level)| {
        (
            from * mic / 1000,
            speech(mic_rate, seconds, 128.0, level, 7),
        )
    });
    let mut heard = Heard {
        uplink: Vec::new(),
        microphone: Vec::new(),
        speaker: Vec::new(),
        levels: Vec::new(),
        queued: Vec::new(),
        took: Vec::new(),
    };
    let mut trickle: VecDeque<i16> = VecDeque::new();
    let mut due = 0;
    for tick in 0..case.seconds * 100 {
        let now = tick * 10;
        for (at, seconds) in case.replies {
            if *at == now {
                let reply = pcm16(&speech(WIRE_RATE, *seconds, 205.0, 0.3, *at as u32));
                if case.trickle {
                    trickle.extend(reply);
                    due = now;
                } else {
                    for piece in reply.chunks(2_401) {
                        tx.send(FromPlugin::Speech(piece.to_vec())).unwrap();
                    }
                }
            }
        }
        if !trickle.is_empty() && now >= due {
            let piece = trickle.drain(..trickle.len().min(480)).collect();
            tx.send(FromPlugin::Speech(piece)).unwrap();
            // 20 ms of speech every 20 ms, and every so often a wait longer than what is
            // queued ahead, or than the wait that ends an utterance.
            due += match (now / 10) % 37 {
                0 => 30,
                1 => 50,
                2 => 130,
                _ => 20,
            };
        }
        if case.clear == Some(now) {
            tx.send(FromPlugin::Interrupt).unwrap();
        }

        // The microphone hears the user, a little noise, and the room's answer to the speaker.
        let from = tick * (mic / 100);
        let microphone: Vec<f32> = (from..from + mic / 100)
            .map(|index| {
                let mut sample = ((index * 7_919) % 201) as f32 / 100_000.0 - 0.001;
                if let Some((onset, speech)) = &user {
                    sample += index
                        .checked_sub(*onset)
                        .and_then(|offset| speech.get(offset))
                        .copied()
                        .unwrap_or(0.0);
                }
                if case.acoustic {
                    for (delay, gain) in ROOM {
                        let back = index.checked_sub(delay * mic / 1000);
                        sample += gain
                            * back
                                .and_then(|i| heard.speaker.get(i * rate / mic))
                                .unwrap_or(&0.0);
                    }
                }
                // As a 16-bit converter would give it, which also keeps out the last bit in
                // which one build's sine differs from another's.
                f32::from((sample.clamp(-1.0, 1.0) * 32_767.0) as i16) / 32_768.0
            })
            .collect();
        capture_in.push_slice(&microphone);
        heard.microphone.extend(&microphone);

        let mut out = vec![0.0; block];
        renderer.render(&mut out);
        heard.speaker.extend(&out);

        let muted = case
            .mute
            .is_some_and(|(from, to)| (from..to).contains(&now));
        for half in 0..2 {
            let began = Instant::now();
            pipeline
                .service(
                    Duration::from_millis((now + half * 5) as u64),
                    &mut rings,
                    &flush,
                    || incoming.try_recv().ok(),
                    muted,
                    |frame| {
                        let (pairs, _) = frame.as_chunks::<2>();
                        heard
                            .uplink
                            .extend(pairs.iter().map(|pair| i16::from_le_bytes(*pair)));
                    },
                )
                .unwrap();
            heard.took.push(began.elapsed());
        }
        heard.queued.push(rings.playback.occupied_len() as u32);
        if tick % 5 == 4 {
            let levels = pipeline.levels();
            heard.levels.push([
                levels.input,
                f64::from(u8::from(levels.silent)),
                levels.microphone,
                levels.speaker,
            ]);
        }
    }
    heard
}

/// FNV-1a: enough to tell whether two runs gave the same samples.
fn hash(bytes: impl IntoIterator<Item = u8>) -> String {
    let value = bytes
        .into_iter()
        .fold(0xcbf2_9ce4_8422_2325_u64, |value, byte| {
            (value ^ u64::from(byte)).wrapping_mul(0x0000_0100_0000_01b3)
        });
    format!("{value:016x}")
}

/// The level of some samples in dB of full scale, to a tenth.
fn decibels(samples: impl ExactSizeIterator<Item = f64>) -> f64 {
    let count = samples.len().max(1) as f64;
    let power = samples.map(|sample| sample * sample).sum::<f64>() / count;
    (100.0 * power.max(1e-12).log10()).round() / 10.0
}

fn level(samples: &[i16]) -> f64 {
    decibels(samples.iter().map(|sample| f64::from(*sample) / 32_768.0))
}

fn between(samples: &[i16], from: usize, to: usize) -> &[i16] {
    let per_ms = WIRE_RATE as usize / 1000;
    &samples[(from * per_ms).min(samples.len())..(to * per_ms).min(samples.len())]
}

fn summary(heard: &Heard) -> Value {
    let speaker = pcm16(&heard.speaker);
    json!({
        "uplink_samples": heard.uplink.len(),
        "uplink_hash": hash(heard.uplink.iter().flat_map(|s| s.to_le_bytes())),
        "speaker_samples": heard.speaker.len(),
        "speaker_hash": hash(heard.speaker.iter().flat_map(|s| s.to_le_bytes())),
        "levels_hash": hash(heard.levels.iter().flatten().flat_map(|v| v.to_le_bytes())),
        "queued_hash": hash(heard.queued.iter().flat_map(|v| v.to_le_bytes())),
        "clipped": heard.uplink.iter().filter(|s| s.unsigned_abs() >= 32_767).count(),
        "uplink_db": heard.uplink.chunks(WIRE_RATE as usize / 2).map(level).collect::<Vec<_>>(),
        "speaker_db": speaker.chunks(speaker.len() / heard.levels.len() * 10).map(level).collect::<Vec<_>>(),
    })
}

/// What a person would ask of the echo canceller, in numbers.
fn measures(runs: &[(&Case, Heard)]) -> Value {
    let of = |name: &str| &runs.iter().find(|(case, _)| case.name == name).unwrap().1;
    let echo = of("echo_only");
    let microphone = decibels(
        echo.microphone[3 * 48_000..8 * 48_000]
            .iter()
            .map(|s| f64::from(*s)),
    );
    let reduction = microphone - level(between(&echo.uplink, 3_000, 8_000));
    let high = of("speaker_384000_echo_only");
    let reduction_high = decibels(
        high.microphone[3 * 48_000..8 * 48_000]
            .iter()
            .map(|s| f64::from(*s)),
    ) - level(between(&high.uplink, 3_000, 8_000));
    let spoken = |name: &str| level(between(&of(name).uplink, 4_000, 7_000));
    let first = |name: &str| {
        of(name).uplink[4_000 * 24..]
            .chunks(480)
            .position(|frame| level(frame) > -40.0)
            .map(|frame| frame * 20)
    };
    let tenth = |value: f64| (value * 10.0).round() / 10.0;
    json!({
        "echo_reduced_db": tenth(reduction),
        "echo_reduced_at_384000_db": tenth(reduction_high),
        "speech_over_echo_against_alone_db": tenth(spoken("speech_over_echo") - spoken("user_alone")),
        "first_sound_of_the_user_ms": { "alone": first("user_alone"), "over_echo": first("speech_over_echo") },
    })
}

#[test]
fn the_audio_path_does_what_it_did() {
    let runs: Vec<(&Case, Heard)> = CASES.iter().map(|case| (case, run(case))).collect();
    let mut now = serde_json::Map::new();
    now.insert("measures".into(), measures(&runs));
    for (case, heard) in &runs {
        now.insert(case.name.into(), summary(heard));
    }
    let now = Value::Object(now);
    if std::env::var("SAYSO_GOLDEN").is_ok_and(|value| value == "write") {
        std::fs::write(GOLDEN, format!("{now:#}\n")).unwrap();
        return;
    }
    // Another processor or system library rounds differently; the samples are those of the Mac
    // the file was taken on.
    if !cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        return;
    }
    let golden: Value = serde_json::from_str(&std::fs::read_to_string(GOLDEN).unwrap()).unwrap();
    for (name, expected) in golden.as_object().unwrap() {
        assert_eq!(&now[name], expected, "{name} changed");
    }
    assert_eq!(
        now.as_object().unwrap().len(),
        golden.as_object().unwrap().len()
    );
}

/// Times the service of the rings by itself:
/// `cargo test --release tick_times -- --ignored --nocapture`.
#[test]
#[ignore = "a timing, to be read by a person"]
fn tick_times() {
    for name in [
        "speech_over_echo",
        "device_rate_44100",
        "speaker_44100",
        "speaker_96000",
        "speaker_192000",
        "speaker_384000",
    ] {
        let case = CASES.iter().find(|case| case.name == name).unwrap();
        let mut took: Vec<Duration> = (0..5).flat_map(|_| run(case).took).collect();
        took.sort();
        let ms = |duration: Duration| duration.as_secs_f64() * 1000.0;
        println!(
            "{name} mean {:.4} p99 {:.3} worst {:.3} ms",
            ms(took.iter().sum::<Duration>()) / took.len() as f64,
            ms(took[took.len() * 99 / 100]),
            ms(*took.last().unwrap()),
        );
    }
}
