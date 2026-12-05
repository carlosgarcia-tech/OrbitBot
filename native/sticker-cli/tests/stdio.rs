//! End-to-end test of the sidecar over its real stdio pipes.

use std::io::{Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use serde_json::{json, Value};

/// Spawns the compiled binary and returns the process plus its pipes.
fn spawn() -> (Child, ChildStdin, ChildStdout) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_orbit-sticker"))
        .arg("--stdio")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn sidecar");
    let stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    (child, stdin, stdout)
}

/// Writes one framed message.
fn write_frame(stdin: &mut ChildStdin, header: &Value, payload: &[u8]) {
    let json = serde_json::to_vec(header).unwrap();
    stdin.write_all(&(json.len() as u32).to_be_bytes()).unwrap();
    stdin.write_all(&json).unwrap();
    stdin.write_all(payload).unwrap();
    stdin.flush().unwrap();
}

/// Reads one framed message.
fn read_frame(stdout: &mut ChildStdout) -> (Value, Vec<u8>) {
    let mut length = [0u8; 4];
    stdout.read_exact(&mut length).unwrap();
    let mut header = vec![0u8; u32::from_be_bytes(length) as usize];
    stdout.read_exact(&mut header).unwrap();
    let value: Value = serde_json::from_slice(&header).unwrap();
    let payload_length = value["payloadLength"].as_u64().unwrap_or(0) as usize;
    let mut payload = vec![0u8; payload_length];
    stdout.read_exact(&mut payload).unwrap();
    (value, payload)
}

/// Builds a tiny RGBA PNG.
fn png(color: [u8; 4]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, 2, 2);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&color.repeat(4)).unwrap();
    }
    out
}

#[test]
fn handshake_ping_and_shutdown() {
    let (mut child, mut stdin, mut stdout) = spawn();

    write_frame(
        &mut stdin,
        &json!({"id": 1, "op": "hello", "protocol": 1, "payloadLength": 0}),
        &[],
    );
    let (hello, payload) = read_frame(&mut stdout);
    assert_eq!(hello["ok"], true);
    assert!(payload.is_empty());
    assert!(hello["server"]
        .as_str()
        .unwrap()
        .starts_with("orbit-sticker/"));

    write_frame(
        &mut stdin,
        &json!({"id": 2, "op": "ping", "protocol": 1, "payloadLength": 0}),
        &[],
    );
    let (pong, _) = read_frame(&mut stdout);
    assert_eq!(pong["ok"], true);

    write_frame(
        &mut stdin,
        &json!({"id": 3, "op": "shutdown", "protocol": 1, "payloadLength": 0}),
        &[],
    );
    let (bye, _) = read_frame(&mut stdout);
    assert_eq!(bye["ok"], true);
    assert!(child.wait().unwrap().success());
}

#[test]
fn encodes_an_animation_over_stdio() {
    let (mut child, mut stdin, mut stdout) = spawn();
    let first = png([255, 0, 0, 255]);
    let second = png([0, 255, 0, 255]);
    let mut payload = first.clone();
    payload.extend_from_slice(&second);

    write_frame(
        &mut stdin,
        &json!({
            "id": 42,
            "op": "encode",
            "protocol": 1,
            "payloadLength": payload.len(),
            "frames": [
                {"bytes": first.len(), "delayMs": 100},
                {"bytes": second.len(), "delayMs": 150}
            ],
            "quality": 75,
            "loop": 0,
            "width": 2,
            "height": 2
        }),
        &payload,
    );
    let (response, webp) = read_frame(&mut stdout);

    assert_eq!(response["ok"], true, "{response}");
    assert_eq!(response["meta"]["frames"], 2);
    assert_eq!(&webp[..4], b"RIFF");
    assert_eq!(&webp[8..12], b"WEBP");

    write_frame(
        &mut stdin,
        &json!({"id": 43, "op": "shutdown", "protocol": 1, "payloadLength": 0}),
        &[],
    );
    assert!(child.wait().unwrap().success());
}

#[test]
fn rejects_too_many_frames_without_reading_a_payload() {
    let (mut child, mut stdin, mut stdout) = spawn();
    let frames: Vec<Value> = (0..1_001)
        .map(|_| json!({"bytes": 1, "delayMs": 10}))
        .collect();

    write_frame(
        &mut stdin,
        &json!({
            "id": 7,
            "op": "encode",
            "protocol": 1,
            "payloadLength": 0,
            "frames": frames,
            "quality": 75,
            "loop": 0,
            "width": 2,
            "height": 2
        }),
        &[],
    );
    let (response, _) = read_frame(&mut stdout);
    assert_eq!(response["ok"], false);
    assert_eq!(response["code"], "E_LIMIT_FRAMES");

    write_frame(
        &mut stdin,
        &json!({"id": 8, "op": "shutdown", "protocol": 1, "payloadLength": 0}),
        &[],
    );
    assert!(child.wait().unwrap().success());
}

#[test]
fn answers_malformed_json_and_closes() {
    let (mut child, mut stdin, mut stdout) = spawn();
    stdin.write_all(&1u32.to_be_bytes()).unwrap();
    stdin.write_all(b"{").unwrap();
    stdin.flush().unwrap();

    let (response, _) = read_frame(&mut stdout);
    assert_eq!(response["ok"], false);
    assert_eq!(response["code"], "E_PROTOCOL");
    child.wait().unwrap();
}
