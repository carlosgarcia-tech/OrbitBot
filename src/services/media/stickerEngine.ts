/**
 * stickerEngine.ts
 *
 * Selects the sticker encoder backend from `STICKER_ENGINE` and owns the
 * process-wide availability flag for the Rust sidecar.
 *
 * `ts` is the default and the kill switch. `rust` uses the sidecar and falls
 * back to TS when it cannot start. `shadow` keeps the TS output and samples
 * the sidecar in the background for parity data.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { env } from '@/config/env.js';
import { logger } from '@/utils/logger.js';
import type { StickerEngineId } from './stickerMetrics.js';
import { stickerSidecar } from './stickerSidecarClient.js';

/** Value accepted by `STICKER_ENGINE`. */
export type StickerEngineMode = 'ts' | 'rust' | 'shadow';

/** Why the requested backend is not the active one. */
export type StickerEngineFallbackReason = 'rust-not-available' | 'invalid-value';

/** Resolved engine selection, including the fallback decision. */
export interface StickerEngineStatus {
  /** Value the operator asked for. */
  requested: StickerEngineMode;
  /** Backend that produces the user-visible output. */
  active: StickerEngineId;
  /** True when Rust was requested but cannot run. */
  fallback: boolean;
  /** True when the sidecar is sampled in the background. */
  shadow: boolean;
  reason?: StickerEngineFallbackReason;
}

export interface ResolveStickerEngineOptions {
  /** Availability probe; defaults to the process-wide flag. */
  rustAvailable?: boolean;
}

let rustAvailable = false;
let cachedStatus: StickerEngineStatus | undefined;
let warnedReason: string | undefined;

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
  const available = options.rustAvailable ?? rustAvailable;

  if (normalised === 'rust') {
    return available
      ? { requested: 'rust', active: 'rust', fallback: false, shadow: false }
      : {
          requested: 'rust',
          active: 'ts',
          fallback: true,
          shadow: false,
          reason: 'rust-not-available',
        };
  }

  if (normalised === 'shadow') {
    return available
      ? { requested: 'shadow', active: 'ts', fallback: false, shadow: true }
      : {
          requested: 'shadow',
          active: 'ts',
          fallback: true,
          shadow: false,
          reason: 'rust-not-available',
        };
  }

  if (normalised !== undefined && normalised !== '' && normalised !== 'ts') {
    return {
      requested: 'ts',
      active: 'ts',
      fallback: true,
      shadow: false,
      reason: 'invalid-value',
    };
  }

  return { requested: 'ts', active: 'ts', fallback: false, shadow: false };
}

/**
 * Whether the Rust sidecar passed its handshake.
 *
 * The value is set by {@link initializeStickerEngine} and cleared when a fatal
 * sidecar failure forces the pipeline back to TS; tests set it directly.
 */
export function isRustStickerEngineAvailable(): boolean {
  return rustAvailable;
}

/**
 * Updates the availability flag and invalidates the cached status.
 *
 * @param available Result of a handshake or a fatal sidecar failure.
 */
export function setRustStickerEngineAvailable(available: boolean): void {
  if (rustAvailable === available) return;
  rustAvailable = available;
  cachedStatus = undefined;
}

/**
 * Probes the sidecar once at startup when the flag asks for it.
 *
 * Non-fatal by design: a missing binary leaves the pipeline on TS and the
 * panel reports `rust-not-available`.
 */
export async function initializeStickerEngine(): Promise<void> {
  const requested = env.STICKER_ENGINE;
  if (requested === 'ts') return;

  try {
    await stickerSidecar.probe();
    setRustStickerEngineAvailable(true);
    logger.info(`[sticker-engine] sidecar listo (${requested})`);
  } catch (error) {
    setRustStickerEngineAvailable(false);
    logger.warn(
      `[sticker-engine] sidecar no disponible (${requested}): ${errorMessage(error)}; usando TS`,
    );
  }
}

/**
 * Process-wide engine status, cached so the fallback warning is logged once.
 * The panel and the benchmark read the same value.
 */
export function getStickerEngineStatus(): StickerEngineStatus {
  if (!cachedStatus) {
    cachedStatus = resolveStickerEngine(env.STICKER_ENGINE);
    const reason = cachedStatus.reason;
    if (cachedStatus.fallback && reason && warnedReason !== reason) {
      warnedReason = reason;
      logger.warn(`STICKER_ENGINE=${cachedStatus.requested} no disponible (${reason}); usando TS`);
    }
  }
  return cachedStatus;
}

/** Clears the cached status and availability; only tests need this. */
export function resetStickerEngineStatus(): void {
  cachedStatus = undefined;
  rustAvailable = false;
  warnedReason = undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
