/**
 * edgeTtsEngine.ts
 *
 * TypeScript synthesis backend: Microsoft Edge neural TTS through
 * `msedge-tts` (no API key). Long text is split at sentence boundaries and
 * the MP3 frames are concatenated, because Edge drops the final frame when a
 * single request grows too large. The client factory is injectable so tests
 * can exercise chunking, retries and stream failures without touching the
 * network.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import type { Readable } from 'stream';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { logger } from '@/utils/logger.js';
import { DEFAULT_CHUNK_SIZE, splitForTts } from './ttsChunk.js';
import type { TtsMp3Engine } from './ttsEngine.js';
import { escapeXml } from './ttsText.js';

/** Output format requested from Edge; WhatsApp transcodes it to Opus later. */
const FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
/** A stalled synthesis must not leave the command hanging forever. */
const SYNTH_TIMEOUT_MS = 60000;
/** One retry per chunk: a cold Edge connection usually recovers at once. */
const SYNTH_RETRIES = 1;
/** Delay before retrying; a cold Edge connection usually recovers at once. */
const RETRY_DELAY_MS = 750;

/** Minimal surface of `MsEdgeTTS` used by the engine. */
export interface EdgeTtsClientLike {
  setMetadata(voice: string, format: string): Promise<void>;
  toStream(text: string): { audioStream: Readable };
  close(): void;
}

/** Creates an already-configured client for one voice. */
export type EdgeTtsClientFactory = (voice: string) => Promise<EdgeTtsClientLike>;

/** Tuning knobs; production uses the defaults. */
export interface EdgeTtsEngineOptions {
  /** Client factory; tests inject a fake. */
  createClient?: EdgeTtsClientFactory;
  /** Per-request hard timeout. */
  timeoutMs?: number;
  /** Retries per chunk after the first failure. */
  retries?: number;
  /** Delay between attempts. */
  retryDelayMs?: number;
  /** Maximum characters per Edge request. */
  chunkSize?: number;
}

/** Default factory: one Edge connection configured for the voice. */
async function createEdgeClient(voice: string): Promise<EdgeTtsClientLike> {
  const client = new MsEdgeTTS();
  await client.setMetadata(voice, FORMAT);
  return client;
}

/** Edge neural TTS backend. */
export class EdgeTtsEngine implements TtsMp3Engine {
  private readonly createClient: EdgeTtsClientFactory;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly chunkSize: number;

  constructor(options: EdgeTtsEngineOptions = {}) {
    this.createClient = options.createClient ?? createEdgeClient;
    this.timeoutMs = options.timeoutMs ?? SYNTH_TIMEOUT_MS;
    this.retries = options.retries ?? SYNTH_RETRIES;
    this.retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
    this.chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  }

  /**
   * Synthesizes text and returns its MP3 bytes.
   *
   * @param voice Edge voice short name.
   * @param text Text to read; XML is escaped before it reaches the SSML.
   * @returns MP3 bytes, with every chunk concatenated.
   * @throws When every attempt for a chunk fails, times out or yields no audio.
   */
  async synthesize(voice: string, text: string): Promise<Buffer> {
    const chunks = splitForTts(text, this.chunkSize);
    if (chunks.length === 0) throw new Error('Empty TTS text');

    const parts: Buffer[] = [];
    for (const chunk of chunks) {
      parts.push(await this.synthesizeChunk(voice, chunk));
    }
    return Buffer.concat(parts);
  }

  /** Synthesizes one chunk, retrying a failed connection or empty stream. */
  private async synthesizeChunk(voice: string, text: string): Promise<Buffer> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) await delay(this.retryDelayMs);
      let client: EdgeTtsClientLike | undefined;
      try {
        client = await this.createClient(voice);
        return await this.streamOnce(client, text);
      } catch (error) {
        lastError = error;
        logger.debug(
          `[TTS] intento ${attempt + 1}/${this.retries + 1} falló: ${errorMessage(error)}`,
        );
      } finally {
        if (client) this.closeQuietly(client);
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /** Reads one audio stream into a Buffer, enforcing the hard timeout. */
  private streamOnce(client: EdgeTtsClientLike, text: string): Promise<Buffer> {
    const { audioStream } = client.toStream(escapeXml(text));

    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        audioStream.destroy();
        reject(new Error(`TTS timeout tras ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
      audioStream.on('error', error => {
        clearTimeout(timer);
        reject(error);
      });
      audioStream.on('end', () => {
        clearTimeout(timer);
        const audio = Buffer.concat(chunks);
        if (audio.length === 0) reject(new Error('Empty TTS audio'));
        else resolve(audio);
      });
    });
  }

  /** Closing is best-effort: a close failure must not discard valid audio. */
  private closeQuietly(client: EdgeTtsClientLike): void {
    try {
      client.close();
    } catch (error) {
      logger.debug(`[TTS] no se pudo cerrar el cliente Edge: ${errorMessage(error)}`);
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
