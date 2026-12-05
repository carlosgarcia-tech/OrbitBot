//! stdio server for the OrbitBot sticker sidecar.
//!
//! The process is long-lived: Node spawns it once, sends a `hello`, and then
//! serializes `encode` requests over stdin/stdout. Logs go to stderr so stdout
//! stays protocol-only.

#![deny(unsafe_op_in_unsafe_fn)]

mod server;

use std::io;
use std::process::ExitCode;

use server::run_stdio;

/// Entry point. `--stdio` is required; `--help` and `--version` are for humans.
fn main() -> ExitCode {
    let mut stdio = false;
    for argument in std::env::args().skip(1) {
        match argument.as_str() {
            "--stdio" => stdio = true,
            "--version" | "-V" => {
                println!("orbit-sticker {}", env!("CARGO_PKG_VERSION"));
                return ExitCode::SUCCESS;
            }
            "--help" | "-h" => {
                print_help();
                return ExitCode::SUCCESS;
            }
            other => {
                eprintln!("orbit-sticker: unknown argument {other}");
                return ExitCode::from(2);
            }
        }
    }

    if !stdio {
        eprintln!("orbit-sticker: use --stdio; the sidecar is not a standalone CLI");
        return ExitCode::from(2);
    }

    match run_stdio(io::stdin().lock(), io::stdout().lock()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("orbit-sticker: {error}");
            ExitCode::FAILURE
        }
    }
}

/// Prints the two supported flags.
fn print_help() {
    println!(
        "orbit-sticker {}\n\nUSAGE:\n    orbit-sticker --stdio\n\n\
         The sidecar speaks length-prefixed JSON messages on stdin/stdout.\n\
         See docs/STICKER_SIDECAR.md in the OrbitBot repository.",
        env!("CARGO_PKG_VERSION")
    );
}
