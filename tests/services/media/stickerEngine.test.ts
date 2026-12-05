/**
 * stickerEngine.test.ts
 *
 * `ts` stays the default and the kill switch; `rust` only becomes active after
 * the sidecar handshake, and `shadow` keeps the TS output while sampling Rust.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it } from 'vitest';
import {
  getStickerEngineStatus,
  resetStickerEngineStatus,
  resolveStickerEngine,
} from '../../../src/services/media/stickerEngine.js';

describe('resolveStickerEngine', () => {
  it('keeps TypeScript as the default', () => {
    expect(resolveStickerEngine(undefined)).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: false,
      shadow: false,
    });
    expect(resolveStickerEngine('ts')).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: false,
      shadow: false,
    });
  });

  it('falls back to TypeScript when Rust is not available', () => {
    expect(resolveStickerEngine('rust')).toEqual({
      requested: 'rust',
      active: 'ts',
      fallback: true,
      shadow: false,
      reason: 'rust-not-available',
    });
  });

  it('selects Rust once the sidecar reports availability', () => {
    expect(resolveStickerEngine('rust', { rustAvailable: true })).toEqual({
      requested: 'rust',
      active: 'rust',
      fallback: false,
      shadow: false,
    });
  });

  it('keeps TS output and samples Rust in shadow mode', () => {
    expect(resolveStickerEngine('shadow', { rustAvailable: true })).toEqual({
      requested: 'shadow',
      active: 'ts',
      fallback: false,
      shadow: true,
    });
  });

  it('disables shadow when the sidecar is unavailable', () => {
    expect(resolveStickerEngine('shadow')).toEqual({
      requested: 'shadow',
      active: 'ts',
      fallback: true,
      shadow: false,
      reason: 'rust-not-available',
    });
  });

  it('normalises whitespace and case', () => {
    expect(resolveStickerEngine(' RUST ', { rustAvailable: true }).active).toBe('rust');
    expect(resolveStickerEngine(' TS ').active).toBe('ts');
    expect(resolveStickerEngine(' SHADOW ', { rustAvailable: true }).shadow).toBe(true);
  });

  it('reports an invalid value instead of silently ignoring it', () => {
    expect(resolveStickerEngine('wasm')).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: true,
      shadow: false,
      reason: 'invalid-value',
    });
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
