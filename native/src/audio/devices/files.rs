//! WAV files, or nothing, where a device would be: for tests, and for reading aloud with no
//! microphone. They run at a device's pace.

use std::fs::File;
use std::io::BufReader;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

use ringbuf::HeapCons;
use ringbuf::traits::Producer;

use super::EndpointInfo;
use super::NOMINAL_RATE;
use super::SpeakerRings;
use super::callback::Flush;
use super::capture_ring;
use super::speaker_rings;
use super::worker::Worker;

const BLOCK_EVERY: Duration = Duration::from_millis(10);

/// Runs `block` every 10 ms, making up for any that came late, until told to stop.
fn paced(stop: &AtomicBool, mut block: impl FnMut()) {
    let mut due = Instant::now();
    while !stop.load(Ordering::Acquire) {
        std::thread::sleep(due.saturating_duration_since(Instant::now()));
        block();
        due += BLOCK_EVERY;
    }
}

/// A microphone that hears the file and then silence; with no file, silence from the start.
pub fn microphone(path: Option<&str>) -> anyhow::Result<(Worker, EndpointInfo, HeapCons<f32>)> {
    let (samples, info) = match path {
        Some(path) => read(path)?,
        None => (
            Vec::new(),
            EndpointInfo {
                name: "none".into(),
                rate: NOMINAL_RATE,
                channels: 1,
            },
        ),
    };
    let (mut ring, taken) = capture_ring(info.rate);
    let size = (info.rate / 100) as usize;
    let worker = Worker::spawn("audio-file-input", move |stop| {
        let mut rest = samples.as_slice();
        let mut block = vec![0.0; size];
        paced(stop, || {
            let (now, later) = rest.split_at(size.min(rest.len()));
            block[..now.len()].copy_from_slice(now);
            block[now.len()..].fill(0.0);
            rest = later;
            ring.push_slice(&block);
        });
    })?;
    Ok((worker, info, taken))
}

/// The samples of a WAV file, mixed down to one channel.
fn read(path: &str) -> anyhow::Result<(Vec<f32>, EndpointInfo)> {
    let reader = hound::WavReader::open(path)
        .map_err(|error| anyhow::anyhow!("{path} cannot be read as the microphone: {error}"))?;
    let spec = reader.spec();
    let info = EndpointInfo {
        name: format!("file:{path}"),
        rate: spec.sample_rate,
        channels: spec.channels,
    };
    Ok((mixed(reader), info))
}

fn mixed(mut reader: hound::WavReader<BufReader<File>>) -> Vec<f32> {
    let spec = reader.spec();
    let samples: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples().filter_map(Result::ok).collect(),
        hound::SampleFormat::Int => {
            let full = (1_i64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .filter_map(Result::ok)
                .map(|sample| sample as f32 / full)
                .collect()
        }
    };
    samples
        .chunks(usize::from(spec.channels.max(1)))
        .map(|frame| frame.iter().sum::<f32>() / frame.len() as f32)
        .collect()
}

/// A speaker that writes what it is given to a file, or plays it to nowhere.
pub fn speaker(
    path: Option<String>,
    flush: Arc<Flush>,
) -> anyhow::Result<(Worker, EndpointInfo, SpeakerRings)> {
    let info = EndpointInfo {
        name: path
            .as_ref()
            .map_or_else(|| "none".into(), |path| format!("file:{path}")),
        rate: NOMINAL_RATE,
        channels: 1,
    };
    let (rings, mut renderer) = speaker_rings(NOMINAL_RATE, flush);
    let worker = Worker::spawn("audio-file-output", move |stop| {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: NOMINAL_RATE,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        // A file that cannot be written leaves a speaker that plays to nowhere.
        let mut file = path.and_then(|path| hound::WavWriter::create(path, spec).ok());
        let mut block = vec![0.0f32; (NOMINAL_RATE / 100) as usize];
        paced(stop, || {
            renderer.render(&mut block);
            if let Some(file) = &mut file {
                for sample in &block {
                    let sample = sample.clamp(-1.0, 1.0) * f32::from(i16::MAX);
                    let _ = file.write_sample(sample as i16);
                }
            }
        });
        if let Some(file) = file {
            let _ = file.finalize();
        }
    })?;
    Ok((worker, info, rings))
}
