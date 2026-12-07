/**
 * fallbackTtsEngine.ts
 *
 * Wraps the optional Rust backend with the TypeScript one. A failure disables
 * Rust for a cooldown, so a missing binary or a broken sidecar costs one
 * failed spawn instead of one per request.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import { logger } from '@/utils/logger.js';
import type { TtsMp3Engine } from './ttsEngine.js';

/** Failure callback, injectable so tests can assert the fallback happened. */
export type TtsFallbackListener = (error: unknown) => void;

/** Tuning knobs; production uses the defaults. */
export interface FallbackTtsEngineOptions {
  /** How long Rust stays disabled after a failure. */
  cooldownMs?: number;
  /** Clock used for the cooldown; tests inject a fake. */
  now?: () => number;
  /** Called once per failure. */
  onFallback?: TtsFallbackListener;
}

const DEFAULT_COOLDOWN_MS = 5 * 60_000;

/** Runs the primary engine and falls back when it fails. */
export class FallbackTtsEngine implements TtsMp3Engine {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly onFallback: TtsFallbackListener;
  private disabledUntil = 0;

  constructor(
    private readonly primary: TtsMp3Engine,
    private readonly fallback: TtsMp3Engine,
    options: FallbackTtsEngineOptions = {},
  ) {
    this.cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
    this.onFallback =
      options.onFallback ??
      (error => logger.warn(`[TTS] motor Rust falló, usando TS: ${errorMessage(error)}`));
  }

  /**
   * Tries the primary engine unless it is cooling down.
   *
   * @param voice Edge voice short name.
   * @param text Text to read.
   * @returns MP3 bytes from whichever engine succeeded.
   * @throws When the fallback engine also fails.
   */
  async synthesize(voice: string, text: string): Promise<Buffer> {
    if (this.now() >= this.disabledUntil) {
      try {
        return await this.primary.synthesize(voice, text);
      } catch (error) {
        this.disabledUntil = this.now() + this.cooldownMs;
        this.onFallback(error);
      }
    }
    return await this.fallback.synthesize(voice, text);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
