//! The thread that keeps the sound of a connected call moving: it services the pipeline every
//! few milliseconds with the devices' rings and the relay's two ends, and reports the levels.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::thread::JoinHandle;
use std::time::Duration;
use std::time::Instant;

use ringbuf::traits::Consumer;
use serde_json::json;

use super::devices::Devices;
use super::devices::Rings;
use super::pipeline::Pipeline;
use super::pipeline::Setup;
use crate::protocol::Emitter;
use crate::relay;
use crate::relay::ToPlugin;

const SERVICE_EVERY: Duration = Duration::from_millis(5);
const LEVELS_EVERY: Duration = Duration::from_millis(50);

/// What the command loop asks of a running pump.
#[derive(Default)]
struct Asked {
    muted: AtomicBool,
    deaf: AtomicBool,
    stop: AtomicBool,
}

pub struct Pump {
    asked: Arc<Asked>,
    thread: Option<JoinHandle<()>>,
}

impl Pump {
    pub fn start(
        mut io: Devices,
        relay: relay::Ends,
        emitter: Emitter,
        muted: bool,
        auto_gain: bool,
    ) -> anyhow::Result<Self> {
        let mut rings = io
            .rings
            .take()
            .ok_or_else(|| anyhow::anyhow!("the audio devices are already in use"))?;
        let mut pipeline = Pipeline::new(&Setup {
            microphone_rate: io.input.rate,
            speaker_rate: io.output.rate,
            acoustic: io.acoustic,
            auto_gain,
            muted,
        })?;
        let asked = Arc::new(Asked::default());
        asked.muted.store(muted, Ordering::Release);
        let shared = asked.clone();
        let thread = std::thread::Builder::new()
            .name("audio-pump".into())
            .spawn(move || {
                if let Err(error) = run(
                    &mut pipeline,
                    &mut io,
                    &mut rings,
                    &relay,
                    &emitter,
                    &shared,
                ) {
                    emitter.error(format!("the call's audio stopped: {error}"), true);
                }
            })?;
        Ok(Self {
            asked,
            thread: Some(thread),
        })
    }

    pub fn set_muted(&self, muted: bool) {
        self.asked.muted.store(muted, Ordering::Release);
    }

    /// Closes the microphone for good.
    pub fn deafen(&self) {
        self.asked.deaf.store(true, Ordering::Release);
    }
}

impl Drop for Pump {
    fn drop(&mut self) {
        self.asked.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn run(
    pipeline: &mut Pipeline,
    io: &mut Devices,
    rings: &mut Rings,
    relay: &relay::Ends,
    emitter: &Emitter,
    asked: &Asked,
) -> anyhow::Result<()> {
    // What the microphone picked up before the call connected is no part of it.
    rings.capture.clear();
    let began = Instant::now();
    let mut reported = Duration::ZERO;
    let mut told_of_loss = false;
    let mut deaf = false;
    // The plugin has yet to be told of a new microphone, ahead of anything from it.
    let mut new_microphone = false;
    while !asked.stop.load(Ordering::Acquire) {
        if !deaf && asked.deaf.load(Ordering::Acquire) {
            deaf = true;
            io.close_input();
        }
        if !deaf && let Some(changed) = io.changed_microphone() {
            rings.capture = changed.ring;
            pipeline.change_microphone(changed.info.rate)?;
            new_microphone = true;
            emitter.emit(json!({
                "type": "microphone",
                "name": changed.info.name,
                "rate": changed.info.rate,
                "channels": changed.info.channels,
            }));
        }
        if new_microphone {
            new_microphone = relay.to_plugin.try_send(ToPlugin::NewMicrophone).is_err();
        }
        let muted = asked.muted.load(Ordering::Acquire);
        let now = began.elapsed();
        let dropped = pipeline.service(
            now,
            rings,
            &io.flush,
            || relay.from_plugin.try_recv().ok(),
            muted,
            // A relay that falls behind loses microphone audio rather than delaying it.
            |frame| {
                let _ = relay.to_plugin.try_send(ToPlugin::Audio(frame));
            },
        )?;
        if dropped > 0 && !told_of_loss {
            told_of_loss = true;
            emitter.emit(json!({
                "type": "warning",
                "message": "More speech was waiting than can be kept, so the oldest of it was dropped",
            }));
        }
        if now.saturating_sub(reported) >= LEVELS_EVERY {
            reported = now;
            let levels = pipeline.levels();
            let rounded = |level: f64| (level * 1000.0).round() / 1000.0;
            emitter.emit(json!({
                "type": "levels",
                "input": rounded(levels.input),
                "silent": levels.silent,
                "mic": rounded(levels.microphone),
                "speaker": rounded(levels.speaker),
                "muted": muted,
            }));
        }
        std::thread::sleep(SERVICE_EVERY);
    }
    Ok(())
}
