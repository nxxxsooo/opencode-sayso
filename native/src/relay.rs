//! The helper's end of the plugin's audio relay, a WebSocket on the loopback interface. Binary
//! messages are mono PCM16 at the wire rate, both ways. The one text message that means
//! something is `{"type":"clear"}`, the interruption.

use std::io::ErrorKind;
use std::net::Ipv4Addr;
use std::net::TcpStream;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::Duration;

use serde_json::Value;
use serde_json::json;
use tungstenite::Message;
use tungstenite::WebSocket;
use tungstenite::client::IntoClientRequest;

use crate::audio::pipeline::FromPlugin;
use crate::protocol::Emitter;

/// Messages from the plugin that may wait for the pump, which takes them every few
/// milliseconds: a full queue means it has stalled.
const FROM_PLUGIN: usize = 4_096;
/// Microphone frames of 20 ms that may wait to be sent.
const TO_PLUGIN: usize = 64;

/// For connecting, and for the relay to answer.
const CONNECT_PATIENCE: Duration = Duration::from_secs(5);
/// A relay that takes no audio for this long is gone.
const SEND_PATIENCE: Duration = Duration::from_secs(5);
/// How long a read waits, which is also how soon a microphone frame is sent.
const READ_WAIT: Duration = Duration::from_millis(5);

/// What the plugin is sent.
pub enum ToPlugin {
    /// The microphone, as PCM16 at the wire rate.
    Audio(Vec<u8>),
    /// What follows is from another microphone.
    NewMicrophone,
}

/// Where the pump reads and writes.
pub struct Ends {
    pub from_plugin: mpsc::Receiver<FromPlugin>,
    pub to_plugin: mpsc::SyncSender<ToPlugin>,
}

/// The connection, for as long as this is held.
pub struct Relay {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Relay {
    pub fn connect(url: &str, token: &str, emitter: Emitter) -> anyhow::Result<(Self, Ends)> {
        let mut request = url.into_client_request()?;
        let address = request.uri();
        // The token and the sound of the room go nowhere but to this machine.
        if address.scheme_str() != Some("ws") || address.host() != Some("127.0.0.1") {
            anyhow::bail!("the audio relay has to be on 127.0.0.1");
        }
        let port = address
            .port_u16()
            .ok_or_else(|| anyhow::anyhow!("the audio relay's address names no port"))?;
        let stream =
            TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), CONNECT_PATIENCE)
                .map_err(|error| anyhow::anyhow!("no audio relay answers: {error}"))?;
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(CONNECT_PATIENCE))?;
        stream.set_write_timeout(Some(SEND_PATIENCE))?;
        request
            .headers_mut()
            .insert("Authorization", format!("Bearer {token}").parse()?);
        let (socket, _) = tungstenite::client(request, stream)
            .map_err(|error| anyhow::anyhow!("the audio relay refused the helper: {error}"))?;
        socket.get_ref().set_read_timeout(Some(READ_WAIT))?;

        let (incoming, from_plugin) = mpsc::sync_channel(FROM_PLUGIN);
        let (to_plugin, outgoing) = mpsc::sync_channel(TO_PLUGIN);
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let thread = std::thread::Builder::new()
            .name("audio-relay".into())
            .spawn(move || {
                if carry(socket, &incoming, &outgoing, &stopped).is_err() {
                    emitter.emit(json!({ "type": "disconnected" }));
                }
            })?;
        let relay = Self {
            stop,
            thread: Some(thread),
        };
        Ok((
            relay,
            Ends {
                from_plugin,
                to_plugin,
            },
        ))
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// The connection ended by itself.
struct Lost;

fn carry(
    mut socket: WebSocket<TcpStream>,
    incoming: &mpsc::SyncSender<FromPlugin>,
    outgoing: &mpsc::Receiver<ToPlugin>,
    stop: &AtomicBool,
) -> Result<(), Lost> {
    let lost = |_| Lost;
    let mut samples = Samples::default();
    while !stop.load(Ordering::Acquire) {
        let mut queued = false;
        for next in outgoing.try_iter() {
            let message = match next {
                ToPlugin::Audio(frame) => Message::Binary(frame.into()),
                ToPlugin::NewMicrophone => Message::text(r#"{"type":"microphone"}"#),
            };
            socket.write(message).map_err(lost)?;
            queued = true;
        }
        if queued {
            socket.flush().map_err(lost)?;
        }
        match socket.read() {
            Ok(Message::Binary(bytes)) => {
                // Speech is dropped rather than waited for.
                let _ = incoming.try_send(FromPlugin::Speech(samples.decode(&bytes)));
            }
            Ok(Message::Text(text)) if is_interrupt(&text) => {
                samples = Samples::default();
                // Waited for: an interruption must not be lost behind a full queue.
                if incoming.send(FromPlugin::Interrupt).is_err() {
                    break;
                }
            }
            Ok(Message::Close(_)) => return Err(Lost),
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
            Err(_) => return Err(Lost),
        }
    }
    // Asked to stop: a goodbye, whether or not it arrives.
    let _ = socket.close(None).and_then(|()| socket.flush());
    Ok(())
}

fn is_interrupt(text: &str) -> bool {
    serde_json::from_str::<Value>(text).is_ok_and(|message| message["type"] == "clear")
}

/// PCM16 from messages that may end in the middle of a sample.
#[derive(Default)]
struct Samples {
    odd: Option<u8>,
}

impl Samples {
    fn decode(&mut self, bytes: &[u8]) -> Vec<i16> {
        let mut all = self.odd.take().into_iter().chain(bytes.iter().copied());
        let mut samples = Vec::with_capacity(bytes.len() / 2 + 1);
        while let Some(low) = all.next() {
            match all.next() {
                Some(high) => samples.push(i16::from_le_bytes([low, high])),
                None => self.odd = Some(low),
            }
        }
        samples
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_interruption_is_read_from_text() {
        assert!(is_interrupt(r#"{"type":"clear"}"#));
        assert!(!is_interrupt(r#"{"type":"other"}"#));
        assert!(!is_interrupt("noise"));
    }

    #[test]
    fn a_sample_cut_in_two_is_put_together() {
        let sent: [i16; 6] = [1, -2, 300, -400, i16::MAX, i16::MIN];
        let bytes: Vec<u8> = sent
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect();
        for sizes in [&[1, 1, 1, 9][..], &[3, 4, 5], &[12], &[5, 0, 7]] {
            let mut samples = Samples::default();
            let mut rest = bytes.as_slice();
            let decoded: Vec<i16> = sizes
                .iter()
                .flat_map(|size| {
                    let (message, tail) = rest.split_at(*size);
                    rest = tail;
                    samples.decode(message)
                })
                .collect();
            assert_eq!(decoded, sent);
        }
    }
}
