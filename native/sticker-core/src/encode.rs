//! PNG decoding and animated WebP encoding.
//!
//! Node extracts the frames with ffmpeg (size, frame rate and denoise stay in
//! the existing ladder) and sends them as PNGs. This module turns each PNG
//! into tightly packed RGBA and hands the frames to libwebp's
//! `WebPAnimEncoder`, preserving the exact per-frame delays.

use std::io::Cursor;

use libwebp_sys::*;
use png::{BitDepth, ColorType, Transformations};

use crate::error::EncodeError;
use crate::protocol::{EncodePlan, MAX_OUTPUT_BYTES};

/// One decoded frame, ready for libwebp.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedFrame {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Tightly packed RGBA, top-left origin.
    pub rgba: Vec<u8>,
}

/// Result of a successful encode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncodedAnimation {
    /// WebP bytes.
    pub bytes: Vec<u8>,
    /// Canvas width.
    pub width: u32,
    /// Canvas height.
    pub height: u32,
    /// Number of frames actually encoded.
    pub frames: usize,
}

/// Decodes a PNG into RGBA.
///
/// Palette images are expanded, 16-bit images are narrowed to 8 bits and
/// `tRNS` chunks become an alpha channel, so the encoder only deals with four
/// layouts.
///
/// # Errors
///
/// Returns [`EncodeError::Decode`] when the PNG is malformed, uses an
/// unsupported bit depth, or is empty.
pub fn decode_png(bytes: &[u8]) -> Result<DecodedFrame, EncodeError> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    // EXPAND turns palette and sub-byte images into RGB/RGBA, ALPHA keeps tRNS
    // and STRIP_16 narrows 16-bit channels.
    decoder.set_transformations(
        Transformations::EXPAND | Transformations::ALPHA | Transformations::STRIP_16,
    );
    let mut reader = decoder
        .read_info()
        .map_err(|error| EncodeError::Decode(error.to_string()))?;
    let mut buffer = vec![0; reader.output_buffer_size()];
    let info = reader
        .next_frame(&mut buffer)
        .map_err(|error| EncodeError::Decode(error.to_string()))?;

    if info.bit_depth != BitDepth::Eight {
        return Err(EncodeError::Decode(format!(
            "unsupported bit depth {:?}",
            info.bit_depth
        )));
    }
    if info.width == 0 || info.height == 0 {
        return Err(EncodeError::Decode("empty PNG".into()));
    }

    let data = &buffer[..info.buffer_size()];
    let rgba = to_rgba(
        info.color_type,
        data,
        info.width,
        info.height,
        info.line_size,
    )?;
    Ok(DecodedFrame {
        width: info.width,
        height: info.height,
        rgba,
    })
}

/// Converts one PNG row layout into tightly packed RGBA.
fn to_rgba(
    color: ColorType,
    data: &[u8],
    width: u32,
    height: u32,
    line_size: usize,
) -> Result<Vec<u8>, EncodeError> {
    let capacity = usize::try_from(u64::from(width) * u64::from(height) * 4)
        .map_err(|_| EncodeError::Decode("frame is too large".into()))?;
    let mut rgba = Vec::with_capacity(capacity);

    for row in data.chunks(line_size).take(height as usize) {
        match color {
            ColorType::Rgba => rgba.extend_from_slice(&row[..width as usize * 4]),
            ColorType::Rgb => {
                for pixel in row[..width as usize * 3].as_chunks::<3>().0 {
                    rgba.extend_from_slice(&[pixel[0], pixel[1], pixel[2], 255]);
                }
            }
            ColorType::GrayscaleAlpha => {
                for pixel in row[..width as usize * 2].as_chunks::<2>().0 {
                    let gray = pixel[0];
                    rgba.extend_from_slice(&[gray, gray, gray, pixel[1]]);
                }
            }
            ColorType::Grayscale => {
                for &gray in &row[..width as usize] {
                    rgba.extend_from_slice(&[gray, gray, gray, 255]);
                }
            }
            ColorType::Indexed => {
                return Err(EncodeError::Decode("palette was not expanded".into()));
            }
        }
    }

    if rgba.len() != capacity {
        return Err(EncodeError::Decode(format!(
            "expected {capacity} RGBA bytes, got {}",
            rgba.len()
        )));
    }
    Ok(rgba)
}

/// Encodes the validated plan and its concatenated PNG payload.
///
/// # Errors
///
/// Returns [`EncodeError::Decode`] for a bad frame, [`EncodeError::Encode`]
/// when libwebp rejects the configuration or a frame, and
/// [`EncodeError::OutputTooLarge`] when the result is over
/// [`MAX_OUTPUT_BYTES`].
pub fn encode_animation(
    plan: &EncodePlan,
    payload: &[u8],
) -> Result<EncodedAnimation, EncodeError> {
    if payload.len() != plan.payload_length {
        return Err(EncodeError::Decode(format!(
            "payload is {} bytes, expected {}",
            payload.len(),
            plan.payload_length
        )));
    }

    // Frames are decoded one at a time and handed to libwebp immediately, so
    // the peak stays at one RGBA buffer instead of the whole animation.
    let bytes = encode_frames(plan, payload)?;
    if bytes.len() > MAX_OUTPUT_BYTES {
        return Err(EncodeError::OutputTooLarge {
            actual: bytes.len(),
            limit: MAX_OUTPUT_BYTES,
        });
    }
    Ok(EncodedAnimation {
        bytes,
        width: plan.width,
        height: plan.height,
        frames: plan.frames.len(),
    })
}

/// Deletes a libwebp animation encoder when it goes out of scope.
struct EncoderGuard(*mut WebPAnimEncoder);

impl Drop for EncoderGuard {
    fn drop(&mut self) {
        // SAFETY: the pointer came from WebPAnimEncoderNewInternal and is
        // deleted exactly once, here.
        unsafe { WebPAnimEncoderDelete(self.0) };
    }
}

/// Releases a libwebp picture on every return path.
struct PictureGuard(WebPPicture);

impl Drop for PictureGuard {
    fn drop(&mut self) {
        // SAFETY: initialized by WebPPictureInitInternal and only freed here.
        unsafe { WebPPictureFree(&mut self.0) };
    }
}

/// Runs libwebp's animation encoder, decoding each payload frame in turn.
fn encode_frames(plan: &EncodePlan, payload: &[u8]) -> Result<Vec<u8>, EncodeError> {
    // SAFETY: every libwebp call below is paired with its documented init,
    // free or delete counterpart. Buffers live until the encoder copies them.
    unsafe {
        let mut options: WebPAnimEncoderOptions = std::mem::zeroed();
        if WebPAnimEncoderOptionsInitInternal(&mut options, WEBP_MUX_ABI_VERSION as i32) == 0 {
            return Err(EncodeError::Encode("options init failed".into()));
        }
        options.minimize_size = 1;
        options.anim_params.loop_count = plan.loop_count;

        let raw_encoder =
            WebPAnimEncoderNewInternal(plan.width as i32, plan.height as i32, &options, {
                WEBP_MUX_ABI_VERSION as i32
            });
        if raw_encoder.is_null() {
            return Err(EncodeError::Encode("could not create the encoder".into()));
        }
        let encoder = EncoderGuard(raw_encoder);

        let config = build_config(plan.quality)?;
        let mut timestamp = 0i32;
        let mut offset = 0usize;
        for frame in &plan.frames {
            let end = offset
                .checked_add(frame.bytes)
                .ok_or_else(|| EncodeError::Decode("frame offsets overflow".into()))?;
            if end > payload.len() {
                return Err(EncodeError::Decode(
                    "payload is shorter than its frames".into(),
                ));
            }
            let decoded = decode_png(&payload[offset..end])?;
            if decoded.width != plan.width || decoded.height != plan.height {
                return Err(EncodeError::Decode(format!(
                    "frame is {}x{}, expected {}x{}",
                    decoded.width, decoded.height, plan.width, plan.height
                )));
            }
            add_frame(encoder.0, &decoded, timestamp, &config)?;
            timestamp = timestamp.saturating_add(frame.delay_ms);
            offset = end;
        }

        let total = plan
            .frames
            .iter()
            .map(|frame| i64::from(frame.delay_ms))
            .sum::<i64>();
        let total = i32::try_from(total)
            .map_err(|_| EncodeError::Encode("animation is too long".into()))?;
        if WebPAnimEncoderAdd(encoder.0, std::ptr::null_mut(), total, std::ptr::null()) == 0 {
            return Err(EncodeError::Encode("could not flush the last frame".into()));
        }

        let mut data: WebPData = std::mem::zeroed();
        if WebPAnimEncoderAssemble(encoder.0, &mut data) == 0 {
            return Err(EncodeError::Encode("assemble failed".into()));
        }
        let bytes = std::slice::from_raw_parts(data.bytes, data.size).to_vec();
        WebPDataClear(&mut data);
        Ok(bytes)
    }
}

/// Initializes and validates the lossy WebP configuration.
fn build_config(quality: f32) -> Result<WebPConfig, EncodeError> {
    // SAFETY: WebPConfigInitInternal fills a zeroed struct of the right type.
    unsafe {
        let mut config: WebPConfig = std::mem::zeroed();
        if WebPConfigInitInternal(
            &mut config,
            WebPPreset::WEBP_PRESET_DEFAULT,
            quality,
            WEBP_ENCODER_ABI_VERSION as i32,
        ) == 0
        {
            return Err(EncodeError::Encode("config init failed".into()));
        }
        config.method = 4;
        config.lossless = 0;
        if WebPValidateConfig(&config) == 0 {
            return Err(EncodeError::Encode("invalid encoder configuration".into()));
        }
        Ok(config)
    }
}

/// Adds one RGBA frame at `timestamp`.
fn add_frame(
    encoder: *mut WebPAnimEncoder,
    frame: &DecodedFrame,
    timestamp: i32,
    config: &WebPConfig,
) -> Result<(), EncodeError> {
    // SAFETY: the picture owns its buffers until PictureGuard frees them; the
    // encoder copies the pixels before returning.
    unsafe {
        let mut picture: WebPPicture = std::mem::zeroed();
        if WebPPictureInitInternal(&mut picture, WEBP_ENCODER_ABI_VERSION as i32) == 0 {
            return Err(EncodeError::Encode("picture init failed".into()));
        }
        picture.width = frame.width as i32;
        picture.height = frame.height as i32;
        picture.use_argb = 1;
        picture.colorspace = WebPEncCSP::WEBP_YUV420;
        if WebPPictureImportRGBA(&mut picture, frame.rgba.as_ptr(), (frame.width * 4) as i32) == 0 {
            WebPPictureFree(&mut picture);
            return Err(EncodeError::Encode("could not import RGBA".into()));
        }
        let mut guard = PictureGuard(picture);
        if WebPAnimEncoderAdd(encoder, &mut guard.0, timestamp, config) == 0 {
            return Err(EncodeError::Encode(format!(
                "frame rejected ({:?})",
                guard.0.error_code
            )));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{EncodeRequest, FrameSpec, PROTOCOL_VERSION};

    /// Builds a small RGBA PNG with the `png` crate.
    fn png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(ColorType::Rgba);
            encoder.set_depth(BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(rgba).unwrap();
        }
        out
    }

    fn plan(frames: Vec<(usize, i32)>, width: u32, height: u32) -> EncodePlan {
        EncodePlan {
            id: 1,
            width,
            height,
            quality: 75.0,
            loop_count: 0,
            frames: frames
                .into_iter()
                .map(|(bytes, delay_ms)| crate::protocol::ValidatedFrame { bytes, delay_ms })
                .collect(),
            payload_length: 0,
        }
    }

    #[test]
    fn decodes_rgba_and_rgb_pngs() {
        let rgba = [255u8, 0, 0, 255].repeat(4);
        let decoded = decode_png(&png(2, 2, &rgba)).unwrap();

        assert_eq!((decoded.width, decoded.height), (2, 2));
        assert_eq!(decoded.rgba, rgba);

        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, 1, 1);
            encoder.set_color(ColorType::Rgb);
            encoder.set_depth(BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[10, 20, 30]).unwrap();
        }
        let decoded = decode_png(&out).unwrap();
        assert_eq!(decoded.rgba, vec![10, 20, 30, 255]);
    }

    #[test]
    fn expands_palette_pngs_to_rgba() {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, 2, 1);
            encoder.set_color(ColorType::Indexed);
            encoder.set_depth(BitDepth::Eight);
            encoder.set_palette(vec![255, 0, 0, 0, 255, 0]);
            encoder.set_trns(vec![255, 128]);
            let mut writer = encoder.write_header().unwrap();
            writer.write_image_data(&[0, 1]).unwrap();
        }

        let decoded = decode_png(&out).unwrap();

        assert_eq!(decoded.rgba, vec![255, 0, 0, 255, 0, 255, 0, 128]);
    }

    #[test]
    fn rejects_a_non_png_payload() {
        assert!(matches!(
            decode_png(b"not a png"),
            Err(EncodeError::Decode(_))
        ));
    }

    #[test]
    fn encodes_two_frames_with_their_delays() {
        let first = png(2, 2, &[255u8, 0, 0, 255].repeat(4));
        let second = png(2, 2, &[0u8, 255, 0, 255].repeat(4));
        let mut payload = first.clone();
        payload.extend_from_slice(&second);
        let mut request = plan(vec![(first.len(), 100), (second.len(), 150)], 2, 2);
        request.payload_length = payload.len();

        let encoded = encode_animation(&request, &payload).unwrap();

        assert_eq!(&encoded.bytes[..4], b"RIFF");
        assert_eq!(&encoded.bytes[8..12], b"WEBP");
        assert_eq!(encoded.frames, 2);
        assert_eq!((encoded.width, encoded.height), (2, 2));
    }

    #[test]
    fn rejects_a_frame_with_the_wrong_size() {
        let first = png(2, 2, &[255u8, 0, 0, 255].repeat(4));
        let second = png(1, 1, &[0u8, 255, 0, 255]);
        let mut payload = first.clone();
        payload.extend_from_slice(&second);
        let mut request = plan(vec![(first.len(), 100), (second.len(), 100)], 2, 2);
        request.payload_length = payload.len();

        assert!(matches!(
            encode_animation(&request, &payload),
            Err(EncodeError::Decode(_))
        ));
    }

    #[test]
    fn validates_the_wire_request_before_encoding() {
        let request = EncodeRequest {
            id: 1,
            op: "encode".into(),
            protocol: PROTOCOL_VERSION,
            payload_length: 4,
            frames: vec![FrameSpec {
                bytes: 4,
                delay_ms: 100,
            }],
            quality: 50.0,
            loop_count: 0,
            width: 2,
            height: 2,
        };

        assert!(request.validate().is_ok());
    }
}
