//! CLI contract: `--version`/`--help` work without the network, and an empty
//! stdin fails fast instead of opening a WebSocket.

use std::io::Write;
use std::process::{Command, Stdio};

fn binary() -> &'static str {
    env!("CARGO_BIN_EXE_orbit-tts")
}

#[test]
fn version_prints_the_binary_name() {
    let output = Command::new(binary())
        .arg("--version")
        .output()
        .expect("run orbit-tts --version");

    assert!(output.status.success());
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(
        stdout.starts_with("orbit-tts "),
        "unexpected output: {stdout}"
    );
}

#[test]
fn help_lists_the_voice_option() {
    let output = Command::new(binary())
        .arg("--help")
        .output()
        .expect("run orbit-tts --help");

    assert!(output.status.success());
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("--voice"), "unexpected output: {stdout}");
}

#[test]
fn empty_stdin_fails_without_network() {
    let mut child = Command::new(binary())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn orbit-tts");

    child
        .stdin
        .take()
        .expect("stdin")
        .write_all(b"   \n")
        .expect("write stdin");
    let output = child.wait_with_output().expect("wait for orbit-tts");

    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("empty text"), "unexpected stderr: {stderr}");
}

#[test]
fn unknown_argument_exits_with_code_two() {
    let output = Command::new(binary())
        .arg("--nope")
        .output()
        .expect("run orbit-tts --nope");

    assert_eq!(output.status.code(), Some(2));
}
