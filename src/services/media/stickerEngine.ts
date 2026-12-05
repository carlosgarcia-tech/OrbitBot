/**
 * stickerEngine.ts
 *
 * Selects the sticker encoder backend from `STICKER_ENGINE`.
 *
 * The Rust sidecar does not exist yet, so `rust` always resolves to the
 * TypeScript pipeline for now. The resolver keeps the request, the active
 * engine and the fallback reason in one place, so the week 5 sidecar can plug
 * into `rustAvailable` without changing the callers or the panel payload.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { env } from '@/config/env.js';
import { logger } from '@/utils/logger.js';
import type { StickerEngineId } from './stickerMetrics.js';

/** Why the requested backend is not the active one. */
export type StickerEngineFallbackReason = 'rust-not-available' | 'invalid-value';

/** Resolved engine selection, including the fallback decision. */
export interface StickerEngineStatus {
  /** Value the operator asked for. */
  requested: StickerEngineId;
  /** Backend that will actually encode. */
  active: StickerEngineId;
  /** True when `active` differs from `requested`. */
  fallback: boolean;
  reason?: StickerEngineFallbackReason;
}

export interface ResolveStickerEngineOptions {
  /** Set by the week 5 sidecar probe; false keeps the TS path. */
  rustAvailable?: boolean;
}

/**
 * Normalises `STICKER_ENGINE` and falls back to TypeScript.
 *
 * @param requested Raw environment value; unknown values mean TypeScript.
 * @param options Availability probe for the Rust backend.
 */
export function resolveStickerEngine(
  requested: string | undefined,
  options: ResolveStickerEngineOptions = {},
): StickerEngineStatus {
  const normalised = requested?.trim().toLowerCase();
  const rustAvailable = options.rustAvailable ?? isRustStickerEngineAvailable();

  if (normalised === 'rust') {
    return rustAvailable
      ? { requested: 'rust', active: 'rust', fallback: false }
      : { requested: 'rust', active: 'ts', fallback: true, reason: 'rust-not-available' };
  }

  if (normalised !== undefined && normalised !== '' && normalised !== 'ts') {
    return { requested: 'ts', active: 'ts', fallback: true, reason: 'invalid-value' };
  }

  return { requested: 'ts', active: 'ts', fallback: false };
}

/**
 * Whether the Rust sidecar can encode today.
 *
 * Week 5 replaces this with the sidecar handshake result. Keeping it false
 * means `STICKER_ENGINE=rust` is always safe: startup falls back to TS.
 */
export function isRustStickerEngineAvailable(): boolean {
  return false;
}

let cachedStatus: StickerEngineStatus | undefined;

/**
 * Process-wide engine status, cached so the fallback warning is logged once.
 * The panel and the benchmark read the same value.
 */
export function getStickerEngineStatus(): StickerEngineStatus {
  if (!cachedStatus) {
    cachedStatus = resolveStickerEngine(env.STICKER_ENGINE);
    if (cachedStatus.fallback) {
      logger.warn(
        `STICKER_ENGINE=${cachedStatus.requested} no disponible (${cachedStatus.reason}); usando TS`,
      );
    }
  }
  return cachedStatus;
}

/** Clears the cached status; only tests need this. */
export function resetStickerEngineStatus(): void {
  cachedStatus = undefined;
}
