//! opencode-sayso-host: the microphone, speaker and echo cancellation of a voice call, for the
//! plugin that starts it. It is told what to do on stdin and reports on stdout (`protocol.rs`),
//! and exchanges audio with the plugin over a loopback WebSocket (`relay.rs`). The Grok key never
//! reaches this process.

mod access;
mod audio;
mod call;
mod keys;
mod protocol;
mod relay;

use std::sync::mpsc::RecvTimeoutError;

use call::Call;
use protocol::Command;
use protocol::Emitter;
use protocol::Request;
use protocol::Unreadable;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() {
    let asked = std::env::args().nth(1);
    let said = match asked.as_deref() {
        None => return serve(),
        Some("--version") => VERSION.into(),
        Some("--devices") => audio::devices::describe_defaults().to_string(),
        Some("--access") => access::describe().to_string(),
        Some(other) => {
            eprintln!("unknown argument: {other}");
            std::process::exit(2);
        }
    };
    println!("{said}");
}

/// Serves one call, until `close` or the end of stdin.
fn serve() {
    let emitter = Emitter;
    let requests = protocol::requests();
    emitter.ready(VERSION);
    let mut call = Call::default();
    // Left with the id of the `close` that asked for it, or with none where stdin just ended.
    let closing = loop {
        call.released(&emitter);
        call.answered(&emitter);
        match requests.recv_timeout(call.poll()) {
            Ok(Ok(Request {
                id,
                command: Command::Close,
            })) => break Some(id),
            Ok(Ok(Request { id, command })) => {
                if let Err(error) = call.handle(id, command, &emitter) {
                    emitter.fail(Some(id), format!("{error:#}"));
                }
            }
            Ok(Err(Unreadable { id, reason })) => {
                emitter.fail(id, format!("invalid command: {reason}"));
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break None,
        }
    };
    drop(call);
    emitter.closed(closing);
}
