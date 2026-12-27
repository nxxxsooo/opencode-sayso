//! The loopback WebSocket to the plugin. Binary frames are PCM16 mono audio at 24 kHz in both
//! directions; text frames are small JSON control messages.

use std::io::ErrorKind;
use std::net::TcpStream;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::Duration;

use tungstenite::Message;
use tungstenite::WebSocket;
use tungstenite::client::IntoClientRequest;

use crate::protocol::Emitter;

/// Messages waiting for the engine. It drains them every few milliseconds, so a full queue
/// means the engine has stalled and the audio is lost either way.
pub const INCOMING_CAPACITY: usize = 4096;
/// Microphone frames (20 ms each) waiting for the relay.
pub const OUTGOING_CAPACITY: usize = 64;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// A relay that takes no audio for this long is gone.
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(5);

/// What the plugin sends, in the order it sent it.
pub enum Incoming {
    Audio(Vec<i16>),
    /// Drop queued speaker audio, e.g. when the user interrupts.
    Clear,
}

pub struct Link {
    stop: Arc<AtomicBool>,
    lost: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Link {
    pub fn connect(
        url: &str,
        token: &str,
        incoming: mpsc::SyncSender<Incoming>,
        outgoing: mpsc::Receiver<Vec<u8>>,
        emitter: Emitter,
    ) -> anyhow::Result<Self> {
        let mut request = url.into_client_request()?;
        let uri = request.uri().clone();
        if uri.scheme_str() != Some("ws") || uri.host() != Some("127.0.0.1") {
            anyhow::bail!("the audio relay must be on this machine");
        }
        let port = uri
            .port_u16()
            .ok_or_else(|| anyhow::anyhow!("the audio relay address has no port"))?;
        let stream = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), CONNECT_TIMEOUT)
            .map_err(|error| anyhow::anyhow!("cannot reach the audio relay: {error}"))?;
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(CONNECT_TIMEOUT))?;
        stream.set_write_timeout(Some(WRITE_TIMEOUT))?;
        request
            .headers_mut()
            .insert("Authorization", format!("Bearer {token}").parse()?);
        let (socket, _) = tungstenite::client(request, stream)
            .map_err(|error| anyhow::anyhow!("the audio relay refused the connection: {error}"))?;
        socket.get_ref().set_read_timeout(Some(POLL))?;

        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let lost = Arc::new(AtomicBool::new(false));
        let gone = lost.clone();
        let thread = std::thread::Builder::new()
            .name("audio-link".into())
            .spawn(move || {
                if !run(socket, &incoming, &outgoing, &flag) {
                    gone.store(true, Ordering::Release);
                    emitter.emit(serde_json::json!({ "type": "disconnected" }));
                }
            })?;
        Ok(Self {
            stop,
            lost,
            thread: Some(thread),
        })
    }

    /// The connection went away without the helper being asked to close it.
    pub fn lost(&self) -> bool {
        self.lost.load(Ordering::Acquire)
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Returns true when asked to stop, false when the connection was lost.
fn run(
    mut socket: WebSocket<TcpStream>,
    incoming: &mpsc::SyncSender<Incoming>,
    outgoing: &mpsc::Receiver<Vec<u8>>,
    stop: &AtomicBool,
) -> bool {
    let mut decoder = Pcm16::default();
    while !stop.load(Ordering::Acquire) {
        let mut wrote = false;
        while let Ok(frame) = outgoing.try_recv() {
            if socket.write(Message::Binary(frame.into())).is_err() {
                return false;
            }
            wrote = true;
        }
        if wrote && socket.flush().is_err() {
            return false;
        }
        // The read times out after POLL, which paces the loop.
        match socket.read() {
            Ok(Message::Binary(bytes)) => {
                let _ = incoming.try_send(Incoming::Audio(decoder.decode(&bytes)));
            }
            Ok(Message::Text(text)) => {
                if is_clear(&text) {
                    decoder = Pcm16::default();
                    // A clear must not be lost behind a full queue.
                    if incoming.send(Incoming::Clear).is_err() {
                        return true;
                    }
                }
            }
            Ok(Message::Close(_)) => return false,
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => return false,
        }
    }
    let _ = socket.close(None);
    let _ = socket.flush();
    true
}

fn is_clear(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text).is_ok_and(|message| message["type"] == "clear")
}

/// Decodes little-endian PCM16 from messages that need not end on a sample boundary.
#[derive(Default)]
struct Pcm16 {
    half: Option<u8>,
}

impl Pcm16 {
    fn decode(&mut self, mut bytes: &[u8]) -> Vec<i16> {
        let mut samples = Vec::with_capacity(bytes.len() / 2 + 1);
        if let Some(low) = self.half.take() {
            let Some((high, rest)) = bytes.split_first() else {
                self.half = Some(low);
                return samples;
            };
            samples.push(i16::from_le_bytes([low, *high]));
            bytes = rest;
        }
        let (pairs, rest) = bytes.as_chunks::<2>();
        self.half = rest.first().copied();
        samples.extend(pairs.iter().map(|pair| i16::from_le_bytes(*pair)));
        samples
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_messages_are_recognised() {
        assert!(is_clear(r#"{"type":"clear"}"#));
        assert!(!is_clear(r#"{"type":"other"}"#));
        assert!(!is_clear("noise"));
    }

    #[test]
    fn a_sample_split_across_messages_is_put_back_together() {
        let samples: Vec<i16> = vec![1, -2, 300, -400, i16::MAX, i16::MIN];
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        for sizes in [vec![1, 1, 1, 9], vec![3, 4, 5], vec![12], vec![5, 0, 7]] {
            let mut decoder = Pcm16::default();
            let mut decoded = Vec::new();
            let mut offset = 0;
            for size in sizes {
                decoded.extend(decoder.decode(&bytes[offset..offset + size]));
                offset += size;
            }
            assert_eq!(decoded, samples);
        }
    }
}
