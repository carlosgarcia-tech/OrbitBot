/**
 * stickerEngine.test.ts
 *
 * `ts` stays the default and the kill switch; `rust` only becomes active after
 * the sidecar handshake, `shadow` keeps the TS output while sampling Rust and
 * `canary` routes a configurable percentage of requests to Rust.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CANARY_PERCENT,
  getStickerEngineStatus,
  resetStickerEngineStatus,
  resolveStickerEngine,
  selectStickerEngine,
} from '../../../src/services/media/stickerEngine.js';

describe('resolveStickerEngine', () => {
  it('keeps TypeScript as the default', () => {
    expect(resolveStickerEngine(undefined)).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: false,
      shadow: false,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
    });
    expect(resolveStickerEngine('ts')).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: false,
      shadow: false,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
    });
  });

  it('falls back to TypeScript when Rust is not available', () => {
    expect(resolveStickerEngine('rust')).toEqual({
      requested: 'rust',
      active: 'ts',
      fallback: true,
      shadow: false,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
      reason: 'rust-not-available',
    });
  });

  it('selects Rust once the sidecar reports availability', () => {
    expect(resolveStickerEngine('rust', { rustAvailable: true })).toEqual({
      requested: 'rust',
      active: 'rust',
      fallback: false,
      shadow: false,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
    });
  });

  it('keeps TS output and samples Rust in shadow mode', () => {
    expect(resolveStickerEngine('shadow', { rustAvailable: true })).toEqual({
      requested: 'shadow',
      active: 'ts',
      fallback: false,
      shadow: true,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
    });
  });

  it('disables shadow when the sidecar is unavailable', () => {
    expect(resolveStickerEngine('shadow')).toEqual({
      requested: 'shadow',
      active: 'ts',
      fallback: true,
      shadow: false,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
      reason: 'rust-not-available',
    });
  });

  it('enables the canary only when the sidecar is available', () => {
    expect(resolveStickerEngine('canary', { rustAvailable: true, canaryPercent: 5 })).toEqual({
      requested: 'canary',
      active: 'rust',
      fallback: false,
      shadow: false,
      canary: true,
      canaryPercent: 5,
    });
    expect(resolveStickerEngine('canary', { canaryPercent: 5 })).toEqual({
      requested: 'canary',
      active: 'ts',
      fallback: true,
      shadow: false,
      canary: false,
      canaryPercent: 5,
      reason: 'rust-not-available',
    });
  });

  it('clamps the canary percentage to 0-100', () => {
    expect(
      resolveStickerEngine('canary', { rustAvailable: true, canaryPercent: -1 }).canaryPercent,
    ).toBe(0);
    expect(
      resolveStickerEngine('canary', { rustAvailable: true, canaryPercent: 150 }).canaryPercent,
    ).toBe(100);
    expect(
      resolveStickerEngine('canary', { rustAvailable: true, canaryPercent: Number.NaN })
        .canaryPercent,
    ).toBe(DEFAULT_CANARY_PERCENT);
  });

  it('normalises whitespace and case', () => {
    expect(resolveStickerEngine(' RUST ', { rustAvailable: true }).active).toBe('rust');
    expect(resolveStickerEngine(' TS ').active).toBe('ts');
    expect(resolveStickerEngine(' SHADOW ', { rustAvailable: true }).shadow).toBe(true);
    expect(resolveStickerEngine(' CANARY ', { rustAvailable: true }).canary).toBe(true);
  });

  it('reports an invalid value instead of silently ignoring it', () => {
    expect(resolveStickerEngine('wasm')).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: true,
      shadow: false,
      canary: false,
      canaryPercent: DEFAULT_CANARY_PERCENT,
      reason: 'invalid-value',
    });
  });
});

describe('selectStickerEngine', () => {
  const canaryStatus = (canaryPercent: number) =>
    resolveStickerEngine('canary', { rustAvailable: true, canaryPercent });

  it('routes requests below the percentage to Rust and the rest to TS', () => {
    const status = canaryStatus(5);

    expect(selectStickerEngine(status, 0)).toBe('rust');
    expect(selectStickerEngine(status, 0.049)).toBe('rust');
    expect(selectStickerEngine(status, 0.05)).toBe('ts');
    expect(selectStickerEngine(status, 0.99)).toBe('ts');
  });

  it('honours the 0% and 100% boundaries', () => {
    expect(selectStickerEngine(canaryStatus(0), 0)).toBe('ts');
    expect(selectStickerEngine(canaryStatus(100), 0.99)).toBe('rust');
  });

  it('leaves fixed modes unchanged', () => {
    expect(selectStickerEngine(resolveStickerEngine('rust', { rustAvailable: true }), 0.99)).toBe(
      'rust',
    );
    expect(selectStickerEngine(resolveStickerEngine('ts'), 0)).toBe('ts');
    expect(selectStickerEngine(resolveStickerEngine('shadow', { rustAvailable: true }), 0)).toBe(
      'ts',
    );
  });
});

describe('getStickerEngineStatus', () => {
  afterEach(() => resetStickerEngineStatus());

  it('returns the cached process status', () => {
    const first = getStickerEngineStatus();
    const second = getStickerEngineStatus();

    expect(first.active).toBe('ts');
    expect(second).toBe(first);
  });
});
