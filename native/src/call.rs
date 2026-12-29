//! The one call a helper serves: how far it has come, and what each command does to it.
//!
//! idle → (asking →) open → connected → deafened. What the system refuses or a device that
//! does not open leads back to idle.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use crate::access;
use crate::access::Access;
use crate::access::Step;
use crate::audio;
use crate::audio::devices::Devices;
use crate::audio::devices::Microphones;
use crate::audio::devices::Sink;
use crate::audio::devices::Source;
use crate::audio::devices::SystemMicrophones;
use crate::audio::pump::Pump;
use crate::keys;
use crate::protocol::Command;
use crate::protocol::Emitter;
use crate::protocol::Endpoint;
use crate::relay::Relay;

/// How often the system is asked whether the user has answered its microphone prompt.
const ACCESS_POLL: Duration = Duration::from_millis(250);

/// How often a held key is looked at, and only then.
const KEY_POLL: Duration = Duration::from_millis(15);

/// What a call asks of the system, so that a test can answer in its place.
struct System {
    /// Whether the microphone may be used: asked without opening it and without a prompt.
    /// `device` is false for a file, which needs nobody's leave.
    access: fn(device: bool) -> Access,
    /// The keys that are down, modifiers left out.
    keys: fn() -> Vec<u16>,
    microphones: Arc<dyn Microphones>,
}

impl Default for System {
    fn default() -> Self {
        Self {
            access: |device| {
                if device {
                    access::microphone()
                } else {
                    Access::Unknown
                }
            },
            keys: keys::down,
            microphones: Arc::new(SystemMicrophones(Emitter)),
        }
    }
}

/// What `start` asked for.
#[derive(Clone)]
struct Wanted {
    input: Source,
    output: Sink,
    auto_gain: bool,
}

/// Audio running to and from the relay. The pump is dropped before the relay it feeds.
struct Running {
    pump: Pump,
    _relay: Relay,
}

#[derive(Default)]
enum State {
    #[default]
    Idle,
    /// The system is asking the user for the microphone. The devices stay open meanwhile,
    /// which is what keeps the question up.
    Asking {
        devices: Devices,
        wanted: Wanted,
        /// The `start` that is still to be answered.
        request: u64,
    },
    /// The devices are open and wait for the relay.
    Open {
        devices: Devices,
        auto_gain: bool,
    },
    Connected(Running),
    /// The microphone is closed for good; what is left is played.
    Deafened(Running),
}

#[derive(Default)]
pub struct Call {
    system: System,
    state: State,
    muted: bool,
    /// The keys that were down when a hold began, until they are let go.
    held: Option<Vec<u16>>,
}

impl Call {
    /// How soon the call wants to be looked at again with nothing said to it.
    pub fn poll(&self) -> Duration {
        if self.held.is_some() {
            KEY_POLL
        } else {
            ACCESS_POLL
        }
    }

    /// Does what one command asks, and answers it. An error is the caller's to report.
    pub fn handle(&mut self, id: u64, command: Command, emitter: &Emitter) -> anyhow::Result<()> {
        match command {
            Command::Start {
                input,
                output,
                auto_gain,
            } => self.start(id, input, output, auto_gain, emitter)?,
            Command::Connect { url, token } => {
                self.connect(&url, &token, emitter)?;
                emitter.reply(id, json!({ "type": "connected" }));
            }
            Command::Mute { muted } => {
                self.muted = muted;
                if let State::Connected(running) | State::Deafened(running) = &self.state {
                    running.pump.set_muted(muted);
                }
                emitter.reply(id, json!({ "type": "muted", "muted": muted }));
            }
            Command::Deafen => {
                self.deafen();
                self.held = None;
                emitter.reply(id, json!({ "type": "deafened" }));
            }
            Command::Hold => {
                self.held = Some((self.system.keys)());
                self.released(emitter);
            }
            Command::Devices => emitter.reply(id, audio::devices::describe_defaults()),
            Command::Access => emitter.reply(id, access::describe()),
            // The command loop ends on it.
            Command::Close => {}
        }
        Ok(())
    }

    fn start(
        &mut self,
        id: u64,
        input: Endpoint,
        output: Endpoint,
        auto_gain: bool,
        emitter: &Emitter,
    ) -> anyhow::Result<()> {
        if !matches!(self.state, State::Idle) {
            anyhow::bail!("session already started");
        }
        let microphone = match &input {
            Endpoint::File { .. } => false,
            Endpoint::Named(name) => name != "none",
            Endpoint::Device => true,
        };
        let access = (self.system.access)(microphone);
        if access.refused() {
            emitter.refused(id, access);
            return Ok(());
        }
        let wanted = Wanted {
            input: match input {
                Endpoint::File { file } => Source::File(file),
                Endpoint::Named(name) if name == "none" => Source::Silence,
                Endpoint::Named(_) | Endpoint::Device => {
                    Source::Device(self.system.microphones.clone())
                }
            },
            output: match output {
                Endpoint::File { file } => Sink::File(file),
                Endpoint::Named(name) if name == "none" => Sink::Nowhere,
                Endpoint::Named(_) | Endpoint::Device => Sink::Device,
            },
            auto_gain,
        };
        // Ahead of the call itself: a refusal or a missing device ends it before anything is paid for.
        let devices = open(&wanted, emitter)?;
        if access == Access::Undetermined {
            // Opening the microphone made the system ask. `audio` follows the answer.
            self.state = State::Asking {
                devices,
                wanted,
                request: id,
            };
            emitter.emit(json!({
                "type": "access",
                "microphone": "asking",
                "app": access::app(),
            }));
            return Ok(());
        }
        self.opened(id, devices, auto_gain, emitter);
        Ok(())
    }

    fn opened(&mut self, request: u64, devices: Devices, auto_gain: bool, emitter: &Emitter) {
        let (input, output) = (&devices.input, &devices.output);
        emitter.reply(
            request,
            json!({
                "type": "audio",
                "input": { "name": input.name, "rate": input.rate, "channels": input.channels },
                "output": { "name": output.name, "rate": output.rate, "channels": output.channels },
            }),
        );
        self.state = State::Open { devices, auto_gain };
    }

    fn connect(&mut self, url: &str, token: &str, emitter: &Emitter) -> anyhow::Result<()> {
        if !matches!(self.state, State::Open { .. }) {
            anyhow::bail!("session not started");
        }
        // A relay that refuses leaves the devices open for another try.
        let (relay, ends) = Relay::connect(url, token, emitter.clone())?;
        let State::Open { devices, auto_gain } = std::mem::take(&mut self.state) else {
            unreachable!("checked above");
        };
        let pump = Pump::start(devices, ends, emitter.clone(), self.muted, auto_gain)?;
        self.state = State::Connected(Running {
            pump,
            _relay: relay,
        });
        Ok(())
    }

    fn deafen(&mut self) {
        self.state = match std::mem::take(&mut self.state) {
            State::Connected(running) | State::Deafened(running) => {
                running.pump.deafen();
                State::Deafened(running)
            }
            other => other,
        };
    }

    /// Says so once none of the keys that began a hold is down.
    pub fn released(&mut self, emitter: &Emitter) {
        let Some(held) = &self.held else { return };
        let down = (self.system.keys)();
        if held.iter().any(|key| down.contains(key)) {
            return;
        }
        self.held = None;
        emitter.emit(json!({ "type": "released" }));
    }

    /// Looks whether the user has answered the system's microphone prompt.
    pub fn answered(&mut self, emitter: &Emitter) {
        if !matches!(self.state, State::Asking { .. }) {
            return;
        }
        let access = (self.system.access)(true);
        let step = access::step(Access::Undetermined, access);
        if step == Step::Wait {
            return;
        }
        let State::Asking {
            devices,
            wanted,
            request,
        } = std::mem::take(&mut self.state)
        else {
            unreachable!("checked above");
        };
        // A device opened before the answer keeps delivering silence.
        drop(devices);
        if step == Step::Refuse {
            emitter.refused(request, access);
            return;
        }
        match open(&wanted, emitter) {
            Ok(devices) => self.opened(request, devices, wanted.auto_gain, emitter),
            Err(error) => emitter.fail(Some(request), format!("{error:#}")),
        }
    }
}

fn open(wanted: &Wanted, emitter: &Emitter) -> anyhow::Result<Devices> {
    Devices::open(wanted.input.clone(), wanted.output.clone(), emitter.clone())
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::net::TcpListener;

    use super::*;
    use crate::audio::devices::fake::Fake;

    thread_local! {
        static ACCESS: Cell<Access> = const { Cell::new(Access::Unknown) };
        static DOWN: Cell<&'static [u16]> = const { Cell::new(&[]) };
    }

    /// A call whose system is the test: no microphone, no prompt, no keyboard.
    fn call(access: Access) -> Call {
        ACCESS.set(access);
        Call {
            system: System {
                access: |_| ACCESS.get(),
                keys: || DOWN.get().to_vec(),
                microphones: Arc::new(Fake::new("built-in")),
            },
            ..Call::default()
        }
    }

    /// Five seconds of silence to use as the microphone, longer than any test waits.
    fn microphone(name: &str) -> String {
        let path =
            std::env::temp_dir().join(format!("opencode-sayso-{name}-{}.wav", std::process::id()));
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 48_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for _ in 0..48_000 * 5 {
            writer.write_sample(0i16).unwrap();
        }
        writer.finalize().unwrap();
        path.to_string_lossy().into_owned()
    }

    fn start(file: &str) -> Command {
        Command::Start {
            input: Endpoint::File { file: file.into() },
            output: Endpoint::Named("none".into()),
            auto_gain: false,
        }
    }

    /// A stand-in for the plugin's audio relay: takes one helper and hands its socket over.
    fn relay() -> (
        String,
        std::thread::JoinHandle<tungstenite::WebSocket<std::net::TcpStream>>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("ws://127.0.0.1:{}/", listener.local_addr().unwrap().port());
        let accepted = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            tungstenite::accept(stream).unwrap()
        });
        (url, accepted)
    }

    fn connect(url: &str) -> Command {
        Command::Connect {
            url: url.into(),
            token: "one-time-token".into(),
        }
    }

    #[test]
    fn a_call_refused_at_the_prompt_cannot_be_connected() {
        let file = microphone("asking");
        let emitter = Emitter;
        let mut call = call(Access::Undetermined);
        call.handle(1, start(&file), &emitter).unwrap();
        assert!(matches!(call.state, State::Asking { .. }));
        assert!(
            call.handle(2, connect("ws://127.0.0.1:9/"), &emitter)
                .is_err()
        );
        ACCESS.set(Access::Denied);
        call.answered(&emitter);
        assert!(matches!(call.state, State::Idle));
        assert!(
            call.handle(3, connect("ws://127.0.0.1:9/"), &emitter)
                .is_err()
        );
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn a_call_allowed_at_the_prompt_opens_its_devices_again() {
        let file = microphone("allowed");
        let emitter = Emitter;
        let mut call = call(Access::Undetermined);
        call.handle(1, start(&file), &emitter).unwrap();
        call.answered(&emitter);
        assert!(matches!(call.state, State::Asking { .. }));
        ACCESS.set(Access::Allowed);
        call.answered(&emitter);
        assert!(matches!(call.state, State::Open { .. }));
        assert!(call.handle(2, start(&file), &emitter).is_err());
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn a_deafened_call_sends_no_more_of_the_microphone() {
        let file = microphone("deafened");
        let emitter = Emitter;
        let mut call = call(Access::Unknown);
        call.handle(1, start(&file), &emitter).unwrap();
        let (url, accepted) = relay();
        call.handle(2, connect(&url), &emitter).unwrap();
        let mut relay = accepted.join().unwrap();
        assert!(relay.read().unwrap().is_binary());
        call.handle(3, Command::Deafen, &emitter).unwrap();
        assert!(matches!(call.state, State::Deafened(_)));
        relay
            .get_ref()
            .set_read_timeout(Some(Duration::from_millis(200)))
            .unwrap();
        // What was under way arrives; then there is nothing, though the file has not run out.
        let began = std::time::Instant::now();
        while relay.read().is_ok() {
            assert!(
                began.elapsed() < Duration::from_secs(2),
                "the microphone is still being sent"
            );
        }
        drop(call);
        let _ = std::fs::remove_file(file);
    }

    type Plugin = tungstenite::WebSocket<std::net::TcpStream>;

    /// A connected call on the fake microphones, and the relay's end of it.
    fn on_a_device(fake: &Fake) -> (Call, Plugin) {
        let emitter = Emitter;
        let mut call = call(Access::Allowed);
        call.system.microphones = Arc::new(fake.clone());
        let start = Command::Start {
            input: Endpoint::Device,
            output: Endpoint::Named("none".into()),
            auto_gain: false,
        };
        call.handle(1, start, &emitter).unwrap();
        let (url, accepted) = relay();
        call.handle(2, connect(&url), &emitter).unwrap();
        (call, accepted.join().unwrap())
    }

    /// Reads until the plugin is told of a new microphone, then returns the loudest sample of
    /// what follows, leaving out the first of it.
    fn loudest_after_the_change(relay: &mut Plugin) -> u16 {
        let began = std::time::Instant::now();
        loop {
            let message = relay.read().unwrap();
            if message.is_text() {
                assert_eq!(message.to_text().unwrap(), r#"{"type":"microphone"}"#);
                break;
            }
            assert!(began.elapsed() < Duration::from_secs(5), "no change");
        }
        let mut loudest = 0;
        for frame in 0..40 {
            let data = relay.read().unwrap().into_data();
            if frame < 10 {
                continue;
            }
            for pair in data.as_chunks::<2>().0 {
                loudest = i16::from_le_bytes(*pair).unsigned_abs().max(loudest);
            }
        }
        loudest
    }

    #[test]
    fn a_call_goes_over_to_a_new_default_microphone() {
        let fake = Fake::new("built-in");
        let (call, mut relay) = on_a_device(&fake);
        assert!(relay.read().unwrap().is_binary());
        fake.switch("headset");
        // Silence until now; a tone from the new one, at its own rate.
        assert!(loudest_after_the_change(&mut relay) > 1_000);
        assert_eq!(fake.open_now(), ["headset"]);
        drop(call);
        assert!(fake.open_now().is_empty());
    }

    #[test]
    fn a_muted_call_stays_muted_over_the_change() {
        let fake = Fake::new("built-in");
        let (mut call, mut relay) = on_a_device(&fake);
        call.handle(3, Command::Mute { muted: true }, &Emitter)
            .unwrap();
        fake.switch("headset");
        assert_eq!(loudest_after_the_change(&mut relay), 0);
    }

    #[test]
    fn a_held_key_is_still_watched_over_the_change() {
        let fake = Fake::new("built-in");
        let (mut call, mut relay) = on_a_device(&fake);
        DOWN.set(&[9]);
        call.handle(3, Command::Hold, &Emitter).unwrap();
        fake.switch("headset");
        assert!(loudest_after_the_change(&mut relay) > 1_000);
        call.released(&Emitter);
        assert!(call.held.is_some());
        DOWN.set(&[]);
        call.released(&Emitter);
        assert!(call.held.is_none());
    }

    #[test]
    fn a_call_finishing_a_reading_opens_no_microphone_again() {
        let fake = Fake::new("built-in");
        let (mut call, _relay) = on_a_device(&fake);
        call.handle(3, Command::Deafen, &Emitter).unwrap();
        fake.switch("headset");
        std::thread::sleep(Duration::from_secs(3));
        assert_eq!(fake.opened(), ["built-in"]);
        assert!(fake.open_now().is_empty());
    }

    #[test]
    fn a_hold_lasts_until_the_keys_that_began_it_are_up() {
        let emitter = Emitter;
        let mut call = call(Access::Unknown);
        DOWN.set(&[9]);
        call.handle(1, Command::Hold, &emitter).unwrap();
        // A key pressed since is no part of it.
        DOWN.set(&[9, 0]);
        call.released(&emitter);
        assert!(call.held.is_some());
        DOWN.set(&[0]);
        call.released(&emitter);
        assert!(call.held.is_none());
        // Let go before the helper looked: over at once.
        DOWN.set(&[]);
        call.handle(2, Command::Hold, &emitter).unwrap();
        assert!(call.held.is_none());
    }
}
