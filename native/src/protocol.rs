//! Newline-delimited JSON messages exchanged with the plugin over stdio.

use std::io::Write;
use std::sync::Arc;
use std::sync::Mutex;

use serde::Deserialize;

pub const PROTOCOL_VERSION: u32 = 2;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Command {
    /// Open the audio devices.
    Start {
        #[serde(default)]
        input: InputSpec,
        #[serde(default)]
        output: OutputSpec,
        /// Lower other apps' audio for the length of the call.
        #[serde(default, rename = "duckOthers")]
        duck_others: bool,
        /// Raise a quiet voice, and with it whatever else is quiet.
        #[serde(default, rename = "autoGain")]
        auto_gain: bool,
    },
    /// Connect to the plugin's audio relay and start audio.
    Connect { url: String, token: String },
    /// Mute or unmute the microphone. Silence keeps flowing so the stream stays alive.
    Mute { muted: bool },
    /// Close the microphone for good and go on playing: a hang up that lets a reading end.
    /// `deafened` follows.
    Deafen {},
    /// Watch the keys that are down now, the shortcut being one. `released` follows once
    /// they are let go, at once when none is down.
    Hold {},
    /// List the default audio devices without starting a call.
    Devices {},
    /// Say whether the system allows the microphone, without opening it or asking the user.
    Access {},
    /// Tear everything down and exit.
    Close {},
}

/// Microphone source: the default input device, "none" (no microphone is opened, for reading
/// aloud alone), or a WAV file (headless testing).
#[derive(Debug, Default, Deserialize)]
#[serde(untagged)]
pub enum InputSpec {
    #[default]
    #[serde(skip)]
    Device,
    Named(String),
    File {
        file: String,
    },
}

/// Speaker sink: the default output device, "none" (discard), or a WAV file.
#[derive(Debug, Default, Deserialize)]
#[serde(untagged)]
pub enum OutputSpec {
    #[default]
    #[serde(skip)]
    Device,
    Named(String),
    File {
        file: String,
    },
}

/// Writes one JSON object per line to stdout. Cloneable and thread-safe.
#[derive(Clone)]
pub struct Emitter {
    out: Arc<Mutex<std::io::Stdout>>,
}

impl Emitter {
    pub fn new() -> Self {
        Self {
            out: Arc::new(Mutex::new(std::io::stdout())),
        }
    }

    pub fn emit(&self, value: serde_json::Value) {
        let Ok(mut line) = serde_json::to_vec(&value) else {
            return;
        };
        line.push(b'\n');
        if let Ok(mut out) = self.out.lock() {
            let _ = out.write_all(&line);
            let _ = out.flush();
        }
    }

    /// The system does not let the responsible app use the microphone.
    pub fn refused(&self, access: crate::access::Access) {
        let app = crate::access::app();
        let whom = app.as_deref().unwrap_or("this app");
        self.emit(serde_json::json!({
            "type": "error",
            "code": "microphone-denied",
            "access": access.name(),
            "app": app,
            "message": format!(
                "Microphone access is turned off for {whom}. Allow it in System Settings › Privacy & Security › Microphone, then call again."
            ),
            "fatal": false,
        }));
    }

    pub fn error(&self, message: impl std::fmt::Display, fatal: bool) {
        self.emit(serde_json::json!({
            "type": "error",
            "message": message.to_string(),
            "fatal": fatal,
        }));
    }
}
