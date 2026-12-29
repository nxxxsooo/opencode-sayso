//! The two ends of a call's sound, as "Audio devices" in docs/architecture.md describes them:
//! a microphone and a speaker, each a device, a WAV file or nothing, and the rings of mono
//! samples between them and whoever processes it.

mod callback;
mod files;
mod follow;
mod system;
mod worker;

use std::sync::Arc;

use ringbuf::HeapCons;
use ringbuf::HeapProd;
use ringbuf::HeapRb;
use ringbuf::traits::Split;

pub use self::callback::Flush;
pub use self::callback::Renderer;
pub use self::follow::Changed;
use self::follow::Followed;
pub use self::follow::Microphones;
#[cfg(test)]
pub use self::follow::fake;
pub use self::system::SystemMicrophones;
pub use self::system::describe_defaults;
use self::worker::Worker;
use crate::protocol::Emitter;

/// The rate of the ends that are not devices and have none of their own.
const NOMINAL_RATE: u32 = 48_000;

/// What the microphone is.
#[derive(Clone)]
pub enum Source {
    /// The default input, whichever that is from moment to moment.
    Device(Arc<dyn Microphones>),
    File(String),
    Silence,
}

/// What the speaker is.
#[derive(Clone)]
pub enum Sink {
    Device,
    File(String),
    Nowhere,
}

/// One end as it was opened.
pub struct EndpointInfo {
    pub name: String,
    pub rate: u32,
    pub channels: u16,
}

/// The processing side of the rings.
pub struct Rings {
    /// The microphone, at its rate.
    pub capture: HeapCons<f32>,
    /// Speech to play, at the speaker's rate.
    pub playback: HeapProd<f32>,
    /// What the speaker was given, at its rate: the echo canceller's reference.
    pub reference: HeapCons<f32>,
}

/// The rings of a speaker at `rate`: the processing side of its two, and its callback.
struct SpeakerRings {
    playback: HeapProd<f32>,
    reference: HeapCons<f32>,
}

fn speaker_rings(rate: u32, flush: Arc<Flush>) -> (SpeakerRings, Renderer) {
    let (playback, to_play) = HeapRb::<f32>::new(rate as usize * 4).split();
    let (played, reference) = HeapRb::<f32>::new(rate as usize).split();
    let processing = SpeakerRings {
        playback,
        reference,
    };
    (processing, Renderer::new(to_play, played, flush, rate))
}

fn capture_ring(rate: u32) -> (HeapProd<f32>, HeapCons<f32>) {
    HeapRb::<f32>::new(rate as usize * 2).split()
}

/// The open ends of one call. Fields are dropped in their order: the microphone closes first.
pub struct Devices {
    microphone: Input,
    _speaker: Worker,
    pub input: EndpointInfo,
    pub output: EndpointInfo,
    /// Taken by whoever processes the sound.
    pub rings: Option<Rings>,
    pub flush: Arc<Flush>,
    /// The microphone can hear the speaker: both are real devices. A file on either side
    /// has no echo to cancel, and cancelling one that is not there eats into the speech.
    pub acoustic: bool,
}

/// What delivers the microphone's ring, held to keep it open.
enum Input {
    Device(Followed),
    File(Option<Worker>),
}

impl Devices {
    /// Opens the microphone, then the speaker. What had opened is closed again where the
    /// other does not.
    pub fn open(source: Source, sink: Sink, emitter: Emitter) -> anyhow::Result<Self> {
        let acoustic = matches!(source, Source::Device(_)) && matches!(sink, Sink::Device);
        let file = |(worker, info, ring)| (Input::File(Some(worker)), info, ring);
        let (microphone, input, capture) = match source {
            Source::Device(microphones) => {
                let (followed, info, ring) = Followed::open(microphones)?;
                (Input::Device(followed), info, ring)
            }
            Source::File(path) => file(files::microphone(Some(&path))?),
            Source::Silence => file(files::microphone(None)?),
        };
        let flush = Arc::new(Flush::default());
        let (speaker, output, rings) = match sink {
            Sink::Device => system::speaker(flush.clone(), emitter)?,
            Sink::File(path) => files::speaker(Some(path), flush.clone())?,
            Sink::Nowhere => files::speaker(None, flush.clone())?,
        };
        Ok(Self {
            microphone,
            _speaker: speaker,
            input,
            output,
            rings: Some(Rings {
                capture,
                playback: rings.playback,
                reference: rings.reference,
            }),
            flush,
            acoustic,
        })
    }

    /// Has the microphone closed for good.
    pub fn close_input(&mut self) {
        match &mut self.microphone {
            Input::Device(followed) => followed.close(),
            Input::File(worker) => *worker = None,
        }
    }

    /// The microphone that has taken over since this was last asked, its ring not yet in use.
    pub fn changed_microphone(&mut self) -> Option<Changed> {
        let Input::Device(followed) = &self.microphone else {
            return None;
        };
        let changed = followed.changed()?;
        self.input = EndpointInfo {
            name: changed.info.name.clone(),
            ..changed.info
        };
        Some(changed)
    }
}
