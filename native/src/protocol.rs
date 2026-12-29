//! What the plugin and the helper say to each other: one JSON object to a line on stdio.
//!
//! Every command carries an `id`. Its answer, or the error that stands in for one, carries the
//! same `id`. What the helper reports by itself (that it is ready, levels, a key let go, a
//! device that failed) carries none.

use std::io::BufRead;
use std::io::Write;
use std::sync::mpsc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;
use serde_json::json;

use crate::access::Access;

/// The plugin refuses a helper that says another number: it goes up whenever either side
/// would misread the other.
pub const PROTOCOL_VERSION: u32 = 3;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Command {
    /// Open the audio devices. Answered by `audio`, after `access` where the system asks first.
    Start {
        #[serde(default)]
        input: Endpoint,
        #[serde(default)]
        output: Endpoint,
        /// Raise a quiet voice, and with it whatever else is quiet.
        #[serde(default, rename = "autoGain")]
        auto_gain: bool,
    },
    /// Connect to the plugin's audio relay and start audio. Answered by `connected`.
    Connect { url: String, token: String },
    /// Mute or unmute the microphone; silence goes on being sent. Answered by `muted`.
    Mute { muted: bool },
    /// Close the microphone for good and go on playing: a hang up that lets a reading end.
    /// Answered by `deafened`.
    Deafen,
    /// Watch the keys that are down now, the shortcut being one. `released` follows once
    /// they are let go, at once when none is down.
    Hold,
    /// The default audio devices, without starting a call. Answered by `devices`.
    Devices,
    /// Whether the system allows the microphone, without opening it or asking the user.
    /// Answered by `access`.
    Access,
    /// Tear everything down and exit. Answered by `closed`.
    Close,
}

/// Where the microphone's sound comes from, or the speaker's goes.
#[derive(Debug, Default, Deserialize)]
#[serde(untagged)]
pub enum Endpoint {
    /// The system's default device.
    #[default]
    #[serde(skip)]
    Device,
    /// "none" is nothing at all; any other name is the default device.
    Named(String),
    /// A WAV file, for testing without devices.
    File { file: String },
}

#[derive(Debug)]
pub struct Request {
    pub id: u64,
    pub command: Command,
}

/// A line that is no command, and whose it was where it says.
#[derive(Debug)]
pub struct Unreadable {
    pub id: Option<u64>,
    pub reason: String,
}

/// How long the call has to close down once stdin has, before the process is ended regardless:
/// a plugin that died must not leave a helper holding the microphone, whatever a device is doing.
const LAST_WAIT: Duration = Duration::from_secs(3);

/// The commands on stdin as they come, read on a thread of their own so that the call is never
/// waiting on the pipe. The channel closes with stdin, and the process ends soon after.
pub fn requests() -> mpsc::Receiver<Result<Request, Unreadable>> {
    let (read, requests) = mpsc::channel();
    std::thread::spawn(move || {
        let lines = std::io::stdin().lock().lines().map_while(Result::ok);
        for line in lines.filter(|line| !line.trim().is_empty()) {
            if read.send(parse(&line)).is_err() {
                // Nobody takes them: the helper is closing by itself.
                return;
            }
        }
        drop(read);
        std::thread::sleep(LAST_WAIT);
        std::process::exit(0);
    });
    requests
}

fn parse(line: &str) -> Result<Request, Unreadable> {
    let unreadable = |id, reason: String| Unreadable { id, reason };
    let value: Value =
        serde_json::from_str(line).map_err(|error| unreadable(None, error.to_string()))?;
    let Some(id) = value.get("id").and_then(Value::as_u64) else {
        return Err(unreadable(None, "it has no id".into()));
    };
    let command =
        Command::deserialize(value).map_err(|error| unreadable(Some(id), error.to_string()))?;
    Ok(Request { id, command })
}

/// Writes to stdout, a whole line at a time from whichever thread.
#[derive(Clone)]
pub struct Emitter;

impl Emitter {
    /// The first line: the helper is running, and speaks this.
    pub fn ready(&self, version: &str) {
        self.emit(json!({ "type": "ready", "version": version, "protocol": PROTOCOL_VERSION }));
    }

    /// The last line, which answers `close` where that was asked.
    pub fn closed(&self, asked: Option<u64>) {
        let event = json!({ "type": "closed" });
        match asked {
            Some(id) => self.reply(id, event),
            None => self.emit(event),
        }
    }

    /// Something the helper reports by itself.
    pub fn emit(&self, event: Value) {
        let line = format!("{event}\n");
        let mut out = std::io::stdout().lock();
        // With nobody left to read, the closing of stdin ends the helper.
        let _ = out.write_all(line.as_bytes()).and_then(|()| out.flush());
    }

    /// The answer to the command `id`.
    pub fn reply(&self, id: u64, mut event: Value) {
        event["id"] = id.into();
        self.emit(event);
    }

    /// Something that went wrong by itself. A `fatal` one ends the call.
    pub fn error(&self, message: impl std::fmt::Display, fatal: bool) {
        self.emit(json!({ "type": "error", "message": message.to_string(), "fatal": fatal }));
    }

    /// The command `id` could not be done. None is a line that does not say whose it is.
    pub fn fail(&self, id: Option<u64>, message: impl std::fmt::Display) {
        let event = json!({ "type": "error", "message": message.to_string(), "fatal": false });
        match id {
            Some(id) => self.reply(id, event),
            None => self.emit(event),
        }
    }

    /// The system does not let the responsible app use the microphone.
    pub fn refused(&self, id: u64, access: Access) {
        let app = crate::access::app();
        let whom = app.as_deref().unwrap_or("this app");
        self.reply(
            id,
            json!({
                "type": "error",
                "code": "microphone-denied",
                "access": access.name(),
                "app": app,
                "message": format!(
                    "Microphone access is turned off for {whom}. Allow it in System Settings › Privacy & Security › Microphone, then call again."
                ),
                "fatal": false,
            }),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_carries_its_id_and_a_bad_one_says_whose_it_was() {
        let request = parse(r#"{"type":"mute","muted":true,"id":7}"#).unwrap();
        assert_eq!(request.id, 7);
        assert!(matches!(request.command, Command::Mute { muted: true }));
        assert!(matches!(
            parse(r#"{"type":"close","id":8}"#).unwrap().command,
            Command::Close
        ));
        assert_eq!(parse(r#"{"type":"sing","id":9}"#).unwrap_err().id, Some(9));
        assert_eq!(parse(r#"{"type":"close"}"#).unwrap_err().id, None);
        assert_eq!(parse("close").unwrap_err().id, None);
    }
}
