//! Runs the built helper against a stand-in for the plugin's audio relay, with WAV files as
//! the microphone and speaker. No devices, network or credentials.

use std::io::BufRead;
use std::io::BufReader;
use std::io::Write;
use std::net::TcpListener;
use std::net::TcpStream;
use std::path::Path;
use std::path::PathBuf;
use std::process::Child;
use std::process::ChildStdin;
use std::process::Command;
use std::process::Stdio;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;

use serde_json::Value;
use serde_json::json;
use tungstenite::Message;
use tungstenite::WebSocket;
use tungstenite::handshake::server::ErrorResponse;
use tungstenite::handshake::server::Request;
use tungstenite::handshake::server::Response;
use tungstenite::http::StatusCode;

const TOKEN: &str = "one-time-token";
const WIRE_RATE: usize = 24_000;
const DEVICE_RATE: usize = 48_000;

struct Helper {
    child: Child,
    stdin: Option<ChildStdin>,
    events: mpsc::Receiver<(Instant, Value)>,
    /// The id of the latest command.
    sent: u64,
}

impl Helper {
    fn spawn() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_opencode-sayso-host"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (tx, events) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(event) = serde_json::from_str::<Value>(&line) {
                    let _ = tx.send((Instant::now(), event));
                }
            }
        });
        let stdin = child.stdin.take();
        Self {
            child,
            stdin,
            events,
            sent: 0,
        }
    }

    /// Sends a command under an id of its own, and returns it.
    fn send(&mut self, mut command: Value) -> u64 {
        self.sent += 1;
        command["id"] = self.sent.into();
        let stdin = self.stdin.as_mut().unwrap();
        writeln!(stdin, "{command}").unwrap();
        stdin.flush().unwrap();
        self.sent
    }

    /// The next event of this type, skipping level reports and the like.
    fn expect(&self, kind: &str) -> (Instant, Value) {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let (at, event) = self
                .events
                .recv_timeout(left)
                .unwrap_or_else(|_| panic!("no {kind} event"));
            if event["type"] == kind {
                return (at, event);
            }
            assert_ne!(event["type"], "error", "unexpected error: {event}");
        }
    }

    fn exits_within(&mut self, limit: Duration) -> bool {
        let deadline = Instant::now() + limit;
        while Instant::now() < deadline {
            if self.child.try_wait().unwrap().is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn scratch(name: &str) -> PathBuf {
    let directory =
        std::env::temp_dir().join(format!("opencode-sayso-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory
}

fn tone(samples: usize, rate: usize) -> Vec<i16> {
    (0..samples)
        .map(|index| {
            let phase = index as f32 / rate as f32 * 440.0 * std::f32::consts::TAU;
            (phase.sin() * 12_000.0) as i16
        })
        .collect()
}

/// A microphone recording: silence, one second of tone starting at `onset`, silence.
fn write_microphone(path: &Path, onset: Duration, length: Duration) {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: DEVICE_RATE as u32,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(path, spec).unwrap();
    let start = onset.as_millis() as usize * DEVICE_RATE / 1000;
    let speech = tone(DEVICE_RATE, DEVICE_RATE);
    for index in 0..length.as_millis() as usize * DEVICE_RATE / 1000 {
        let sample = index
            .checked_sub(start)
            .and_then(|offset| speech.get(offset))
            .copied()
            .unwrap_or(0);
        writer.write_sample(sample).unwrap();
    }
    writer.finalize().unwrap();
}

fn bytes(samples: &[i16]) -> Vec<u8> {
    samples
        .iter()
        .flat_map(|sample| sample.to_le_bytes())
        .collect()
}

fn loud(frame: &[u8]) -> bool {
    let (pairs, _) = frame.as_chunks::<2>();
    let energy: f64 = pairs
        .iter()
        .map(|pair| f64::from(i16::from_le_bytes(*pair)).powi(2))
        .sum();
    (energy / pairs.len().max(1) as f64).sqrt() > 300.0
}

/// Accepts the helper's connection the way the plugin's relay does.
fn accept(listener: &TcpListener) -> Result<WebSocket<TcpStream>, String> {
    let (stream, _) = listener.accept().unwrap();
    let check = |request: &Request, response: Response| {
        let authorized = request
            .headers()
            .get("authorization")
            .is_some_and(|value| value.as_bytes() == format!("Bearer {TOKEN}").as_bytes());
        if authorized {
            return Ok(response);
        }
        let mut refusal = ErrorResponse::new(None);
        *refusal.status_mut() = StatusCode::UNAUTHORIZED;
        Err(refusal)
    };
    tungstenite::accept_hdr(stream, check).map_err(|error| error.to_string())
}

/// Sends speech the way Grok delivers it: all at once, in pieces that ignore sample boundaries.
fn deliver(socket: &mut WebSocket<TcpStream>, speech: &[i16]) {
    let data = bytes(speech);
    let mut rest = data.as_slice();
    for size in [4801usize, 7, 9599, 1, 20_003].iter().cycle() {
        if rest.is_empty() {
            break;
        }
        let (piece, tail) = rest.split_at((*size).min(rest.len()));
        socket
            .write(Message::Binary(piece.to_vec().into()))
            .unwrap();
        rest = tail;
    }
    socket.flush().unwrap();
}

/// Reads microphone frames until `until`, returning when each arrived.
fn listen(socket: &mut WebSocket<TcpStream>, until: Instant) -> Vec<(Instant, Vec<u8>)> {
    let mut frames = Vec::new();
    while Instant::now() < until {
        match socket.read() {
            Ok(Message::Binary(frame)) => frames.push((Instant::now(), frame.to_vec())),
            Ok(_) => {}
            Err(tungstenite::Error::Io(_)) => {}
            Err(error) => panic!("relay read failed: {error}"),
        }
    }
    frames
}

/// Loudness of the speaker recording in 10 ms windows.
fn loudness(path: &Path) -> Vec<bool> {
    let mut reader = hound::WavReader::open(path).unwrap();
    assert_eq!(reader.spec().sample_rate as usize, DEVICE_RATE);
    let samples: Vec<i16> = reader.samples::<i16>().map(Result::unwrap).collect();
    samples
        .chunks(DEVICE_RATE / 100)
        .map(|window| {
            let energy: f64 = window.iter().map(|sample| f64::from(*sample).powi(2)).sum();
            (energy / window.len() as f64).sqrt() > 300.0
        })
        .collect()
}

/// Start and length, in milliseconds, of each stretch of sound.
fn stretches(windows: &[bool]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut start = None;
    for (index, on) in windows.iter().chain([&false]).enumerate() {
        match (start, on) {
            (None, true) => start = Some(index),
            (Some(from), false) => {
                found.push((from * 10, (index - from) * 10));
                start = None;
            }
            _ => {}
        }
    }
    found
}

#[test]
fn audio_flows_both_ways_and_an_interruption_cuts_playback() {
    let directory = scratch("flow");
    let microphone = directory.join("microphone.wav");
    let speaker = directory.join("speaker.wav");
    let onset = Duration::from_millis(1500);
    write_microphone(&microphone, onset, Duration::from_secs(12));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let mut helper = Helper::spawn();
    let (_, ready) = helper.expect("ready");
    assert_eq!(ready["protocol"], 3);
    helper.send(
        json!({ "type": "start", "input": { "file": microphone }, "output": { "file": speaker } }),
    );
    // Both files start running when the devices open.
    let (opened, _) = helper.expect("audio");
    helper.send(json!({ "type": "connect", "url": url, "token": TOKEN }));
    let mut relay = accept(&listener).unwrap();
    relay
        .get_ref()
        .set_read_timeout(Some(Duration::from_millis(5)))
        .unwrap();
    helper.expect("connected");

    // Microphone to relay: whole 20 ms frames at the pace of real time.
    let frames = listen(&mut relay, opened + Duration::from_millis(3000));
    assert!(
        frames
            .iter()
            .all(|(_, frame)| frame.len() == WIRE_RATE / 50 * 2)
    );
    let (heard, _) = frames
        .iter()
        .find(|(_, frame)| loud(frame))
        .expect("the tone reaches the relay");
    let uplink = heard.duration_since(opened + onset);
    let (first, last) = (frames[0].0, frames[frames.len() - 1].0);
    let pace = last.duration_since(first).as_secs_f64() / (frames.len() - 1) as f64;
    // A shared computer is up to a tenth off over so short a time.
    assert!((0.018..0.022).contains(&pace), "a frame every {pace} s");

    // Relay to speaker: one second of speech, delivered at once.
    let replied = Instant::now();
    deliver(&mut relay, &tone(WIRE_RATE, WIRE_RATE));
    listen(&mut relay, replied + Duration::from_millis(2000));

    // A long reply, interrupted 400 ms in; then the next one.
    let long = Instant::now();
    deliver(&mut relay, &tone(WIRE_RATE * 6, WIRE_RATE));
    listen(&mut relay, long + Duration::from_millis(400));
    let interrupted = Instant::now();
    relay
        .send(Message::Text(r#"{"type":"clear"}"#.into()))
        .unwrap();
    listen(&mut relay, interrupted + Duration::from_millis(1000));
    let next = Instant::now();
    deliver(&mut relay, &tone(WIRE_RATE / 2, WIRE_RATE));
    listen(&mut relay, next + Duration::from_millis(1200));

    // The relay goes away, as when the call ends on the server.
    drop(relay);
    drop(listener);
    helper.expect("disconnected");
    helper.send(json!({ "type": "close" }));
    helper.expect("closed");
    assert!(helper.exits_within(Duration::from_secs(3)));

    let sounds = stretches(&loudness(&speaker));
    assert_eq!(sounds.len(), 3, "three stretches of speech: {sounds:?}");
    let since_opened = |at: Instant| at.duration_since(opened).as_millis() as usize;
    let downlink = sounds[0].0.saturating_sub(since_opened(replied));
    assert!(sounds[0].0 + 15 >= since_opened(replied));
    assert!(
        (980..=1030).contains(&sounds[0].1),
        "one second, unbroken: {sounds:?}"
    );
    let cut = (sounds[1].0 + sounds[1].1).saturating_sub(since_opened(interrupted));
    assert!(sounds[1].1 < 600, "the long reply is cut short: {sounds:?}");
    assert!(
        (480..=530).contains(&sounds[2].1),
        "the next reply is whole: {sounds:?}"
    );
    eprintln!(
        "helper latency: microphone to relay {} ms, relay to speaker {downlink} ms, interruption to silence {cut} ms",
        uplink.as_millis()
    );
    // Unoptimised builds run the echo canceller several times slower.
    let budget = if cfg!(debug_assertions) { 400 } else { 80 };
    assert!(uplink.as_millis() < budget, "uplink took {uplink:?}");
    assert!(downlink < budget as usize, "downlink took {downlink} ms");
    assert!(
        cut < 80,
        "playback went on for {cut} ms after the interruption"
    );
}

/// The level of each 20 ms frame of the user's speech as it reaches the relay, with or
/// without a reply playing at the same time.
fn speech_levels(name: &str, reply: bool) -> Vec<f64> {
    let directory = scratch(name);
    let microphone = directory.join("microphone.wav");
    let speaker = directory.join("speaker.wav");
    write_microphone(
        &microphone,
        Duration::from_millis(2500),
        Duration::from_secs(6),
    );

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let mut helper = Helper::spawn();
    helper.expect("ready");
    helper.send(
        json!({ "type": "start", "input": { "file": microphone }, "output": { "file": speaker } }),
    );
    let (opened, _) = helper.expect("audio");
    helper.send(json!({ "type": "connect", "url": url, "token": TOKEN }));
    let mut relay = accept(&listener).unwrap();
    relay
        .get_ref()
        .set_read_timeout(Some(Duration::from_millis(5)))
        .unwrap();
    helper.expect("connected");

    // A four-second reply starts a second before the user speaks and outlasts them.
    listen(&mut relay, opened + Duration::from_millis(1500));
    if reply {
        deliver(&mut relay, &tone(WIRE_RATE * 4, WIRE_RATE));
    }
    let frames = listen(&mut relay, opened + Duration::from_millis(4500));
    drop(relay);
    drop(listener);
    helper.send(json!({ "type": "close" }));
    helper.expect("closed");
    assert_eq!(stretches(&loudness(&speaker)).len(), usize::from(reply));

    frames
        .iter()
        .filter(|(_, frame)| loud(frame))
        .map(|(_, frame)| {
            let (pairs, _) = frame.as_chunks::<2>();
            let energy: f64 = pairs
                .iter()
                .map(|pair| f64::from(i16::from_le_bytes(*pair)).powi(2))
                .sum();
            (energy / pairs.len() as f64).sqrt()
        })
        .collect()
}

/// With files on both sides nothing can echo, so the echo canceller must stay out of the
/// way: it would take the user's speech during a reply for echo and thin it out.
#[test]
fn speech_over_a_reply_reaches_the_relay_whole() {
    let alone = speech_levels("alone", false);
    let over = speech_levels("over", true);
    assert!(
        (48..=52).contains(&alone.len()),
        "one second of speech in 20 ms frames, got {}",
        alone.len()
    );
    // Where a frame begins depends on timing, so the edges may differ by one and are not compared.
    assert!(
        over.len().abs_diff(alone.len()) <= 1,
        "{} frames over a reply, {} alone",
        over.len(),
        alone.len()
    );
    let whole = 1..over.len().min(alone.len()) - 1;
    for (index, (over, alone)) in over[whole.clone()].iter().zip(&alone[whole]).enumerate() {
        assert!(
            (over / alone - 1.0).abs() < 0.1,
            "frame {index}: {over:.0} over a reply, {alone:.0} alone"
        );
    }
}

#[test]
fn levels_tell_a_microphone_that_delivers_nothing_from_one_that_hears() {
    let directory = scratch("silent");
    let microphone = directory.join("microphone.wav");
    let onset = Duration::from_millis(1500);
    write_microphone(&microphone, onset, Duration::from_secs(5));

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let mut helper = Helper::spawn();
    helper.expect("ready");
    helper.send(json!({ "type": "start", "input": { "file": microphone }, "output": "none" }));
    let (opened, _) = helper.expect("audio");
    helper.send(json!({ "type": "connect", "url": url, "token": TOKEN }));
    let mut relay = accept(&listener).unwrap();
    relay
        .get_ref()
        .set_read_timeout(Some(Duration::from_millis(5)))
        .unwrap();
    helper.expect("connected");
    listen(&mut relay, opened + Duration::from_millis(3500));

    let levels: Vec<(Duration, Value)> = helper
        .events
        .try_iter()
        .filter(|(_, event)| event["type"] == "levels")
        .map(|(at, event)| (at.duration_since(opened), event))
        .collect();
    let within = |from: u64, to: u64| {
        let range = Duration::from_millis(from)..Duration::from_millis(to);
        levels
            .iter()
            .filter(move |(at, _)| range.contains(at))
            .map(|(_, event)| event)
    };
    // Before the tone and after it: digital silence, reported as such.
    assert!(within(300, 1300).count() > 10);
    assert!(
        within(300, 1300).all(|event| event["silent"] == true && event["input"] == 0.0),
        "{levels:?}"
    );
    assert!(within(2900, 3400).all(|event| event["silent"] == true));
    // During it: sound, at its raw level.
    assert!(within(1800, 2300).count() > 5);
    assert!(
        within(1800, 2300)
            .all(|event| event["silent"] == false && event["input"].as_f64().unwrap() > 0.7),
        "{levels:?}"
    );
}

#[test]
fn a_line_that_is_no_command_is_answered_under_its_id() {
    let mut helper = Helper::spawn();
    helper.expect("ready");
    let id = helper.send(json!({ "type": "sing" }));
    let (_, error) = helper.events.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(
        (&error["type"], &error["id"]),
        (&json!("error"), &json!(id))
    );
    let closing = helper.send(json!({ "type": "close" }));
    assert_eq!(helper.expect("closed").1["id"], closing);
}

#[test]
fn a_wrong_token_or_a_remote_relay_is_refused() {
    let directory = scratch("refused");
    let microphone = directory.join("microphone.wav");
    write_microphone(&microphone, Duration::ZERO, Duration::from_secs(2));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let mut helper = Helper::spawn();
    helper.expect("ready");
    helper.send(json!({ "type": "start", "input": { "file": microphone }, "output": "none" }));
    helper.expect("audio");

    let remote =
        helper.send(json!({ "type": "connect", "url": "ws://192.0.2.1:9/", "token": TOKEN }));
    let (_, error) = helper.events.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(error["type"], "error");
    assert_eq!(error["id"], remote);
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("has to be on 127.0.0.1")
    );

    helper.send(json!({ "type": "connect", "url": url, "token": "not-the-token" }));
    assert!(accept(&listener).is_err());
    let (_, error) = helper.events.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(error["type"], "error");
    let message = error["message"].as_str().unwrap();
    assert!(message.contains("refused"), "{message}");
    assert!(!message.contains("not-the-token"));

    // The devices are still open, so the right token connects.
    helper.send(json!({ "type": "connect", "url": url, "token": TOKEN }));
    let _relay = accept(&listener).unwrap();
    helper.expect("connected");
}

#[test]
fn the_helper_exits_when_its_window_is_killed() {
    let directory = scratch("orphan");
    let microphone = directory.join("microphone.wav");
    write_microphone(&microphone, Duration::ZERO, Duration::from_secs(2));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let mut helper = Helper::spawn();
    helper.expect("ready");
    helper.send(json!({ "type": "start", "input": { "file": microphone }, "output": "none" }));
    helper.expect("audio");
    helper.send(json!({ "type": "connect", "url": url, "token": TOKEN }));
    let mut relay = accept(&listener).unwrap();
    helper.expect("connected");

    // A killed window sends no close command; its end of the pipe just closes.
    helper.stdin.take();
    assert!(helper.exits_within(Duration::from_secs(3)));
    // The relay sees the connection end, which is what ends the call on the server.
    relay
        .get_ref()
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    loop {
        match relay.read() {
            Ok(Message::Close(_)) | Err(_) => break,
            Ok(_) => {}
        }
    }
}

#[test]
fn reading_aloud_plays_with_no_microphone_at_all() {
    let directory = scratch("reading");
    let speaker = directory.join("speaker.wav");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/", listener.local_addr().unwrap());
    let mut helper = Helper::spawn();
    helper.expect("ready");
    helper.send(json!({ "type": "start", "input": "none", "output": { "file": speaker } }));
    helper.expect("audio");
    helper.send(json!({ "type": "connect", "url": url, "token": TOKEN }));
    let mut relay = accept(&listener).unwrap();
    relay
        .get_ref()
        .set_read_timeout(Some(Duration::from_millis(5)))
        .unwrap();
    helper.expect("connected");
    deliver(&mut relay, &tone(24_000, 24_000));
    listen(&mut relay, Instant::now() + Duration::from_millis(1200));
    helper.send(json!({ "type": "close" }));
    assert!(helper.exits_within(Duration::from_secs(3)));

    let heard = stretches(&loudness(&speaker));
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert!((900..1100).contains(&heard[0].1), "{heard:?}");
}
