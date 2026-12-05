/**
 * stickerFixtures.test.ts
 *
 * Guards the committed golden fixtures: the manifest must stay valid, unique
 * and pointing at files that exist, otherwise the benchmark and the parity
 * harness would silently shrink their coverage.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_STICKER_FIXTURES_DIR,
  loadStickerFixtures,
  resolveStickerFixturePath,
} from '../../../src/services/media/stickerFixtures.js';

describe('loadStickerFixtures', () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function tempManifest(manifest: unknown, files: string[] = []): string {
    dir = mkdtempSync(join(tmpdir(), 'orbit-fixtures-'));
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf-8');
    for (const file of files) {
      writeFileSync(join(dir, file), 'fixture', 'utf-8');
    }
    return dir;
  }

  it('loads the committed manifest with every case', () => {
    const manifest = loadStickerFixtures();

    expect(manifest.fixtures.map(fixture => fixture.id)).toEqual([
      'static',
      'alpha',
      'odd',
      'oversize',
      'one-frame',
      'animation',
      'many-frames',
      'video',
      'audio',
    ]);
    for (const fixture of manifest.fixtures) {
      expect(resolveStickerFixturePath(DEFAULT_STICKER_FIXTURES_DIR, fixture.file)).toContain(
        fixture.file,
      );
    }
  });

  it('resolves the audio visual next to the track', () => {
    const audio = loadStickerFixtures().fixtures.find(fixture => fixture.id === 'audio');
    const path = resolveStickerFixturePath(DEFAULT_STICKER_FIXTURES_DIR, audio!.visual!);

    expect(path.endsWith('animation.gif')).toBe(true);
  });

  it('rejects a missing file', () => {
    const dir = tempManifest({
      fixtures: [{ id: 'ghost', file: 'ghost.png', kind: 'image', expect: { animated: false } }],
    });

    expect(() => loadStickerFixtures(dir)).toThrow(/missing file/);
  });

  it('rejects an unknown kind', () => {
    const dir = tempManifest(
      {
        fixtures: [{ id: 'bad', file: 'bad.png', kind: 'gif', expect: { animated: false } }],
      },
      ['bad.png'],
    );

    expect(() => loadStickerFixtures(dir)).toThrow(/unknown kind/);
  });

  it('rejects duplicate ids', () => {
    const dir = tempManifest(
      {
        fixtures: [
          { id: 'same', file: 'a.png', kind: 'image', expect: { animated: false } },
          { id: 'same', file: 'b.png', kind: 'image', expect: { animated: false } },
        ],
      },
      ['a.png', 'b.png'],
    );

    expect(() => loadStickerFixtures(dir)).toThrow(/duplicate id/);
  });

  it('requires a visual for audio fixtures', () => {
    const dir = tempManifest(
      { fixtures: [{ id: 'sound', file: 'a.ogg', kind: 'audio', expect: { animated: false } }] },
      ['a.ogg'],
    );

    expect(() => loadStickerFixtures(dir)).toThrow(/needs a visual/);
  });
});
