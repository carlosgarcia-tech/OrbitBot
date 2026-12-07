/**
 * stickerBenchmark.engine.test.ts
 *
 * The benchmark must probe the requested engine before reporting its status;
 * otherwise `STICKER_ENGINE=rust` silently measures the TS fallback. It also
 * has to close the sidecar so the CLI does not hang on the child process.
 *
 * @author **Carlos G** ⭐
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const state = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('../../../src/services/media/stickerEngine.js', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../../../src/services/media/stickerEngine.js')>();
  return {
    ...actual,
    initializeStickerEngine: async () => {
      state.calls.push('init');
    },
    getStickerEngineStatus: () => {
      state.calls.push('status');
      return { requested: 'ts' as const, active: 'ts' as const, fallback: false, shadow: false };
    },
  };
});

import { runStickerBenchmark } from '../../../src/services/media/stickerBenchmark.js';
import { stickerSidecar } from '../../../src/services/media/stickerSidecarClient.js';

describe('runStickerBenchmark engine lifecycle', () => {
  beforeEach(() => {
    state.calls.length = 0;
  });

  it('probes the engine before reading its status', async () => {
    const report = await runStickerBenchmark({ iterations: 1, fixtureIds: ['static'] });

    expect(state.calls[0]).toBe('init');
    expect(state.calls.filter(call => call === 'status')).toHaveLength(1);
    expect(state.calls.indexOf('status')).toBeGreaterThan(0);
    expect(report.engine.active).toBe('ts');
  });

  it('closes the sidecar even when no fixture is selected', async () => {
    const close = vi.spyOn(stickerSidecar, 'close');
    try {
      await expect(runStickerBenchmark({ fixtureIds: ['missing'] })).rejects.toThrow(
        /No sticker fixtures selected/,
      );
      expect(close).toHaveBeenCalled();
    } finally {
      close.mockRestore();
    }
  });
});
