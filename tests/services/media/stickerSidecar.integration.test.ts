/**
 * stickerSidecar.integration.test.ts
 *
 * Runs the real `orbit-sticker` binary when a release build exists. The test
 * is skipped otherwise, so `npm test` works before Rust is compiled; the CI
 * Rust job builds the binary first and therefore exercises it.
 *
 * @author **Carlos G**
 */

import { execFileSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { findStickerSidecarBinary, StickerSidecarClient } from '../../../src/services/media/stickerSidecarClient.js';
import { probeWebp } from '../../../src/services/media/stickerParity.js';
import { StickerService } from '../../../src/services/media/StickerService.js';
import {
  resetStickerEngineStatus,
  setRustStickerEngineAvailable,
} from '../../../src/services/media/stickerEngine.js';
import { stickerMetrics } from '../../../src/services/media/stickerMetrics.js';

const binary = findStickerSidecarBinary();
const fixture = resolve('tests/fixtures/stickers/static.png');
const canRun = Boolean(binary) && existsSync(fixture);

/** Extracts one square PNG from the static fixture with the project's ffmpeg. */
function extractFrame(dir: string, name: string, color: string): Buffer {
  const path = join(dir, name);
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=64x64:d=0.1`,
      '-frames:v',
      '1',
      '-update',
      '1',
      '-pix_fmt',
      'rgba',
      path,
    ],
    { stdio: 'ignore' },
  );
  return readFileSync(path);
}

describe.skipIf(!canRun)('orbit-sticker over stdio', () => {
  it('encodes two PNG frames into a valid animated WebP', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orbit-sidecar-'));
    const client = new StickerSidecarClient({ binaryPath: binary ?? undefined });
    try {
      const red = extractFrame(dir, 'red.png', 'red');
      const blue = extractFrame(dir, 'blue.png', 'blue');

      const info = await client.probe();
      expect(info.version).not.toBe('0.0.0');

      const webp = await client.encode({
        frames: [
          { data: red, delayMs: 100 },
          { data: blue, delayMs: 150 },
        ],
        quality: 75,
        width: 64,
        height: 64,
      });

      expect(webp.subarray(0, 4).toString()).toBe('RIFF');
      expect(webp.subarray(8, 12).toString()).toBe('WEBP');

      const probe = await probeWebp(webp);
      expect(probe?.animated).toBe(true);
      expect(probe?.frames).toBe(2);
      expect(probe?.durationMs).toBe(250);
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('drives the animated audio pipeline with STICKER_ENGINE=rust', async () => {
    const visual = readFileSync(resolve('tests/fixtures/stickers/video.mp4'));
    const audio = readFileSync(resolve('tests/fixtures/stickers/audio.ogg'));
    setRustStickerEngineAvailable(true);
    stickerMetrics.reset();

    try {
      const service = new StickerService({ engine: 'rust' });
      const parts = await service.createAudioSticker({ visual, audio });

      expect(parts.sticker.subarray(0, 4).toString()).toBe('RIFF');
      expect(parts.audio.length).toBeGreaterThan(0);
      const probe = await probeWebp(parts.sticker);
      expect(probe?.animated).toBe(true);
      expect(stickerMetrics.getSamples().at(-1)?.engine).toBe('rust');
    } finally {
      resetStickerEngineStatus();
    }
  }, 60_000);
});
