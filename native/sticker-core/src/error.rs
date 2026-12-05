//! Error types shared by the protocol and the encoder.
//!
//! Every error maps to a stable wire code so the Node client can decide
//! whether to retry, fall back for one request, or disable Rust for a while.

use thiserror::Error;

/// Failure while validating a request header.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum ProtocolError {
    /// The JSON header could not be parsed or is missing a field.
    #[error("invalid header: {0}")]
    Invalid(String),
    /// The protocol version is not supported.
    #[error("unsupported protocol version {0}")]
    Version(u32),
    /// The request violates a documented limit.
    #[error("limit exceeded: {0}")]
    Limit(String),
}

impl ProtocolError {
    /// Wire error code for this failure.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Version(_) => "E_VERSION",
            Self::Limit(message) if message.starts_with("frames") => "E_LIMIT_FRAMES",
            Self::Limit(message) if message.starts_with("pixels") => "E_LIMIT_PIXELS",
            Self::Limit(_) => "E_LIMIT_BYTES",
            Self::Invalid(_) => "E_PROTOCOL",
        }
    }
}

/// Failure while decoding a frame or encoding the animation.
#[derive(Debug, Error)]
pub enum EncodeError {
    /// The PNG frame is malformed or uses an unsupported layout.
    #[error("invalid PNG frame: {0}")]
    Decode(String),
    /// libwebp rejected the frames or the configuration.
    #[error("libwebp failed: {0}")]
    Encode(String),
    /// The encoded animation is over the output cap.
    #[error("encoded output is {actual} bytes, over the {limit} byte limit")]
    OutputTooLarge { actual: usize, limit: usize },
}

impl EncodeError {
    /// Wire error code for this failure.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Decode(_) => "E_DECODE",
            Self::Encode(_) => "E_ENCODE",
            Self::OutputTooLarge { .. } => "E_LIMIT_BYTES",
        }
    }
}
