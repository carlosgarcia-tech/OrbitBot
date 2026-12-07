//! One-shot stdio synthesizer for the OrbitBot TTS sidecar.
//!
//! Node writes the normalized text to stdin and reads MP3 bytes from stdout.
//! Logs and errors go to stderr so stdout stays binary-only. A fresh process
//! per request avoids the stale WebSocket state that breaks a reused Rust
//! connection on the second chunk.

#![deny(unsafe_op_in_unsafe_fn)]

use std::io::{self, Read, Write};
use std::process::ExitCode;

use edge_tts_rust::{Boundary, EdgeTtsClient, SpeakOptions};

/// Voice used when Node does not pass one.
const DEFAULT_VOICE: &str = "es-MX-DaliaNeural";
/// MP3 format; WhatsApp transcodes it to OGG/Opus in Node.
const DEFAULT_FORMAT: &str = "audio-24khz-48kbitrate-mono-mp3";

/// Arguments accepted by the sidecar.
#[derive(Debug, PartialEq, Eq)]
struct Args {
    voice: String,
    format: String,
}

/// Parsed command line: a synthesis request or a human-only command.
#[derive(Debug, PartialEq, Eq)]
enum Parsed {
    Run(Args),
    Help,
    Version,
}

/// Parses the command line without pulling in a CLI dependency.
fn parse_args<I: Iterator<Item = String>>(mut args: I) -> Result<Parsed, String> {
    let mut voice = DEFAULT_VOICE.to_owned();
    let mut format = DEFAULT_FORMAT.to_owned();

    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--help" | "-h" => return Ok(Parsed::Help),
            "--version" | "-V" => return Ok(Parsed::Version),
            "--voice" => {
                voice = args
                    .next()
                    .ok_or_else(|| "--voice requires a value".to_owned())?;
            }
            "--format" => {
                format = args
                    .next()
                    .ok_or_else(|| "--format requires a value".to_owned())?;
            }
            other if other.starts_with("--voice=") => {
                voice = other["--voice=".len()..].to_owned();
            }
            other if other.starts_with("--format=") => {
                format = other["--format=".len()..].to_owned();
            }
            other => return Err(format!("unknown argument: {other}")),
        }
    }

    if voice.trim().is_empty() {
        return Err("voice cannot be empty".to_owned());
    }
    if format.trim().is_empty() {
        return Err("format cannot be empty".to_owned());
    }

    Ok(Parsed::Run(Args { voice, format }))
}

/// Reads the text from stdin and writes the synthesized MP3 to stdout.
async fn synthesize(args: Args) -> Result<(), String> {
    let mut text = String::new();
    io::stdin()
        .read_to_string(&mut text)
        .map_err(|error| format!("could not read stdin: {error}"))?;
    let text = text.trim();
    if text.is_empty() {
        return Err("empty text on stdin".to_owned());
    }

    let client = EdgeTtsClient::new().map_err(|error| format!("connect: {error}"))?;
    let options = SpeakOptions {
        voice: args.voice,
        boundary: Boundary::Sentence,
        output_format: args.format,
        ..SpeakOptions::default()
    };
    let result = client
        .synthesize(text, options)
        .await
        .map_err(|error| format!("synthesis: {error}"))?;

    if result.audio.is_empty() {
        return Err("edge returned no audio".to_owned());
    }

    let mut stdout = io::stdout();
    stdout
        .write_all(&result.audio)
        .map_err(|error| format!("could not write stdout: {error}"))?;
    stdout
        .flush()
        .map_err(|error| format!("could not flush stdout: {error}"))
}

/// Prints the usage summary.
fn print_help() {
    println!(
        "orbit-tts - Edge neural TTS for OrbitBot\n\n\
         USAGE:\n    \
         orbit-tts [--voice <voice>] [--format <format>]\n\n\
         Reads UTF-8 text from stdin and writes MP3 bytes to stdout.\n\
         Logs and errors go to stderr.\n\n\
         OPTIONS:\n    \
         --voice <voice>    Edge voice short name (default: {DEFAULT_VOICE})\n    \
         --format <format>  Edge output format (default: {DEFAULT_FORMAT})\n    \
         -h, --help         Print this help\n    \
         -V, --version      Print the version"
    );
}

#[tokio::main]
async fn main() -> ExitCode {
    let parsed = match parse_args(std::env::args().skip(1)) {
        Ok(parsed) => parsed,
        Err(error) => {
            eprintln!("orbit-tts: {error}");
            return ExitCode::from(2);
        }
    };

    match parsed {
        Parsed::Help => {
            print_help();
            ExitCode::SUCCESS
        }
        Parsed::Version => {
            println!("orbit-tts {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Parsed::Run(args) => match synthesize(args).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("orbit-tts: {error}");
                ExitCode::FAILURE
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> std::vec::IntoIter<String> {
        values
            .iter()
            .map(|value| (*value).to_owned())
            .collect::<Vec<_>>()
            .into_iter()
    }

    #[test]
    fn defaults_to_spanish_and_mp3() {
        assert_eq!(
            parse_args(args(&[])),
            Ok(Parsed::Run(Args {
                voice: DEFAULT_VOICE.to_owned(),
                format: DEFAULT_FORMAT.to_owned(),
            }))
        );
    }

    #[test]
    fn accepts_separate_and_equals_values() {
        assert_eq!(
            parse_args(args(&["--voice", "en-US-AvaMultilingualNeural"])),
            Ok(Parsed::Run(Args {
                voice: "en-US-AvaMultilingualNeural".to_owned(),
                format: DEFAULT_FORMAT.to_owned(),
            }))
        );
        assert_eq!(
            parse_args(args(&[
                "--voice=es-ES-AlvaroNeural",
                "--format=audio-24khz-48kbitrate-mono-mp3"
            ])),
            Ok(Parsed::Run(Args {
                voice: "es-ES-AlvaroNeural".to_owned(),
                format: "audio-24khz-48kbitrate-mono-mp3".to_owned(),
            }))
        );
    }

    #[test]
    fn recognizes_human_commands() {
        assert_eq!(parse_args(args(&["--help"])), Ok(Parsed::Help));
        assert_eq!(parse_args(args(&["-V"])), Ok(Parsed::Version));
    }

    #[test]
    fn rejects_unknown_or_incomplete_arguments() {
        assert!(parse_args(args(&["--nope"])).is_err());
        assert!(parse_args(args(&["--voice"])).is_err());
        assert!(parse_args(args(&["--format"])).is_err());
        assert!(parse_args(args(&["--voice="])).is_err());
    }
}
