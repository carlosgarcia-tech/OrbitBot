/**
 * stickerEngine.ts
 *
 * Selects the sticker encoder backend from `STICKER_ENGINE` and owns the
 * process-wide availability flag for the Rust sidecar.
 *
 * `ts` is the default and the kill switch. `rust` uses the sidecar and falls
 * back to TS when it cannot start. `shadow` keeps the TS output and samples
 * the sidecar in the background for parity data. `canary` routes only
 * `STICKER_CANARY_PERCENT` of the requests to Rust while the rest stay on TS.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { env } from '@/config/env.js';
import { logger } from '@/utils/logger.js';
import type { StickerEngineId } from './stickerMetrics.js';
import { stickerSidecar } from './stickerSidecarClient.js';

/** Value accepted by `STICKER_ENGINE`. */
export type StickerEngineMode = 'ts' | 'rust' | 'shadow' | 'canary';

/** Why the requested backend is not the active one. */
export type StickerEngineFallbackReason = 'rust-not-available' | 'invalid-value';

/** Percentage used when `STICKER_CANARY_PERCENT` is missing or invalid. */
export const DEFAULT_CANARY_PERCENT = 5;

/** Resolved engine selection, including the fallback decision. */
export interface StickerEngineStatus {
  /** Value the operator asked for. */
  requested: StickerEngineMode;
  /** Backend that produces the user-visible output; the canary target when mixed. */
  active: StickerEngineId;
  /** True when Rust was requested but cannot run. */
  fallback: boolean;
  /** True when the sidecar is sampled in the background. */
  shadow: boolean;
  /** True when Rust receives only a percentage of the requests. */
  canary: boolean;
  /** Percentage of requests routed to Rust while `canary` is true. */
  canaryPercent: number;
  reason?: StickerEngineFallbackReason;
}

export interface ResolveStickerEngineOptions {
  /** Availability probe; defaults to the process-wide flag. */
  rustAvailable?: boolean;
  /** Overrides `STICKER_CANARY_PERCENT`; clamped to 0-100. */
  canaryPercent?: number;
}

let rustAvailable = false;
let cachedStatus: StickerEngineStatus | undefined;
let warnedReason: string | undefined;

/** Clamps a canary percentage to the inclusive 0-100 range. */
function clampCanaryPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CANARY_PERCENT;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Normalises `STICKER_ENGINE` and falls back to TypeScript.
 *
 * @param requested Raw environment value; unknown values mean TypeScript.
 * @param options Availability probe and canary percentage overrides.
 */
export function resolveStickerEngine(
  requested: string | undefined,
  options: ResolveStickerEngineOptions = {},
): StickerEngineStatus {
  const normalised = requested?.trim().toLowerCase();
  const available = options.rustAvailable ?? rustAvailable;
  const canaryPercent = clampCanaryPercent(
    options.canaryPercent ?? env.STICKER_CANARY_PERCENT ?? DEFAULT_CANARY_PERCENT,
  );

  if (normalised === 'rust') {
    return available
      ? {
          requested: 'rust',
          active: 'rust',
          fallback: false,
          shadow: false,
          canary: false,
          canaryPercent,
        }
      : {
          requested: 'rust',
          active: 'ts',
          fallback: true,
          shadow: false,
          canary: false,
          canaryPercent,
          reason: 'rust-not-available',
        };
  }

  if (normalised === 'canary') {
    return available
      ? {
          requested: 'canary',
          active: 'rust',
          fallback: false,
          shadow: false,
          canary: true,
          canaryPercent,
        }
      : {
          requested: 'canary',
          active: 'ts',
          fallback: true,
          shadow: false,
          canary: false,
          canaryPercent,
          reason: 'rust-not-available',
        };
  }

  if (normalised === 'shadow') {
    return available
      ? {
          requested: 'shadow',
          active: 'ts',
          fallback: false,
          shadow: true,
          canary: false,
          canaryPercent,
        }
      : {
          requested: 'shadow',
          active: 'ts',
          fallback: true,
          shadow: false,
          canary: false,
          canaryPercent,
          reason: 'rust-not-available',
        };
  }

  if (normalised !== undefined && normalised !== '' && normalised !== 'ts') {
    return {
      requested: 'ts',
      active: 'ts',
      fallback: true,
      shadow: false,
      canary: false,
      canaryPercent,
      reason: 'invalid-value',
    };
  }

  return {
    requested: 'ts',
    active: 'ts',
    fallback: false,
    shadow: false,
    canary: false,
    canaryPercent,
  };
}

/**
 * Picks the engine for one request when the canary is active.
 *
 * Non-canary statuses are returned unchanged, so callers can use this as the
 * single routing point without duplicating the percentage logic.
 *
 * @param status Resolved engine status.
 * @param randomValue Uniform value in [0, 1); injectable for tests.
 * @returns Backend that must encode this request.
 */
export function selectStickerEngine(
  status: StickerEngineStatus,
  randomValue: number = Math.random(),
): StickerEngineId {
  if (!status.canary) return status.active;
  return randomValue < status.canaryPercent / 100 ? 'rust' : 'ts';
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
