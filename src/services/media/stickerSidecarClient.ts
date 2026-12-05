/**
 * stickerSidecarClient.ts
 *
 * Node side of the Rust sticker sidecar.
 *
 * The sidecar is a long-lived child process that receives length-prefixed
 * JSON headers plus PNG frames over stdin and answers with an encoded WebP.
 * This client owns discovery, the handshake, request serialization, timeouts
 * and the restart budget; it never decides which engine the pipeline uses.
 *
 * Every failure carries a stable wire code and a `fatal` flag. Fatal failures
 * (spawn, handshake, crash, protocol, timeout) disable the sidecar for a
 * cooldown; per-request failures (limits, encoder errors) only fall back for
 * that request.
 *
 * @author **Carlos G**
 * @created 2026-12-05
 */

import { spawn as defaultSpawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { existsSync } from 'fs';
import { dirname, isAbsolute, resolve } from 'path';
import { fileURLToPath } from 'url';
import { env } from '@/config/env.js';
import { logger } from '@/utils/logger.js';

/** Protocol version understood by this client. */
export const SIDECAR_PROTOCOL_VERSION = 1;
/** Largest JSON header accepted from the sidecar. */
export const SIDECAR_MAX_HEADER_BYTES = 64 * 1024;
/** Largest WebP payload accepted from the sidecar. */
export const SIDECAR_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** Wire limits mirrored from `native/sticker-core/src/protocol.rs`. */
const MAX_FRAMES = 1_000;
const MAX_FRAME_DIMENSION = 1_024;
const MAX_PIXELS_PER_FRAME = 1_048_576;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_DELAY_MS = 60_000;
const MAX_TOTAL_DELAY_MS = 600_000;
/** Codes that only invalidate the current request. */
const REQUEST_CODES = new Set([
  'E_LIMIT_FRAMES',
  'E_LIMIT_PIXELS',
  'E_LIMIT_BYTES',
  'E_ENCODE',
  'E_DECODE',
  'E_UNSUPPORTED',
]);

/** One PNG frame and how long it stays on screen. */
export interface StickerFrame {
  data: Buffer;
  delayMs: number;
}

/** Input accepted by {@link StickerSidecarClient.encode}. */
export interface StickerEncodeRequest {
  frames: StickerFrame[];
  /** WebP quality, 0-100. */
  quality: number;
  /** 0 for infinite loop. */
  loop?: number;
  width: number;
  height: number;
}

/** Handshake result kept for the panel. */
export interface StickerSidecarInfo {
  path: string;
  server: string;
  version: string;
  capabilities: string[];
}

/** A sidecar failure with its wire code and whether Rust must be disabled. */
export class StickerSidecarError extends Error {
  readonly code: string;
  readonly fatal: boolean;

  constructor(code: string, message: string, fatal: boolean) {
    super(message);
    this.name = 'StickerSidecarError';
    this.code = code;
    this.fatal = fatal;
  }
}

/** Injectable spawn, so tests can run the protocol without a real binary. */
export type StickerSidecarSpawn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/** Client tuning; production uses the defaults. */
export interface StickerSidecarOptions {
  binaryPath?: string;
  spawn?: StickerSidecarSpawn;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxRestartsPerHour?: number;
  cooldownMs?: number;
  now?: () => number;
}

interface SidecarResponse {
  id: number;
  ok: boolean;
  code?: string;
  message?: string;
  payloadLength?: number;
  server?: string;
  capabilities?: string[];
}

interface SidecarReply {
  header: SidecarResponse;
  payload: Buffer;
}

interface PendingRequest {
  resolve: (reply: SidecarReply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

const DEFAULT_HANDSHAKE_TIMEOUT_MS = 2_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESTARTS = 3;
const DEFAULT_COOLDOWN_MS = 5 * 60_000;
const RESTART_WINDOW_MS = 60 * 60_000;

/**
 * Finds the sidecar binary.
 *
 * `STICKER_SIDECAR_PATH` wins; otherwise the development build and the
 * packaged `bin/` names are tried from both the working directory and the
 * repository root.
 *
 * @returns Absolute path, or null when no candidate exists.
 */
export function findStickerSidecarBinary(): string | null {
  const moduleRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const roots = [process.cwd(), moduleRoot];
  const candidates = [
    env.STICKER_SIDECAR_PATH,
    'native/target/release/orbit-sticker',
    'native/target/debug/orbit-sticker',
    'bin/orbit-sticker',
    `bin/orbit-sticker-${process.platform}-${process.arch}`,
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

/** Long-lived client for one sidecar process. */
export class StickerSidecarClient {
  private readonly options: Required<Omit<StickerSidecarOptions, 'binaryPath'>> & {
    binaryPath?: string;
  };
  private child?: ChildProcess;
  private info?: StickerSidecarInfo;
  private starting?: Promise<StickerSidecarInfo>;
  private stdoutBuffer: Buffer = Buffer.alloc(0);
  private stderrTail = '';
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private queue: Promise<unknown> = Promise.resolve();
  private restarts: number[] = [];
  private disabledUntil = 0;
  private lastError?: string;

  constructor(options: StickerSidecarOptions = {}) {
    this.options = {
      spawn: options.spawn ?? (defaultSpawn as StickerSidecarSpawn),
      handshakeTimeoutMs: options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      maxRestartsPerHour: options.maxRestartsPerHour ?? DEFAULT_MAX_RESTARTS,
      cooldownMs: options.cooldownMs ?? DEFAULT_COOLDOWN_MS,
      now: options.now ?? Date.now,
      binaryPath: options.binaryPath,
    };
  }

  /** Whether a handshake succeeded and the child is still alive. */
  isAvailable(): boolean {
    return Boolean(this.info && this.child && !this.child.killed);
  }

  /** Last handshake result, or null before the first successful probe. */
  status(): {
    available: boolean;
    path?: string;
    server?: string;
    lastError?: string;
    disabledUntil?: number;
  } {
    return {
      available: this.isAvailable(),
      path: this.info?.path,
      server: this.info?.server,
      lastError: this.lastError,
      disabledUntil: this.disabledUntil || undefined,
    };
  }

  /**
   * Starts the sidecar and performs the handshake.
   *
   * @returns The advertised server build and capabilities.
   * @throws {@link StickerSidecarError} when the binary is missing, the child
   *   exits, or the handshake does not arrive in time.
   */
  async probe(): Promise<StickerSidecarInfo> {
    return this.ensureStarted();
  }

  /**
   * Encodes one animation. Requests are serialized: the sidecar handles one
   * encode at a time by contract.
   *
   * @param request Frames and encoder settings.
   * @returns The encoded WebP bytes.
   * @throws {@link StickerSidecarError} on any protocol or encoder failure.
   */
  encode(request: StickerEncodeRequest): Promise<Buffer> {
    const run = this.queue.then(async () => {
      validateRequest(request);
      return this.sendEncode(request);
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Stops the child; a later `probe()` starts a fresh one. */
  close(): void {
    this.stopChild();
  }

  private async ensureStarted(): Promise<StickerSidecarInfo> {
    if (this.info && this.child && !this.child.killed) return this.info;
    if (this.starting) return this.starting;
    if (this.options.now() < this.disabledUntil) {
      throw this.fatal('E_COOLDOWN', 'sidecar is cooling down after repeated failures');
    }
    this.starting = this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async start(): Promise<StickerSidecarInfo> {
    const path = this.options.binaryPath ?? findStickerSidecarBinary();
    if (!path) {
      throw this.fatal(
        'E_UNAVAILABLE',
        'sidecar binary not found; build it with `cargo build --release --manifest-path native/Cargo.toml`',
      );
    }

    let child: ChildProcess;
    try {
      child = this.options.spawn(path, ['--stdio'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      throw this.fatal('E_CRASH', `could not spawn ${path}: ${errorMessage(error)}`);
    }

    this.child = child;
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrTail = '';
    this.attach(child);

    try {
      const reply = await this.request(
        {
          id: this.nextId++,
          op: 'hello',
          protocol: SIDECAR_PROTOCOL_VERSION,
          client: 'orbitbot',
          capabilities: ['webp-anim'],
        },
        Buffer.alloc(0),
        this.options.handshakeTimeoutMs,
      );
      const server =
        typeof reply.header.server === 'string' ? reply.header.server : 'orbit-sticker/unknown';
      const [, version = '0.0.0'] = server.split('/');
      this.info = {
        path,
        server,
        version,
        capabilities: Array.isArray(reply.header.capabilities) ? reply.header.capabilities : [],
      };
      this.lastError = undefined;
      return this.info;
    } catch (error) {
      this.stopChild();
      // A timeout already spent its restart inside `request`; recording it
      // again would halve the budget for handshakes.
      if (!(error instanceof StickerSidecarError && error.code === 'E_TIMEOUT')) {
        this.recordRestart();
      }
      throw error instanceof StickerSidecarError
        ? error
        : this.fatal('E_CRASH', errorMessage(error));
    }
  }

  private attach(child: ChildProcess): void {
    // Every handler ignores events from a child that was already replaced.
    // A killed child can emit `exit` after the next one is up, and without
    // this guard it would clear the new handshake and reject its requests.
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.child !== child) return;
      this.onData(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = `${this.stderrTail}${chunk.toString('utf8')}`.slice(-2_000);
    });
    // Writing to a dead child fails asynchronously with EPIPE; without a
    // listener that error event would take the whole Node process down.
    child.stdin?.on('error', (error: Error) => {
      if (this.child !== child) return;
      this.lastError = `sidecar stdin error: ${error.message}`;
      this.failAll(this.fatal('E_CRASH', `sidecar stdin error: ${error.message}`));
      this.stopChild();
    });
    child.on('error', (error: Error) => {
      if (this.child !== child) return;
      this.lastError = error.message;
      this.failAll(this.fatal('E_CRASH', `sidecar error: ${error.message}`));
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.info = undefined;
      this.child = undefined;
      const detail = signal ?? String(code ?? 'unknown');
      const stderr = this.stderrTail.trim();
      const message = stderr
        ? `sidecar exited (${detail}): ${stderr}`
        : `sidecar exited (${detail})`;
      this.lastError = message;
      this.failAll(this.fatal('E_CRASH', message));
    });
  }

  private async sendEncode(request: StickerEncodeRequest): Promise<Buffer> {
    await this.ensureStarted();
    const id = this.nextId++;
    const payload = Buffer.concat(request.frames.map(frame => frame.data));
    const header = {
      id,
      op: 'encode',
      protocol: SIDECAR_PROTOCOL_VERSION,
      payloadLength: payload.length,
      frames: request.frames.map(frame => ({
        bytes: frame.data.length,
        delayMs: frame.delayMs,
      })),
      quality: request.quality,
      loop: request.loop ?? 0,
      width: request.width,
      height: request.height,
    };

    const reply = await this.request(header, payload, this.options.requestTimeoutMs);
    if (!reply.header.ok) {
      const code = reply.header.code ?? 'E_PROTOCOL';
      throw new StickerSidecarError(
        code,
        reply.header.message ?? `sidecar rejected the request with ${code}`,
        !REQUEST_CODES.has(code),
      );
    }
    if (reply.payload.length === 0) {
      throw new StickerSidecarError('E_ENCODE', 'sidecar returned an empty payload', false);
    }
    return reply.payload;
  }

  private request(
    header: Record<string, unknown> & { id: number },
    payload: Buffer,
    timeoutMs = this.options.requestTimeoutMs,
  ): Promise<SidecarReply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(header.id);
        const error = this.fatal('E_TIMEOUT', `sidecar did not answer in ${timeoutMs}ms`);
        this.lastError = error.message;
        this.stopChild();
        this.recordRestart();
        reject(error);
      }, timeoutMs);
      timer.unref();

      this.pending.set(header.id, { resolve, reject, timer });

      try {
        this.writeFrame(header, payload);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(header.id);
        reject(this.fatal('E_CRASH', `could not write to the sidecar: ${errorMessage(error)}`));
      }
    });
  }

  private writeFrame(header: Record<string, unknown>, payload: Buffer): void {
    const json = Buffer.from(JSON.stringify(header), 'utf8');
    if (json.length > SIDECAR_MAX_HEADER_BYTES) {
      throw new Error('request header exceeds the 64 KiB cap');
    }
    const child = this.child;
    if (!child?.stdin?.writable) throw new Error('sidecar stdin is closed');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length, 0);
    child.stdin.write(length);
    child.stdin.write(json);
    if (payload.length > 0) child.stdin.write(payload);
  }

  private onData(chunk: Buffer): void {
    this.stdoutBuffer =
      this.stdoutBuffer.length === 0 ? chunk : Buffer.concat([this.stdoutBuffer, chunk]);

    while (this.stdoutBuffer.length >= 4) {
      const headerLength = this.stdoutBuffer.readUInt32BE(0);
      if (headerLength === 0 || headerLength > SIDECAR_MAX_HEADER_BYTES) {
        this.failAll(
          this.fatal('E_PROTOCOL', `sidecar sent an invalid header length (${headerLength})`),
        );
        this.stopChild();
        return;
      }
      if (this.stdoutBuffer.length < 4 + headerLength) return;

      let header: SidecarResponse;
      try {
        const parsed: unknown = JSON.parse(
          this.stdoutBuffer.subarray(4, 4 + headerLength).toString('utf8'),
        );
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('header is not a JSON object');
        }
        header = parsed as SidecarResponse;
      } catch (error) {
        this.failAll(this.fatal('E_PROTOCOL', `unparsable sidecar header: ${errorMessage(error)}`));
        this.stopChild();
        return;
      }

      if (typeof header.id !== 'number' || !Number.isInteger(header.id)) {
        this.failAll(this.fatal('E_PROTOCOL', 'sidecar response has no integer id'));
        this.stopChild();
        return;
      }
      const payloadLength = header.payloadLength ?? 0;
      if (
        !Number.isInteger(payloadLength) ||
        payloadLength < 0 ||
        payloadLength > SIDECAR_MAX_OUTPUT_BYTES
      ) {
        this.failAll(this.fatal('E_PROTOCOL', `sidecar announced ${payloadLength} output bytes`));
        this.stopChild();
        return;
      }
      const total = 4 + headerLength + payloadLength;
      if (this.stdoutBuffer.length < total) return;

      const payload = Buffer.from(this.stdoutBuffer.subarray(4 + headerLength, total));
      this.stdoutBuffer = this.stdoutBuffer.subarray(total);
      this.deliver(header, payload);
    }
  }

  private deliver(header: SidecarResponse, payload: Buffer): void {
    const pending = this.pending.get(header.id);
    if (!pending) {
      logger.debug(`[sticker-sidecar] response for unknown id ${header.id}`);
      return;
    }
    this.pending.delete(header.id);
    clearTimeout(pending.timer);
    pending.resolve({ header, payload });
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }

  private stopChild(): void {
    this.info = undefined;
    this.stdoutBuffer = Buffer.alloc(0);
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    // Anything still waiting belongs to this child. Reject it now instead of
    // leaving it to its timeout; late events from this child are ignored.
    this.failAll(new StickerSidecarError('E_CRASH', 'sidecar was stopped', true));
    try {
      child.stdin?.end();
      child.kill('SIGKILL');
    } catch {
      // The process is already gone; nothing to clean up.
    }
  }

  private recordRestart(): void {
    const now = this.options.now();
    this.restarts = this.restarts.filter(at => now - at < RESTART_WINDOW_MS);
    this.restarts.push(now);
    if (this.restarts.length >= this.options.maxRestartsPerHour) {
      this.disabledUntil = now + this.options.cooldownMs;
    }
  }

  private fatal(code: string, message: string): StickerSidecarError {
    this.lastError = message;
    return new StickerSidecarError(code, message, true);
  }
}

/** Rejects requests the sidecar would reject anyway, before spawning it. */
function validateRequest(request: StickerEncodeRequest): void {
  const limit = (code: string, message: string): StickerSidecarError =>
    new StickerSidecarError(code, message, false);
  const invalid = (message: string): StickerSidecarError =>
    new StickerSidecarError('E_PROTOCOL', message, false);

  if (request.frames.length === 0) {
    throw limit('E_LIMIT_FRAMES', 'at least one frame is required');
  }
  if (request.frames.length > MAX_FRAMES) {
    throw limit('E_LIMIT_FRAMES', `${request.frames.length} frames exceed ${MAX_FRAMES}`);
  }
  if (request.width <= 0 || request.height <= 0) {
    throw invalid('width and height must be positive');
  }
  if (request.width > MAX_FRAME_DIMENSION || request.height > MAX_FRAME_DIMENSION) {
    throw limit(
      'E_LIMIT_PIXELS',
      `${request.width}x${request.height} exceeds the ${MAX_FRAME_DIMENSION}px side`,
    );
  }
  if (request.width * request.height > MAX_PIXELS_PER_FRAME) {
    throw limit('E_LIMIT_PIXELS', `${request.width * request.height} pixels exceed the cap`);
  }
  if (!(request.quality >= 0 && request.quality <= 100) || !Number.isFinite(request.quality)) {
    throw invalid('quality must be between 0 and 100');
  }
  if (request.loop !== undefined && (!Number.isInteger(request.loop) || request.loop < 0)) {
    throw invalid('loop must be zero or a positive integer');
  }

  let totalBytes = 0;
  let totalDelay = 0;
  for (const frame of request.frames) {
    if (frame.data.length === 0 || frame.data.length > MAX_FRAME_BYTES) {
      throw limit('E_LIMIT_BYTES', `frame of ${frame.data.length} bytes exceeds the cap`);
    }
    if (!Number.isInteger(frame.delayMs) || frame.delayMs <= 0 || frame.delayMs > MAX_DELAY_MS) {
      throw invalid(`delay of ${frame.delayMs} ms is outside 1..=${MAX_DELAY_MS}`);
    }
    totalBytes += frame.data.length;
    totalDelay += frame.delayMs;
  }
  if (totalBytes > MAX_INPUT_BYTES) {
    throw limit('E_LIMIT_BYTES', `${totalBytes} payload bytes exceed ${MAX_INPUT_BYTES}`);
  }
  if (totalDelay > MAX_TOTAL_DELAY_MS) {
    throw invalid(`total delay exceeds ${MAX_TOTAL_DELAY_MS} ms`);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Process-wide client shared by every StickerService instance. */
export const stickerSidecar = new StickerSidecarClient();
