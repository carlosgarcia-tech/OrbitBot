/**
 * sticker-parity.ts
 *
 * CLI for the Rust-vs-TypeScript parity harness.
 *
 * Modes:
 *   npm run sticker:parity -- --self-check
 *     Encodes every fixture twice with the TS engine and compares the two
 *     outputs. This validates the harness itself and the fixture expectations.
 *
 *   npm run sticker:parity -- --a <ts-dir> --b <rust-dir>
 *     Compares two directories of `<fixture-id>.webp` outputs.
 *
 * Exit code is 1 when any comparison fails.
 *
 * @author **Carlos G**
 */

import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { parseArgs } from 'util';
import { StickerService } from '../src/services/media/StickerService.js';
import {
  DEFAULT_STICKER_FIXTURES_DIR,
  loadStickerFixtures,
  resolveStickerFixturePath,
  type StickerFixture,
} from '../src/services/media/stickerFixtures.js';
import {
  compareStickerBuffers,
  type ParityComparison,
} from '../src/services/media/stickerParity.js';
import {
  setRustStickerEngineAvailable,
  type StickerEngineMode,
} from '../src/services/media/stickerEngine.js';
import { stickerMetrics } from '../src/services/media/stickerMetrics.js';
import { stickerSidecar } from '../src/services/media/stickerSidecarClient.js';

const { values } = parseArgs({
  options: {
    'self-check': { type: 'boolean' },
    a: { type: 'string' },
    b: { type: 'string' },
    engines: { type: 'string' },
    fixtures: { type: 'string' },
    'fixtures-dir': { type: 'string' },
  },
});

const fixturesDir = resolve(values['fixtures-dir'] ?? DEFAULT_STICKER_FIXTURES_DIR);
const manifest = loadStickerFixtures(fixturesDir);
const selected = values.fixtures
  ? manifest.fixtures.filter(fixture => values.fixtures?.split(',').includes(fixture.id))
  : manifest.fixtures;

/** Encodes one fixture with the TS pipeline and returns the visual WebP. */
async function encode(service: StickerService, id: string): Promise<Buffer> {
  const fixture = manifest.fixtures.find(candidate => candidate.id === id);
  if (!fixture) throw new Error(`Unknown fixture: ${id}`);

  const input = readFileSync(resolveStickerFixturePath(fixturesDir, fixture.file));
  if (fixture.kind === 'audio' && fixture.visual) {
    const visual = readFileSync(resolveStickerFixturePath(fixturesDir, fixture.visual));
    return (await service.createAudioSticker({ visual, audio: input })).sticker;
  }
  return service.createSticker(input);
}

/** Self-check: the same engine must produce comparable output twice. */
async function selfCheck(): Promise<ParityComparison[]> {
  const service = new StickerService();
  const comparisons: ParityComparison[] = [];

  for (const fixture of selected) {
    try {
      const a = await encode(service, fixture.id);
      const b = await encode(service, fixture.id);
      comparisons.push(await compareStickerBuffers(a, b, fixture.id));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/IMG2WEBP_MISSING/.test(message)) {
        console.warn(`skip ${fixture.id}: img2webp no instalado`);
        continue;
      }
      throw error;
    }
  }
  return comparisons;
}

/** Directory mode: compare `<id>.webp` from both engines. */
async function compareDirectories(aDir: string, bDir: string): Promise<ParityComparison[]> {
  const comparisons: ParityComparison[] = [];

  for (const fixture of selected) {
    const aPath = join(aDir, `${fixture.id}.webp`);
    const bPath = join(bDir, `${fixture.id}.webp`);
    if (!existsSync(aPath) || !existsSync(bPath)) {
      throw new Error(`Missing parity output for "${fixture.id}" in ${aDir} or ${bDir}`);
    }
    comparisons.push(
      await compareStickerBuffers(
        readFileSync(aPath),
        readFileSync(bPath),
        fixture.id,
        {},
        { a: aPath, b: bPath },
      ),
    );
  }
  return comparisons;
}

/** Starts the sidecar so the `rust` override can select it. */
async function ensureRustEngine(): Promise<void> {
  const info = await stickerSidecar.probe();
  setRustStickerEngineAvailable(true);
  console.info(`sidecar: ${info.server}`);
}

/**
 * Encodes one fixture and verifies the engine that actually ran.
 *
 * `StickerService` falls back to TS on any Rust failure, so comparing its two
 * outputs could compare TS against TS and pass unless the engine is asserted.
 * Only `audio` fixtures reach the sidecar: plain image/video stickers encode
 * with ffmpeg, so their engine is always TS.
 */
async function encodeOnEngine(
  service: StickerService,
  fixture: StickerFixture,
  expected: StickerEngineMode,
): Promise<Buffer> {
  stickerMetrics.reset();
  const output = await encode(service, fixture.id);
  if (fixture.kind === 'audio') {
    const sample = stickerMetrics.getSamples().at(-1);
    if (sample?.engine !== expected) {
      throw new Error(
        `fixture "${fixture.id}" ran on ${sample?.engine ?? 'no engine'}, expected ${expected}`,
      );
    }
  }
  return output;
}

/**
 * Engine mode: encode the same fixture with both engines in one process and
 * compare the results directly, with no files in between.
 */
async function compareEngines(spec: string): Promise<ParityComparison[]> {
  const [first, second] = spec.split(',');
  const allowed: StickerEngineMode[] = ['ts', 'rust'];
  if (!first || !second || !allowed.includes(first as StickerEngineMode) || !allowed.includes(second as StickerEngineMode)) {
    throw new Error(`--engines expects "ts,rust"; got "${spec}"`);
  }
  if (first === 'rust' || second === 'rust') await ensureRustEngine();

  const a = new StickerService({ engine: first as StickerEngineMode });
  const b = new StickerService({ engine: second as StickerEngineMode });
  const comparisons: ParityComparison[] = [];

  try {
    for (const fixture of selected) {
      try {
        const left = await encodeOnEngine(a, fixture, first as StickerEngineMode);
        const right = await encodeOnEngine(b, fixture, second as StickerEngineMode);
        comparisons.push(await compareStickerBuffers(left, right, fixture.id));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/IMG2WEBP_MISSING/.test(message)) {
          console.warn(`skip ${fixture.id}: img2webp no instalado`);
          continue;
        }
        throw error;
      }
    }
  } finally {
    stickerSidecar.close();
  }
  return comparisons;
}

function print(comparisons: ParityComparison[]): void {
  console.info('| Fixture | SSIM | Duration A/B | Size A/B | Hash | Verdict |');
  console.info('|---|---:|---:|---:|---|---|');
  for (const comparison of comparisons) {
    const duration = `${comparison.a.durationMs ?? '-'} / ${comparison.b.durationMs ?? '-'} ms`;
    const size = `${comparison.a.bytes} / ${comparison.b.bytes} B`;
    const ssim = comparison.ssim === null ? 'n/a' : comparison.ssim.toFixed(4);
    const verdict = comparison.ok ? 'pass' : `fail: ${comparison.reasons.join('; ')}`;
    console.info(
      `| ${comparison.label} | ${ssim} | ${duration} | ${size} | ` +
        `${comparison.hashEqual ? 'equal' : 'diff'} | ${verdict} |`,
    );
  }
}

let comparisons: ParityComparison[];
if (values['self-check']) {
  comparisons = await selfCheck();
} else if (values.engines) {
  comparisons = await compareEngines(values.engines);
} else if (values.a && values.b) {
  comparisons = await compareDirectories(resolve(values.a), resolve(values.b));
} else {
  console.error(
    'Use --self-check, --engines ts,rust, or both --a <dir> and --b <dir>',
  );
  process.exitCode = 2;
  comparisons = [];
}

if (comparisons.length > 0) {
  print(comparisons);
  if (comparisons.some(comparison => !comparison.ok)) {
    process.exitCode = 1;
  }
}
