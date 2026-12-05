//! Pure sticker encoding logic for the OrbitBot Rust sidecar.
//!
//! The crate has no process or filesystem concerns: [`protocol`] validates
//! wire messages, [`encode`] turns PNG frames into an animated WebP and
//! [`error`] maps failures to stable codes. The stdio loop lives in
//! `orbit-sticker-cli`.

pub mod encode;
pub mod error;
pub mod protocol;

pub use encode::{decode_png, encode_animation, DecodedFrame, EncodedAnimation};
pub use error::{EncodeError, ProtocolError};
pub use protocol::{EncodePlan, EncodeRequest, ResponseHeader, ResponseMeta};
