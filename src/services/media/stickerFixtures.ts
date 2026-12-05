/**
 * stickerFixtures.ts
 *
 * Loads the golden sticker inputs used by the benchmark and the parity
 * harness. The manifest is committed next to the binaries so the expected
 * shape of each case lives in one reviewable place.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

/** Pipeline path a fixture exercises. */
export type StickerFixtureKind = 'animation' | 'audio' | 'image' | 'video';

/** Shape the encoded sticker should have. */
export interface StickerFixtureExpectation {
  animated: boolean;
  alpha?: boolean;
  /** Lower bound for an animated output's frame count. */
  minFrames?: number;
}

/** One golden input described by the manifest. */
export interface StickerFixture {
  id: string;
  /** Image/animation/video path, relative to the fixtures directory. */
  file: string;
  /** Visual used with the audio track; only for `kind: 'audio'`. */
  visual?: string;
  kind: StickerFixtureKind;
  expect: StickerFixtureExpectation;
}

/** Parsed manifest. */
export interface StickerFixtureManifest {
  version: number;
  fixtures: StickerFixture[];
}

/** Directory committed in the repository. */
export const DEFAULT_STICKER_FIXTURES_DIR = resolve('tests/fixtures/stickers');
const MANIFEST_NAME = 'manifest.json';
const KINDS: readonly StickerFixtureKind[] = ['image', 'animation', 'video', 'audio'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Sticker fixture manifest: "${field}" must be a non-empty string`);
  }
  return value;
}

/** Validates one fixture entry instead of trusting the JSON shape. */
function parseFixture(value: unknown, index: number): StickerFixture {
  if (!isRecord(value)) {
    throw new Error(`Sticker fixture manifest: entry ${index} must be an object`);
  }

  const kind = requireString(value.kind, `fixtures[${index}].kind`);
  if (!KINDS.includes(kind as StickerFixtureKind)) {
    throw new Error(`Sticker fixture manifest: unknown kind "${kind}"`);
  }

  const expect = value.expect;
  if (!isRecord(expect) || typeof expect.animated !== 'boolean') {
    throw new Error(`Sticker fixture manifest: fixtures[${index}].expect.animated is required`);
  }

  const fixture: StickerFixture = {
    id: requireString(value.id, `fixtures[${index}].id`),
    file: requireString(value.file, `fixtures[${index}].file`),
    kind: kind as StickerFixtureKind,
    expect: {
      animated: expect.animated,
      alpha: typeof expect.alpha === 'boolean' ? expect.alpha : undefined,
      minFrames: typeof expect.minFrames === 'number' ? expect.minFrames : undefined,
    },
  };

  if (value.visual !== undefined) {
    fixture.visual = requireString(value.visual, `fixtures[${index}].visual`);
  }
  if (fixture.kind === 'audio' && !fixture.visual) {
    throw new Error(`Sticker fixture manifest: audio fixture "${fixture.id}" needs a visual`);
  }

  return fixture;
}

/**
 * Reads and validates the manifest.
 *
 * @param fixturesDir Directory holding `manifest.json` and the binary inputs.
 * @throws When the manifest is missing, malformed, or references a missing file.
 */
export function loadStickerFixtures(
  fixturesDir: string = DEFAULT_STICKER_FIXTURES_DIR,
): StickerFixtureManifest {
  const manifestPath = join(fixturesDir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`Sticker fixture manifest not found: ${manifestPath}`);
  }

  const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf-8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.fixtures)) {
    throw new Error('Sticker fixture manifest: "fixtures" must be an array');
  }

  const fixtures = parsed.fixtures.map(parseFixture);
  const ids = new Set<string>();
  for (const fixture of fixtures) {
    if (ids.has(fixture.id)) {
      throw new Error(`Sticker fixture manifest: duplicate id "${fixture.id}"`);
    }
    ids.add(fixture.id);

    for (const relative of [fixture.file, fixture.visual].filter(Boolean) as string[]) {
      const absolute = resolve(fixturesDir, relative);
      if (!existsSync(absolute)) {
        throw new Error(`Sticker fixture "${fixture.id}" references a missing file: ${relative}`);
      }
    }
  }

  return { version: typeof parsed.version === 'number' ? parsed.version : 1, fixtures };
}

/** Absolute path of a fixture or of its audio visual. */
export function resolveStickerFixturePath(fixturesDir: string, relative: string): string {
  return resolve(fixturesDir, relative);
}
