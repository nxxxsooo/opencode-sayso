//! The system's default devices, through CPAL.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;

use cpal::FromSample;
use cpal::SampleFormat;
use cpal::SizedSample;
use cpal::traits::DeviceTrait;
use cpal::traits::HostTrait;
use cpal::traits::StreamTrait;
use ringbuf::HeapProd;
use serde_json::Value;
use serde_json::json;

use super::EndpointInfo;
use super::SpeakerRings;
use super::callback;
use super::callback::Flush;
use super::callback::Renderer;
use super::capture_ring;
use super::follow::Microphone;
use super::follow::Microphones;
use super::speaker_rings;
use super::worker::Worker;
use crate::protocol::Emitter;

/// How long a device may take to start.
const START_PATIENCE: Duration = Duration::from_secs(10);

/// Calls `$build::<T>` with the device's sample type.
macro_rules! by_format {
    ($what:literal, $format:expr, $build:ident($($argument:expr),*)) => {
        match $format {
            SampleFormat::F32 => $build::<f32>($($argument),*),
            SampleFormat::F64 => $build::<f64>($($argument),*),
            SampleFormat::I16 => $build::<i16>($($argument),*),
            SampleFormat::I32 => $build::<i32>($($argument),*),
            SampleFormat::U8 => $build::<u8>($($argument),*),
            SampleFormat::U16 => $build::<u16>($($argument),*),
            other => anyhow::bail!("unsupported {} sample format {other}", $what),
        }
    };
}

/// Opens a stream on a thread of its own, which holds it until the worker is dropped: a
/// stream stays on the thread that made it.
fn held<Opened: Send + 'static>(
    thread: &str,
    what: &str,
    open: impl FnOnce() -> anyhow::Result<(cpal::Stream, Opened)> + Send + 'static,
) -> anyhow::Result<(Worker, Opened)> {
    let (ready, started) = mpsc::channel();
    let worker = Worker::spawn(thread, move |stop| match open() {
        Ok((stream, opened)) => {
            if ready.send(Ok(opened)).is_ok() {
                while !stop.load(Ordering::Acquire) {
                    std::thread::park();
                }
            }
            drop(stream);
        }
        Err(error) => {
            let _ = ready.send(Err(error));
        }
    })?;
    match started.recv_timeout(START_PATIENCE) {
        Ok(opened) => Ok((worker, opened?)),
        Err(_) => {
            worker.abandon();
            anyhow::bail!("{what} did not start")
        }
    }
}

/// The system's microphones.
pub struct SystemMicrophones(pub Emitter);

fn default_input() -> Option<cpal::Device> {
    cpal::default_host().default_input_device()
}

fn identity(device: &cpal::Device) -> Option<String> {
    let id = device.id().ok().map(|id| format!("{id:?}"));
    id.or_else(|| name(device))
}

impl Microphones for SystemMicrophones {
    fn default_id(&self) -> Option<String> {
        identity(&default_input()?)
    }

    fn open(&self, cancelled: &Arc<AtomicBool>) -> anyhow::Result<Microphone> {
        let emitter = self.0.clone();
        let cancelled = cancelled.clone();
        let (stream, (id, info, ring, lost)) = held("audio-input", "microphone", move || {
            let device = default_input().ok_or_else(|| anyhow::anyhow!("no microphone found"))?;
            let supported = device.default_input_config()?;
            let config = supported.config();
            let (ring, taken) = capture_ring(config.sample_rate);
            let lost = Arc::new(AtomicBool::new(false));
            let errors = lost_or_reported(lost.clone(), report(emitter, "microphone"));
            let stream = by_format!(
                "microphone",
                supported.sample_format(),
                input_stream(&device, config, ring, errors)
            )?;
            anyhow::ensure!(
                !cancelled.load(Ordering::Acquire),
                "the microphone is no longer wanted"
            );
            stream.play()?;
            let opened = (identity(&device), info(&device, config), taken, lost);
            Ok((stream, opened))
        })?;
        Ok(Microphone {
            id,
            info,
            ring,
            lost,
            stream,
        })
    }
}

/// A microphone's stream that will deliver no more, or not as it was opened, is opened again
/// by whoever watches `lost`, and nothing is said of it.
fn lost_or_reported(
    lost: Arc<AtomicBool>,
    mut report: impl FnMut(cpal::Error) + Send,
) -> impl FnMut(cpal::Error) + Send {
    move |error: cpal::Error| match error.kind() {
        cpal::ErrorKind::DeviceNotAvailable | cpal::ErrorKind::StreamInvalidated => {
            lost.store(true, Ordering::Release);
        }
        _ => report(error),
    }
}

pub fn speaker(
    flush: Arc<Flush>,
    emitter: Emitter,
) -> anyhow::Result<(Worker, EndpointInfo, SpeakerRings)> {
    let (worker, (info, rings)) = held("audio-output", "speaker", move || {
        let device = cpal::default_host()
            .default_output_device()
            .ok_or_else(|| anyhow::anyhow!("no speaker found"))?;
        let supported = device.default_output_config()?;
        let config = supported.config();
        let (rings, renderer) = speaker_rings(config.sample_rate, flush);
        let errors = report(emitter, "speaker");
        let stream = by_format!(
            "speaker",
            supported.sample_format(),
            output_stream(&device, config, renderer, errors)
        )?;
        stream.play()?;
        Ok((stream, (info(&device, config), rings)))
    })?;
    Ok((worker, info, rings))
}

fn input_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    mut ring: HeapProd<f32>,
    errors: impl FnMut(cpal::Error) + Send + 'static,
) -> anyhow::Result<cpal::Stream>
where
    T: SizedSample + Send + 'static,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels);
    let stream = device.build_input_stream(
        config,
        move |data: &[T], _: &cpal::InputCallbackInfo| callback::capture(data, channels, &mut ring),
        errors,
        None,
    )?;
    Ok(stream)
}

fn output_stream<T>(
    device: &cpal::Device,
    config: cpal::StreamConfig,
    mut renderer: Renderer,
    errors: impl FnMut(cpal::Error) + Send + 'static,
) -> anyhow::Result<cpal::Stream>
where
    T: SizedSample + FromSample<f32> + Send + 'static,
{
    let channels = usize::from(config.channels);
    // A second's worth, so that the callback has no reason to allocate.
    let mut mono = Vec::with_capacity(config.sample_rate as usize);
    let stream = device.build_output_stream(
        config,
        move |data: &mut [T], _: &cpal::OutputCallbackInfo| {
            renderer.fill(data, channels, &mut mono);
        },
        errors,
        None,
    )?;
    Ok(stream)
}

/// What a running stream's errors are told as.
fn report(emitter: Emitter, which: &'static str) -> impl FnMut(cpal::Error) + Send {
    move |error: cpal::Error| match error.kind() {
        // A ring that ran over or under: what it costs is heard, not told.
        cpal::ErrorKind::Xrun => {}
        cpal::ErrorKind::DeviceChanged => emitter.emit(json!({
            "type": "warning",
            "message": format!("{which} device changed"),
        })),
        _ => emitter.error(format!("{which} device error: {error}"), false),
    }
}

fn name(device: &cpal::Device) -> Option<String> {
    let description = device.description().ok()?;
    Some(description.name().to_string())
}

fn info(device: &cpal::Device, config: cpal::StreamConfig) -> EndpointInfo {
    EndpointInfo {
        name: name(device).unwrap_or_else(|| "default".into()),
        rate: config.sample_rate,
        channels: config.channels,
    }
}

/// The default devices as they stand, without opening them: what `--devices` prints.
pub fn describe_defaults() -> Value {
    let host = cpal::default_host();
    let describe =
        |device: Option<cpal::Device>,
         config: fn(&cpal::Device) -> Result<cpal::SupportedStreamConfig, cpal::Error>| {
            let Some(device) = device else {
                return Value::Null;
            };
            let name = name(&device).unwrap_or_else(|| "unknown".into());
            match config(&device) {
                Ok(config) => json!({
                    "name": name,
                    "rate": config.sample_rate(),
                    "channels": config.channels(),
                }),
                Err(error) => json!({ "name": name, "error": error.to_string() }),
            }
        };
    json!({
        "type": "devices",
        "host": host.id().name(),
        "input": describe(host.default_input_device(), |device| device.default_input_config()),
        "output": describe(host.default_output_device(), |device| device.default_output_config()),
    })
}
