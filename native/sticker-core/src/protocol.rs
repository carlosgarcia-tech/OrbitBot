//! Wire protocol for the stdio sidecar.
//!
//! Messages are binary-safe frames:
//!
//! ```text
//! request  := headerLength:u32be  header:utf8(json)  payload:u8[payloadLength]
//! response := headerLength:u32be  header:utf8(json)  payload:u8[payloadLength]
//! ```
//!
//! The payload is the concatenation of the PNG frames listed in the header.
//! Every limit here is enforced before the payload is allocated, because the
//! sidecar must not trust the length prefix from its parent process.

use serde::{Deserialize, Serialize};

use crate::error::{EncodeError, ProtocolError};

/// Protocol version understood by this build.
pub const PROTOCOL_VERSION: u32 = 1;
/// Largest JSON header accepted.
pub const MAX_HEADER_BYTES: usize = 64 * 1024;
/// Largest number of frames in one animation.
pub const MAX_FRAMES: usize = 1_000;
/// Largest canvas side, in pixels.
pub const MAX_FRAME_DIMENSION: u32 = 1_024;
/// Largest canvas area, in pixels.
pub const MAX_PIXELS_PER_FRAME: u64 = 1_048_576;
/// Largest encoded size of one input PNG.
pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
/// Largest total input payload.
pub const MAX_INPUT_PAYLOAD_BYTES: usize = 64 * 1024 * 1024;
/// Largest encoded WebP returned to Node.
pub const MAX_OUTPUT_BYTES: usize = 8 * 1024 * 1024;
/// Largest delay for one frame.
pub const MAX_DELAY_MS: i32 = 60_000;
/// Largest total animation duration.
pub const MAX_TOTAL_DELAY_MS: i64 = 600_000;

/// First JSON field read from every message, before dispatching by `op`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    pub id: u64,
    pub op: String,
    pub protocol: u32,
    #[serde(default)]
    pub payload_length: usize,
}

impl Envelope {
    /// Parses the dispatch fields from a header.
    ///
    /// # Errors
    ///
    /// Returns [`ProtocolError::Invalid`] when the JSON is malformed or a
    /// required field is missing.
    pub fn from_json(header: &[u8]) -> Result<Self, ProtocolError> {
        serde_json::from_slice(header).map_err(|error| ProtocolError::Invalid(error.to_string()))
    }
}

/// Handshake fields sent by Node.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HelloRequest {
    #[serde(default)]
    pub client: Option<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

/// One frame in an encode request.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameSpec {
    /// PNG byte length inside the payload.
    pub bytes: usize,
    /// How long the frame stays on screen, in milliseconds.
    pub delay_ms: i32,
}

/// Encode request as sent by the Node client.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodeRequest {
    pub id: u64,
    pub op: String,
    pub protocol: u32,
    #[serde(default)]
    pub payload_length: usize,
    pub frames: Vec<FrameSpec>,
    pub quality: f32,
    #[serde(rename = "loop", default)]
    pub loop_count: i32,
    pub width: u32,
    pub height: u32,
}

/// Validated frame, safe to feed to the decoder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedFrame {
    pub bytes: usize,
    pub delay_ms: i32,
}

/// Encode request after every limit has been checked.
#[derive(Debug, Clone, PartialEq)]
pub struct EncodePlan {
    pub id: u64,
    pub width: u32,
    pub height: u32,
    pub quality: f32,
    pub loop_count: i32,
    pub frames: Vec<ValidatedFrame>,
    pub payload_length: usize,
}

impl EncodeRequest {
    /// Checks protocol, dimensions, frame count, delays and byte budgets.
    ///
    /// # Errors
    ///
    /// Returns a [`ProtocolError`] whose `code()` is the wire code the client
    /// receives. Nothing is allocated based on the rejected values.
    pub fn validate(self) -> Result<EncodePlan, ProtocolError> {
        if self.protocol != PROTOCOL_VERSION {
            return Err(ProtocolError::Version(self.protocol));
        }
        if self.width == 0 || self.height == 0 {
            return Err(ProtocolError::Invalid(
                "width and height are required".into(),
            ));
        }
        if self.width > MAX_FRAME_DIMENSION || self.height > MAX_FRAME_DIMENSION {
            return Err(ProtocolError::Limit(format!(
                "pixels: {}x{} exceeds the {MAX_FRAME_DIMENSION}px side",
                self.width, self.height
            )));
        }
        let pixels = u64::from(self.width) * u64::from(self.height);
        if pixels > MAX_PIXELS_PER_FRAME {
            return Err(ProtocolError::Limit(format!(
                "pixels: {pixels} exceeds the {MAX_PIXELS_PER_FRAME} cap"
            )));
        }
        if self.frames.is_empty() {
            return Err(ProtocolError::Limit(
                "frames: at least one is required".into(),
            ));
        }
        if self.frames.len() > MAX_FRAMES {
            return Err(ProtocolError::Limit(format!(
                "frames: {} exceeds the {MAX_FRAMES} cap",
                self.frames.len()
            )));
        }
        if !(0.0..=100.0).contains(&self.quality) || !self.quality.is_finite() {
            return Err(ProtocolError::Invalid(
                "quality must be between 0 and 100".into(),
            ));
        }
        if self.loop_count < 0 {
            return Err(ProtocolError::Invalid(
                "loop must be zero or positive".into(),
            ));
        }
        if self.payload_length == 0 || self.payload_length > MAX_INPUT_PAYLOAD_BYTES {
            return Err(ProtocolError::Limit(format!(
                "bytes: payload {} exceeds the {MAX_INPUT_PAYLOAD_BYTES} cap",
                self.payload_length
            )));
        }

        let mut frames = Vec::with_capacity(self.frames.len());
        let mut total_bytes = 0usize;
        let mut total_delay = 0i64;
        for frame in &self.frames {
            if frame.bytes == 0 || frame.bytes > MAX_FRAME_BYTES {
                return Err(ProtocolError::Limit(format!(
                    "bytes: frame of {} bytes exceeds the {MAX_FRAME_BYTES} cap",
                    frame.bytes
                )));
            }
            if frame.delay_ms <= 0 || frame.delay_ms > MAX_DELAY_MS {
                return Err(ProtocolError::Invalid(format!(
                    "delay of {} ms is outside 1..={MAX_DELAY_MS}",
                    frame.delay_ms
                )));
            }
            total_bytes = total_bytes
                .checked_add(frame.bytes)
                .ok_or_else(|| ProtocolError::Limit("bytes: frame sizes overflow".into()))?;
            total_delay += i64::from(frame.delay_ms);
            if total_delay > MAX_TOTAL_DELAY_MS {
                return Err(ProtocolError::Invalid(format!(
                    "total delay exceeds {MAX_TOTAL_DELAY_MS} ms"
                )));
            }
            frames.push(ValidatedFrame {
                bytes: frame.bytes,
                delay_ms: frame.delay_ms,
            });
        }
        if total_bytes != self.payload_length {
            return Err(ProtocolError::Invalid(format!(
                "payloadLength {} does not match the {} frame bytes",
                self.payload_length, total_bytes
            )));
        }

        Ok(EncodePlan {
            id: self.id,
            width: self.width,
            height: self.height,
            quality: self.quality,
            loop_count: self.loop_count,
            frames,
            payload_length: total_bytes,
        })
    }
}

/// Metadata attached to a successful encode response.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResponseMeta {
    pub width: u32,
    pub height: u32,
    pub frames: usize,
    pub bytes: usize,
    pub encoder: String,
}

/// Response header; optional fields are omitted when absent.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResponseHeader {
    pub id: u64,
    pub ok: bool,
    pub protocol: u32,
    pub payload_length: usize,
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<ResponseMeta>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Vec<String>>,
}

impl ResponseHeader {
    /// Successful response with an optional payload and metadata.
    pub fn success(id: u64, payload_length: usize) -> Self {
        Self {
            id,
            ok: true,
            protocol: PROTOCOL_VERSION,
            payload_length,
            code: "OK".into(),
            message: None,
            duration_ms: None,
            meta: None,
            server: None,
            capabilities: None,
        }
    }

    /// Failed response with a stable wire code.
    pub fn failure(id: u64, code: &str, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            protocol: PROTOCOL_VERSION,
            payload_length: 0,
            code: code.into(),
            message: Some(truncate_message(message.into())),
            duration_ms: None,
            meta: None,
            server: None,
            capabilities: None,
        }
    }

    /// Handshake response advertising the build.
    pub fn hello(id: u64) -> Self {
        Self {
            id,
            ok: true,
            protocol: PROTOCOL_VERSION,
            payload_length: 0,
            code: "OK".into(),
            message: None,
            duration_ms: None,
            meta: None,
            server: Some(concat!("orbit-sticker/", env!("CARGO_PKG_VERSION")).into()),
            capabilities: Some(vec!["webp-anim".into(), "png-frames".into()]),
        }
    }

    /// Attaches encode metadata.
    pub fn with_meta(mut self, meta: ResponseMeta) -> Self {
        self.meta = Some(meta);
        self
    }

    /// Attaches the elapsed encode time.
    pub fn with_duration(mut self, duration_ms: u64) -> Self {
        self.duration_ms = Some(duration_ms);
        self
    }
}

/// Keeps diagnostics short and free of payload fragments.
fn truncate_message(message: String) -> String {
    const LIMIT: usize = 200;
    if message.len() <= LIMIT {
        message
    } else {
        // Truncate on a char boundary; slicing by byte could panic on UTF-8.
        message.chars().take(LIMIT).collect()
    }
}

/// Converts an encoder failure into its wire code.
pub fn encode_error_code(error: &EncodeError) -> &'static str {
    error.code()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(frames: Vec<FrameSpec>, payload_length: usize) -> EncodeRequest {
        EncodeRequest {
            id: 7,
            op: "encode".into(),
            protocol: PROTOCOL_VERSION,
            payload_length,
            frames,
            quality: 75.0,
            loop_count: 0,
            width: 64,
            height: 64,
        }
    }

    fn frame(bytes: usize) -> FrameSpec {
        FrameSpec {
            bytes,
            delay_ms: 100,
        }
    }

    #[test]
    fn accepts_a_valid_request() {
        let plan = request(vec![frame(10), frame(20)], 30).validate().unwrap();

        assert_eq!(plan.id, 7);
        assert_eq!(plan.frames.len(), 2);
        assert_eq!(plan.payload_length, 30);
    }

    #[test]
    fn rejects_a_wrong_protocol() {
        let mut value = request(vec![frame(1)], 1);
        value.protocol = 99;

        assert_eq!(value.validate().unwrap_err().code(), "E_VERSION");
    }

    #[test]
    fn rejects_too_many_frames() {
        let frames = vec![frame(1); MAX_FRAMES + 1];
        let length = frames.len();
        let error = request(frames, length).validate().unwrap_err();

        assert_eq!(error.code(), "E_LIMIT_FRAMES");
    }

    #[test]
    fn rejects_a_payload_mismatch() {
        let error = request(vec![frame(10)], 11).validate().unwrap_err();

        assert_eq!(error.code(), "E_PROTOCOL");
    }

    #[test]
    fn rejects_too_many_pixels() {
        let mut value = request(vec![frame(1)], 1);
        value.width = 2_048;
        value.height = 2_048;

        assert_eq!(value.validate().unwrap_err().code(), "E_LIMIT_PIXELS");
    }

    #[test]
    fn rejects_a_zero_delay() {
        let mut value = request(vec![frame(1)], 1);
        value.frames[0].delay_ms = 0;

        assert_eq!(value.validate().unwrap_err().code(), "E_PROTOCOL");
    }

    #[test]
    fn rejects_an_invalid_quality() {
        let mut value = request(vec![frame(1)], 1);
        value.quality = 101.0;

        assert_eq!(value.validate().unwrap_err().code(), "E_PROTOCOL");
    }

    #[test]
    fn truncates_messages_on_a_char_boundary() {
        let truncated = truncate_message("á".repeat(300));

        assert_eq!(truncated.chars().count(), 200);
    }

    #[test]
    fn parses_the_envelope_and_hello() {
        let envelope =
            Envelope::from_json(br#"{"id":3,"op":"hello","protocol":1,"client":"orbit/10.2.0"}"#)
                .unwrap();
        let hello: HelloRequest =
            serde_json::from_slice(br#"{"client":"orbit/10.2.0","capabilities":["webp-anim"]}"#)
                .unwrap();

        assert_eq!(envelope.id, 3);
        assert_eq!(envelope.payload_length, 0);
        assert_eq!(hello.client.as_deref(), Some("orbit/10.2.0"));
    }
}
