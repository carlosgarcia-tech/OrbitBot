/**
 * rustTtsEngine.ts
 *
 * Rust synthesis backend. The `orbit-tts` sidecar is a one-shot process: the
 * engine writes the text to stdin and reads MP3 bytes from stdout. Using a
 * fresh process per request avoids the stale WebSocket state that made a
 * long-lived Rust client fail on the second chunk, while the crate itself
 * still splits long text and reconnects internally.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import { spawn as defaultSpawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { existsSync } from 'fs';
import { dirname, isAbsolute, resolve } from 'path';
import { fileURLToPath } from 'url';
import { env } from '@/config/env.js';
import type { TtsMp3Engine } from './ttsEngine.js';

/** Output format requested from Edge; WhatsApp transcodes it to Opus later. */
export const RUST_TTS_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
/** A single request must not hang the command forever. */
const DEFAULT_TIMEOUT_MS = 120000;
/** Keep only the tail of stderr; the sidecar logs one line per failure. */
const STDERR_TAIL = 2000;

/** Failure raised by the Rust backend, with a stable code for logs. */
export class TtsSidecarError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'TtsSidecarError';
    this.code = code;
  }
}

/** Injectable spawn, so tests can run the protocol without a real binary. */
export type TtsSidecarSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/** Tuning knobs; production uses the defaults. */
export interface RustTtsEngineOptions {
  /** Explicit binary path; auto-discovery otherwise. */
  binaryPath?: string;
  /** Process factory used by tests. */
  spawn?: TtsSidecarSpawn;
  /** Hard timeout for one synthesis. */
  timeoutMs?: number;
}

/**
 * Finds the `orbit-tts` binary.
 *
 * `TTS_SIDECAR_PATH` wins; otherwise the development build and the packaged
 * `bin/` names are tried from both the working directory and the repository
 * root.
 *
 * @returns Absolute path, or null when no candidate exists.
 */
export function findTtsSidecarBinary(): string | null {
  const moduleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const roots = [process.cwd(), moduleRoot];
  const candidates = [
    env.TTS_SIDECAR_PATH,
    'native/target/release/orbit-tts',
    'native/target/debug/orbit-tts',
    'bin/orbit-tts',
    `bin/orbit-tts-${process.platform}-${process.arch}`,
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (isAbsolute(candidate) && existsSync(candidate)) return candidate;
    for (const root of roots) {
      const path = resolve(root, candidate);
      if (existsSync(path)) return path;
    }
  }
  return null;
}

/** Rust TTS backend. */
export class RustTtsEngine implements TtsMp3Engine {
  private readonly binaryPath?: string;
  private readonly spawn: TtsSidecarSpawn;
  private readonly timeoutMs: number;

  constructor(options: RustTtsEngineOptions = {}) {
    this.binaryPath = options.binaryPath;
    this.spawn = options.spawn ?? (defaultSpawn as TtsSidecarSpawn);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Synthesizes text with the Rust sidecar.
   *
   * @param voice Edge voice short name.
   * @param text Text to read.
   * @returns MP3 bytes.
   * @throws {@link TtsSidecarError} when the binary is missing, times out or
   *   exits without audio.
   */
  async synthesize(voice: string, text: string): Promise<Buffer> {
    const path = this.binaryPath ?? findTtsSidecarBinary();
    if (!path) {
      throw new TtsSidecarError(
        'E_UNAVAILABLE',
        'orbit-tts not found; build it with `cargo build --release --manifest-path native/Cargo.toml`',
      );
    }
    return await this.run(path, voice, text);
  }

  /** Spawns one sidecar process and collects its MP3 stdout. */
  private run(path: string, voice: string, text: string): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = this.spawn(path, ['--voice', voice, '--format', RUST_TTS_FORMAT], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (error) {
        reject(new TtsSidecarError('E_SPAWN', `could not spawn ${path}: ${errorMessage(error)}`));
        return;
      }

      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let settled = false;

      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        action();
      };

      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(() =>
          reject(
            new TtsSidecarError('E_TIMEOUT', `orbit-tts did not answer in ${this.timeoutMs}ms`),
          ),
        );
      }, this.timeoutMs);
      timer.unref();

      child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk));

      child.on('error', error => {
        finish(() => reject(new TtsSidecarError('E_SPAWN', `orbit-tts failed: ${error.message}`)));
      });

      child.on('close', code => {
        const audio = Buffer.concat(stdout);
        const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-STDERR_TAIL);
        if (code === 0 && audio.length > 0) {
          finish(() => resolve(audio));
          return;
        }
        finish(() =>
          reject(
            new TtsSidecarError(
              'E_SYNTH',
              detail || `orbit-tts exited with code ${String(code ?? 'unknown')} and no audio`,
            ),
          ),
        );
      });

      child.stdin?.on('error', error => {
        finish(() => reject(new TtsSidecarError('E_STDIN', `orbit-tts stdin: ${error.message}`)));
      });
      child.stdin?.end(text, 'utf8');
    });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
