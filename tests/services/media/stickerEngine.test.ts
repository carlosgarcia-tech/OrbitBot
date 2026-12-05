/**
 * stickerEngine.test.ts
 *
 * The flag must be safe to set before the Rust sidecar exists: `rust` resolves
 * to TypeScript with an explicit fallback reason, while `ts` stays the default.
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
    });
    expect(resolveStickerEngine('ts')).toEqual({ requested: 'ts', active: 'ts', fallback: false });
  });

  it('falls back to TypeScript when Rust is not available', () => {
    expect(resolveStickerEngine('rust')).toEqual({
      requested: 'rust',
      active: 'ts',
      fallback: true,
      reason: 'rust-not-available',
    });
  });

  it('selects Rust once the sidecar reports availability', () => {
    expect(resolveStickerEngine('rust', { rustAvailable: true })).toEqual({
      requested: 'rust',
      active: 'rust',
      fallback: false,
    });
  });

  it('normalises whitespace and case', () => {
    expect(resolveStickerEngine(' RUST ', { rustAvailable: true }).active).toBe('rust');
    expect(resolveStickerEngine(' TS ').active).toBe('ts');
  });

  it('reports an invalid value instead of silently ignoring it', () => {
    expect(resolveStickerEngine('wasm')).toEqual({
      requested: 'ts',
      active: 'ts',
      fallback: true,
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
