//! opencode-sayso-host: owns the microphone, speaker and echo cancellation for voice calls.
//! Controlled by the opencode-sayso plugin over stdio using newline-delimited JSON (see
//! `protocol.rs`), and exchanges audio with it over a loopback WebSocket (see `link.rs`). The
//! Grok key never reaches this process.

mod access;
mod audio;
mod duck;
mod keys;
mod link;
mod protocol;

use std::io::BufRead;
use std::sync::mpsc as std_mpsc;
use std::time::Duration;

use access::Access;
use access::Step;
use audio::engine::Engine;
use audio::io::AudioIo;
use audio::io::InputKind;
use audio::io::OutputKind;
use link::Link;
use protocol::Command;
use protocol::Emitter;
use protocol::InputSpec;
use protocol::OutputSpec;

const VERSION: &str = env!("CARGO_PKG_VERSION");

enum Control {
    Command(Command),
    Invalid(String),
    Eof,
}

fn main() {
    let mut args = std::env::args().skip(1);
    match args.next().as_deref() {
        Some("--version") => {
            println!("{VERSION}");
            return;
        }
        Some("--devices") => {
            println!("{}", audio::io::describe_defaults());
            return;
        }
        Some("--access") => {
            println!("{}", access::describe());
            return;
        }
        Some(other) => {
            eprintln!("unknown argument: {other}");
            std::process::exit(2);
        }
        None => {}
    }

    let emitter = Emitter::new();
    let (control_tx, control_rx) = std_mpsc::channel::<Control>();
    std::thread::Builder::new()
        .name("control".into())
        .spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                let message = match serde_json::from_str::<Command>(&line) {
                    Ok(command) => Control::Command(command),
                    Err(error) => Control::Invalid(error.to_string()),
                };
                if control_tx.send(message).is_err() {
                    return;
                }
            }
            let _ = control_tx.send(Control::Eof);
            // Exit even if the main thread is stuck, e.g. after the parent died.
            std::thread::sleep(Duration::from_secs(3));
            std::process::exit(0);
        })
        .expect("failed to spawn control thread");

    emitter.emit(serde_json::json!({
        "type": "ready",
        "version": VERSION,
        "protocol": protocol::PROTOCOL_VERSION,
    }));

    let mut session = Session::default();
    loop {
        let poll = if session.keys.is_some() {
            KEY_POLL
        } else {
            ACCESS_POLL
        };
        session.released(&emitter);
        let message = match control_rx.recv_timeout(poll) {
            Ok(message) => message,
            Err(std_mpsc::RecvTimeoutError::Timeout) => {
                session.watch(&emitter);
                continue;
            }
            Err(std_mpsc::RecvTimeoutError::Disconnected) => break,
        };
        match message {
            Control::Command(Command::Close {}) | Control::Eof => break,
            Control::Command(command) => {
                if let Err(error) = session.handle(command, &emitter) {
                    emitter.error(format!("{error:#}"), false);
                }
            }
            Control::Invalid(error) => emitter.error(format!("invalid command: {error}"), false),
        }
    }
    session.shutdown();
    emitter.emit(serde_json::json!({ "type": "closed" }));
}

/// How often the system is asked whether the user has answered its microphone prompt.
const ACCESS_POLL: Duration = Duration::from_millis(250);

/// How often a held key is looked at, and only then.
const KEY_POLL: Duration = Duration::from_millis(15);

/// What a session asks of the system, so that a test can answer in its place.
struct System {
    /// Whether the microphone may be used: asked without opening it and without a prompt.
    /// `device` is false for a file, which needs nobody's leave.
    access: fn(device: bool) -> Access,
    /// Lowers other apps' audio until what it returns is dropped.
    duck: fn() -> Option<Box<dyn std::any::Any>>,
    /// The keys that are down, modifiers left out.
    keys: fn() -> Vec<u16>,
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
            duck: || {
                duck::Ducking::start().map(|ducking| Box::new(ducking) as Box<dyn std::any::Any>)
            },
            keys: keys::down,
        }
    }
}

#[derive(Default)]
struct Session {
    system: System,
    /// Devices opened by `start`, handed to the engine when the relay connects.
    io: Option<AudioIo>,
    /// The system is asking the user for the microphone; the devices to open once they allow it.
    asking: Option<(InputKind, OutputKind)>,
    engine: Option<Engine>,
    link: Option<Link>,
    muted: bool,
    /// The keys that were down when a hold began, until they are let go.
    keys: Option<Vec<u16>>,
    /// The call asked for other apps' audio to be lowered while it runs.
    duck_others: bool,
    /// The call asked for automatic gain.
    auto_gain: bool,
    /// Other apps' audio lowered while the call's audio runs, restored when dropped. Not
    /// while the system still asks for the microphone, and never for a call that is refused.
    ducking: Option<Box<dyn std::any::Any>>,
}

impl Session {
    fn handle(&mut self, command: Command, emitter: &Emitter) -> anyhow::Result<()> {
        match command {
            Command::Start {
                input,
                output,
                duck_others,
                auto_gain,
            } => {
                if self.io.is_some() || self.engine.is_some() || self.asking.is_some() {
                    anyhow::bail!("session already started");
                }
                let microphone = !matches!(&input, InputSpec::File { .. })
                    && !matches!(&input, InputSpec::Named(name) if name == "none");
                let access = (self.system.access)(microphone);
                if access.refused() {
                    emitter.refused(access);
                    return Ok(());
                }
                self.auto_gain = auto_gain;
                let input = match input {
                    InputSpec::File { file } => InputKind::File(file),
                    InputSpec::Named(name) if name == "none" => InputKind::None,
                    InputSpec::Named(_) | InputSpec::Device => InputKind::Device,
                };
                // Lowering other audio opens an input device on macOS, which a call that only
                // plays must not.
                self.duck_others = duck_others && !matches!(input, InputKind::None);
                let output = match output {
                    OutputSpec::File { file } => OutputKind::File(file),
                    OutputSpec::Named(name) if name == "none" => OutputKind::None,
                    OutputSpec::Named(_) | OutputSpec::Device => OutputKind::Device,
                };
                // Open devices first so permission prompts and missing hardware fail fast.
                let io = AudioIo::open(input.clone(), output.clone(), emitter.clone())?;
                if access == Access::Undetermined {
                    // Opening the microphone made the system ask. `audio` follows the answer.
                    self.io = Some(io);
                    self.asking = Some((input, output));
                    emitter.emit(serde_json::json!({
                        "type": "access",
                        "microphone": "asking",
                        "app": access::app(),
                    }));
                    return Ok(());
                }
                self.opened(io, emitter);
            }
            Command::Connect { url, token } => {
                if self.io.is_none() || self.asking.is_some() {
                    anyhow::bail!("session not started");
                }
                let (incoming_tx, incoming_rx) = std_mpsc::sync_channel(link::INCOMING_CAPACITY);
                let (outgoing_tx, outgoing_rx) = std_mpsc::sync_channel(link::OUTGOING_CAPACITY);
                let link = Link::connect(&url, &token, incoming_tx, outgoing_rx, emitter.clone())?;
                let io = self.io.take().expect("checked above");
                self.engine = Some(Engine::start(
                    io,
                    incoming_rx,
                    outgoing_tx,
                    emitter.clone(),
                    self.muted,
                    self.auto_gain,
                )?);
                self.link = Some(link);
                if self.duck_others && self.ducking.is_none() {
                    self.ducking = (self.system.duck)();
                }
                emitter.emit(serde_json::json!({ "type": "connected" }));
            }
            Command::Mute { muted } => {
                self.muted = muted;
                if let Some(engine) = &self.engine {
                    engine.set_muted(muted);
                }
                emitter.emit(serde_json::json!({ "type": "muted", "muted": muted }));
            }
            Command::Deafen {} => {
                if let Some(engine) = &self.engine {
                    engine.deafen();
                }
                self.keys = None;
                // Nothing is left to hear over what else is playing.
                self.ducking.take();
                emitter.emit(serde_json::json!({ "type": "deafened" }));
            }
            Command::Hold {} => {
                self.keys = Some((self.system.keys)());
                self.released(emitter);
            }
            Command::Devices {} => emitter.emit(audio::io::describe_defaults()),
            Command::Access {} => emitter.emit(access::describe()),
            Command::Close {} => {}
        }
        Ok(())
    }

    fn opened(&mut self, io: AudioIo, emitter: &Emitter) {
        emitter.emit(serde_json::json!({
            "type": "audio",
            "input": { "name": io.input.name, "rate": io.input.rate, "channels": io.input.channels },
            "output": { "name": io.output.name, "rate": io.output.rate, "channels": io.output.channels },
        }));
        self.io = Some(io);
    }

    /// What changes without a command: the answer to a prompt, the audio link going away.
    fn watch(&mut self, emitter: &Emitter) {
        self.answered(emitter);
        // The call is over once its audio link is gone, whenever the helper is told to close.
        if self.link.as_ref().is_some_and(Link::lost) {
            self.ducking.take();
        }
    }

    /// Says so once none of the keys that began a hold is down.
    fn released(&mut self, emitter: &Emitter) {
        let Some(held) = &self.keys else { return };
        let down = (self.system.keys)();
        if held.iter().any(|key| down.contains(key)) {
            return;
        }
        self.keys = None;
        emitter.emit(serde_json::json!({ "type": "released" }));
    }

    /// Looks whether the user has answered the system's microphone prompt.
    fn answered(&mut self, emitter: &Emitter) {
        if self.asking.is_none() {
            return;
        }
        let access = (self.system.access)(true);
        match access::step(Access::Undetermined, access) {
            Step::Wait => {}
            Step::Refuse => {
                self.asking = None;
                self.io = None;
                emitter.refused(access);
            }
            Step::Reopen | Step::Carry => {
                let (input, output) = self.asking.take().expect("checked above");
                // Close the devices before opening them again.
                self.io = None;
                match AudioIo::open(input, output, emitter.clone()) {
                    Ok(io) => self.opened(io, emitter),
                    Err(error) => emitter.error(format!("{error:#}"), false),
                }
            }
        }
    }

    fn shutdown(&mut self) {
        self.asking.take();
        self.engine.take();
        self.io.take();
        self.link.take();
        self.ducking.take();
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;
    use std::net::TcpListener;

    use super::*;

    thread_local! {
        static ACCESS: Cell<Access> = const { Cell::new(Access::Unknown) };
        /// How many times other apps' audio is lowered right now.
        static DUCKED: Cell<usize> = const { Cell::new(0) };
        static DOWN: Cell<&'static [u16]> = const { Cell::new(&[]) };
    }

    struct Lowered;

    impl Drop for Lowered {
        fn drop(&mut self) {
            DUCKED.set(DUCKED.get() - 1);
        }
    }

    /// A session whose system is the test: no microphone, no prompt, nobody's audio touched.
    fn session(access: Access) -> Session {
        ACCESS.set(access);
        DUCKED.set(0);
        Session {
            system: System {
                access: |_| ACCESS.get(),
                duck: || {
                    DUCKED.set(DUCKED.get() + 1);
                    Some(Box::new(Lowered))
                },
                keys: || DOWN.get().to_vec(),
            },
            ..Session::default()
        }
    }

    /// A second of silence to use as the microphone.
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
        // Longer than any test waits for it to go quiet.
        for _ in 0..48_000 * 5 {
            writer.write_sample(0i16).unwrap();
        }
        writer.finalize().unwrap();
        path.to_string_lossy().into_owned()
    }

    fn start(file: &str) -> Command {
        Command::Start {
            input: InputSpec::File { file: file.into() },
            output: OutputSpec::Named("none".into()),
            duck_others: true,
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
    fn other_audio_stays_up_while_the_system_asks_for_the_microphone_and_after_a_refusal() {
        let file = microphone("asking");
        let emitter = Emitter::new();
        let mut session = session(Access::Undetermined);
        session.handle(start(&file), &emitter).unwrap();
        assert!(session.asking.is_some());
        assert_eq!(DUCKED.get(), 0, "lowered while the prompt waits");

        ACCESS.set(Access::Denied);
        session.watch(&emitter);
        assert!(session.asking.is_none());
        assert_eq!(DUCKED.get(), 0, "lowered after the refusal");
        // A session that was refused cannot be connected, and lowers nothing on the way.
        assert!(
            session
                .handle(connect("ws://127.0.0.1:9/"), &emitter)
                .is_err()
        );
        assert_eq!(DUCKED.get(), 0);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn other_audio_is_lowered_only_while_the_calls_audio_runs() {
        let file = microphone("running");
        let emitter = Emitter::new();
        let mut session = session(Access::Undetermined);
        session.handle(start(&file), &emitter).unwrap();
        ACCESS.set(Access::Allowed);
        session.watch(&emitter);
        assert!(session.io.is_some());
        assert_eq!(DUCKED.get(), 0, "lowered before the call is connected");

        let (url, accepted) = relay();
        session.handle(connect(&url), &emitter).unwrap();
        assert_eq!(DUCKED.get(), 1);
        // Nothing asks twice.
        session.watch(&emitter);
        assert_eq!(DUCKED.get(), 1);

        // The relay goes away, as it does when the call ends on the server.
        drop(accepted.join().unwrap());
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while DUCKED.get() != 0 && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
            session.watch(&emitter);
        }
        assert_eq!(DUCKED.get(), 0, "still lowered after the audio link closed");
        session.shutdown();
        assert_eq!(DUCKED.get(), 0);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn a_deafened_call_sends_no_more_of_the_microphone_and_lowers_nothing() {
        let file = microphone("deafened");
        let emitter = Emitter::new();
        let mut session = session(Access::Unknown);
        session.handle(start(&file), &emitter).unwrap();
        let (url, accepted) = relay();
        session.handle(connect(&url), &emitter).unwrap();
        let mut relay = accepted.join().unwrap();
        assert!(relay.read().unwrap().is_binary());
        session.handle(Command::Deafen {}, &emitter).unwrap();
        assert_eq!(DUCKED.get(), 0);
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
        session.shutdown();
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn other_audio_is_restored_when_the_call_is_hung_up_and_never_lowered_by_a_failed_connection() {
        let file = microphone("ending");
        let emitter = Emitter::new();
        let mut session = session(Access::Unknown);
        session.handle(start(&file), &emitter).unwrap();
        let (url, accepted) = relay();
        session.handle(connect(&url), &emitter).unwrap();
        assert_eq!(DUCKED.get(), 1);
        session.shutdown();
        assert_eq!(DUCKED.get(), 0);
        drop(accepted.join().unwrap());

        let mut session = self::session(Access::Unknown);
        session.handle(start(&file), &emitter).unwrap();
        let closed = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert!(
            session
                .handle(connect(&format!("ws://127.0.0.1:{closed}/")), &emitter)
                .is_err()
        );
        assert_eq!(DUCKED.get(), 0);
        let _ = std::fs::remove_file(file);
    }

    #[test]
    fn a_hold_lasts_until_the_keys_that_began_it_are_up() {
        let emitter = Emitter::new();
        let mut session = session(Access::Unknown);
        DOWN.set(&[9]);
        session.handle(Command::Hold {}, &emitter).unwrap();
        // A key pressed since is no part of it.
        DOWN.set(&[9, 0]);
        session.released(&emitter);
        assert!(session.keys.is_some());
        DOWN.set(&[0]);
        session.released(&emitter);
        assert!(session.keys.is_none());
        // Let go before the helper looked: over at once.
        DOWN.set(&[]);
        session.handle(Command::Hold {}, &emitter).unwrap();
        assert!(session.keys.is_none());
    }

    /// Lowering other audio on macOS opens the input side of a unit: the microphone.
    #[test]
    fn a_call_with_no_microphone_touches_no_input_device() {
        let emitter = Emitter::new();
        let mut session = session(Access::Unknown);
        let listening_only = Command::Start {
            input: InputSpec::Named("none".into()),
            output: OutputSpec::Named("none".into()),
            duck_others: true,
            auto_gain: false,
        };
        session.handle(listening_only, &emitter).unwrap();
        let (url, accepted) = relay();
        session.handle(connect(&url), &emitter).unwrap();
        assert_eq!(DUCKED.get(), 0);
        session.shutdown();
        drop(accepted.join().unwrap());
    }

    #[test]
    fn other_audio_is_left_alone_unless_the_call_asks() {
        let file = microphone("unasked");
        let emitter = Emitter::new();
        let mut session = session(Access::Unknown);
        let quiet = Command::Start {
            input: InputSpec::File { file: file.clone() },
            output: OutputSpec::Named("none".into()),
            duck_others: false,
            auto_gain: false,
        };
        session.handle(quiet, &emitter).unwrap();
        let (url, accepted) = relay();
        session.handle(connect(&url), &emitter).unwrap();
        assert_eq!(DUCKED.get(), 0);
        session.shutdown();
        drop(accepted.join().unwrap());
        let _ = std::fs::remove_file(file);
    }
}
