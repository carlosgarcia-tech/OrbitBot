//! Length-prefixed stdio loop.

use std::io::{self, Read, Write};
use std::time::Instant;

use orbit_sticker_core::encode::encode_animation;
use orbit_sticker_core::protocol::{
    EncodeRequest, Envelope, ResponseHeader, ResponseMeta, MAX_HEADER_BYTES,
    MAX_INPUT_PAYLOAD_BYTES,
};

/// Runs the protocol until EOF, `shutdown`, or an unrecoverable framing error.
///
/// # Errors
///
/// Returns an [`io::Error`] only when stdin/stdout fail; protocol mistakes are
/// answered with an error frame and the loop continues when the stream is
/// still in sync.
pub fn run_stdio<R: Read, W: Write>(mut input: R, mut output: W) -> io::Result<()> {
    eprintln!("orbit-sticker: listening on stdio");
    loop {
        let mut length_bytes = [0u8; 4];
        if !read_exact_or_eof(&mut input, &mut length_bytes)? {
            return Ok(());
        }
        let header_length = u32::from_be_bytes(length_bytes) as usize;
        if header_length == 0 || header_length > MAX_HEADER_BYTES {
            write_failure(
                &mut output,
                0,
                "E_PROTOCOL",
                format!("header length {header_length} is outside 1..={MAX_HEADER_BYTES}"),
            )?;
            return Ok(());
        }
        let mut header = vec![0u8; header_length];
        input.read_exact(&mut header)?;

        let envelope = match Envelope::from_json(&header) {
            Ok(envelope) => envelope,
            Err(error) => {
                // The payload length is unknown, so the only safe move is to
                // answer and close; Node restarts the sidecar.
                write_failure(&mut output, 0, "E_PROTOCOL", error.to_string())?;
                return Ok(());
            }
        };

        if envelope.payload_length > MAX_INPUT_PAYLOAD_BYTES {
            write_failure(
                &mut output,
                envelope.id,
                "E_LIMIT_BYTES",
                format!(
                    "payload of {} bytes exceeds the {MAX_INPUT_PAYLOAD_BYTES} cap",
                    envelope.payload_length
                ),
            )?;
            return Ok(());
        }

        if envelope.protocol != orbit_sticker_core::protocol::PROTOCOL_VERSION {
            drain(&mut input, envelope.payload_length)?;
            write_failure(
                &mut output,
                envelope.id,
                "E_VERSION",
                format!("unsupported protocol {}", envelope.protocol),
            )?;
            continue;
        }

        match envelope.op.as_str() {
            "hello" => {
                drain(&mut input, envelope.payload_length)?;
                write_frame(&mut output, &ResponseHeader::hello(envelope.id), &[])?;
            }
            "ping" => {
                drain(&mut input, envelope.payload_length)?;
                write_frame(&mut output, &ResponseHeader::success(envelope.id, 0), &[])?;
            }
            "encode" => {
                handle_encode(&mut input, &mut output, &header, envelope)?;
            }
            "shutdown" => {
                drain(&mut input, envelope.payload_length)?;
                write_frame(&mut output, &ResponseHeader::success(envelope.id, 0), &[])?;
                return Ok(());
            }
            other => {
                drain(&mut input, envelope.payload_length)?;
                write_failure(
                    &mut output,
                    envelope.id,
                    "E_PROTOCOL",
                    format!("unknown op {other}"),
                )?;
            }
        }
    }
}

/// Reads a full buffer, or reports a clean EOF at the first byte.
fn read_exact_or_eof<R: Read>(input: &mut R, buffer: &mut [u8]) -> io::Result<bool> {
    let mut filled = 0;
    while filled < buffer.len() {
        match input.read(&mut buffer[filled..])? {
            0 if filled == 0 => return Ok(false),
            0 => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "truncated frame",
                ))
            }
            read => filled += read,
        }
    }
    Ok(true)
}

/// Parses, validates and encodes one request.
fn handle_encode<R: Read, W: Write>(
    input: &mut R,
    output: &mut W,
    header: &[u8],
    envelope: Envelope,
) -> io::Result<()> {
    let request: EncodeRequest = match serde_json::from_slice(header) {
        Ok(request) => request,
        Err(error) => {
            drain(input, envelope.payload_length)?;
            write_failure(output, envelope.id, "E_PROTOCOL", error.to_string())?;
            return Ok(());
        }
    };

    let plan = match request.validate() {
        Ok(plan) => plan,
        Err(error) => {
            drain(input, envelope.payload_length)?;
            write_failure(output, envelope.id, error.code(), error.to_string())?;
            return Ok(());
        }
    };

    let mut payload = vec![0u8; plan.payload_length];
    input.read_exact(&mut payload)?;

    let started = Instant::now();
    match encode_animation(&plan, &payload) {
        Ok(encoded) => {
            let meta = ResponseMeta {
                width: encoded.width,
                height: encoded.height,
                frames: encoded.frames,
                bytes: encoded.bytes.len(),
                encoder: concat!("orbit-sticker/", env!("CARGO_PKG_VERSION")).into(),
            };
            let response = ResponseHeader::success(plan.id, encoded.bytes.len())
                .with_meta(meta)
                .with_duration(started.elapsed().as_millis() as u64);
            write_frame(output, &response, &encoded.bytes)
        }
        Err(error) => write_failure(output, plan.id, error.code(), error.to_string()),
    }
}

/// Discards exactly `length` bytes without trusting them.
fn drain<R: Read>(input: &mut R, mut length: usize) -> io::Result<()> {
    let mut buffer = [0u8; 16 * 1024];
    while length > 0 {
        let chunk = length.min(buffer.len());
        input.read_exact(&mut buffer[..chunk])?;
        length -= chunk;
    }
    Ok(())
}

/// Writes an error frame.
fn write_failure<W: Write>(
    output: &mut W,
    id: u64,
    code: &str,
    message: impl Into<String>,
) -> io::Result<()> {
    write_frame(output, &ResponseHeader::failure(id, code, message), &[])
}

/// Writes a length-prefixed header plus payload and flushes it.
fn write_frame<W: Write>(
    output: &mut W,
    header: &ResponseHeader,
    payload: &[u8],
) -> io::Result<()> {
    let json = serde_json::to_vec(header).map_err(io::Error::other)?;
    let length =
        u32::try_from(json.len()).map_err(|_| io::Error::other("response header is too large"))?;
    output.write_all(&length.to_be_bytes())?;
    output.write_all(&json)?;
    output.write_all(payload)?;
    output.flush()
}
