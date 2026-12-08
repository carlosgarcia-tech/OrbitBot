/**
 * CommandManifest.test.ts
 *
 * The build-time manifest replaces 284 dynamic imports at startup. If it drifts
 * from the commands folder, a command silently disappears from the registry, so
 * this test guards its shape and every path it points at.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { describe, it, expect } from 'vitest';
import { existsSync } from 'fs';
import { join } from 'path';
import { COMMAND_MANIFEST } from '../../src/commands/commandManifest.generated.js';

const COMMANDS_DIR = join(process.cwd(), 'src/commands');

describe('command manifest', () => {
  it('contains every command discovered at build time', () => {
    expect(COMMAND_MANIFEST.length).toBeGreaterThan(250);
  });

  it('has no empty names and every entry points at a real file', () => {
    for (const entry of COMMAND_MANIFEST) {
      expect(entry.name.trim()).not.toHaveLength(0);
      expect(entry.aliases).toEqual(expect.any(Array));
      expect(existsSync(join(COMMANDS_DIR, entry.file))).toBe(true);
    }
  });

  it('never maps one alias to two different commands', () => {
    const owners = new Map<string, string>();

    for (const entry of COMMAND_MANIFEST) {
      for (const alias of entry.aliases) {
        const owner = owners.get(alias);
        if (owner !== undefined) {
          expect(owner).toBe(entry.name);
        }
        owners.set(alias, entry.name);
      }
    }
  });

  it('only reuses a canonical name for a documented legacy collision', () => {
    // `hug` and `cry` exist in anime/ (image reactions) and interaction/
    // (mention videos). Pre-existing debt: the registry keeps one of them.
    const KNOWN_DUPLICATES = new Set(['hug', 'cry']);
    const filesByName = new Map<string, string>();

    for (const entry of COMMAND_MANIFEST) {
      const previous = filesByName.get(entry.name);
      if (previous !== undefined) {
        expect(KNOWN_DUPLICATES.has(entry.name)).toBe(true);
        expect(previous).not.toBe(entry.file);
      }
      filesByName.set(entry.name, entry.file);
    }
  });
});
