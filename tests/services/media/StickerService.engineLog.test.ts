/**
 * StickerService.engineLog.test.ts
 *
 * The log line operators use to answer "did this sticker go through Rust?"
 * must report the engine that actually completed the operation, including
 * the TypeScript default when the sidecar was never touched.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  logError: vi.fn(),
}));

import { logger } from '@/utils/logger.js';
import { StickerService } from '@/services/media/StickerService.js';
import { stickerMetrics } from '@/services/media/stickerMetrics.js';

/** Narrow view over the private attribution helpers, which have no public caller. */
interface StickerInternals {
  measureSticker<T>(
    kind: 'image' | 'video' | 'audio',
    inputBytes: number,
    operation: () => Promise<T>,
  ): Promise<T>;
  attributeEngine(engine: 'ts' | 'rust'): void;
}

const service = new StickerService({ engine: 'ts' }) as unknown as StickerInternals;

afterEach(() => {
  vi.clearAllMocks();
  stickerMetrics.reset();
});

describe('StickerService engine attribution log', () => {
  it('logs the engine that completed the operation', async () => {
    await service.measureSticker('audio', 0, async () => {
      service.attributeEngine('rust');
      return 'encoded';
    });

    expect(logger.info).toHaveBeenCalledWith('[StickerService] sticker kind=audio engine=rust');
  });

  it('defaults to ts when the operation never touched the sidecar', async () => {
    await service.measureSticker('image', 0, async () => 'encoded');

    expect(logger.info).toHaveBeenCalledWith('[StickerService] sticker kind=image engine=ts');
  });
});
