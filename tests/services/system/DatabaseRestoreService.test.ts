/**
 * DatabaseRestoreService.test.ts
 *
 * Restoring must validate the snapshot first, preserve the previous database
 * and never leave a half-written file behind. Tests use real SQLite files.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseRestoreService } from '../../../src/services/system/DatabaseRestoreService.js';
import { createMarkerDatabase, readMarker } from '../../helpers/sqlite.js';

describe('DatabaseRestoreService', () => {
  let dir: string;
  let databasePath: string;
  let snapshotPath: string;
  const service = new DatabaseRestoreService();

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-db-restore-'));
    databasePath = join(dir, 'orbit.db');
    snapshotPath = join(dir, 'snapshot.db');
    createMarkerDatabase(databasePath, 'current');
    createMarkerDatabase(snapshotPath, 'restored');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('replaces the database and preserves the previous file', () => {
    const result = service.restore({ sourcePath: snapshotPath, databasePath, now: 0 });

    expect(readMarker(databasePath)).toBe('restored');
    expect(result.preservedPath).not.toBeNull();
    expect(readMarker(result.preservedPath as string)).toBe('current');
  });

  it('creates the database when none exists', () => {
    const emptyDir = join(dir, 'empty');
    const target = join(emptyDir, 'orbit.db');
    const source = join(dir, 'source.db');
    createMarkerDatabase(source, 'fresh');

    const result = service.restore({ sourcePath: source, databasePath: target });

    expect(readMarker(target)).toBe('fresh');
    expect(result.preservedPath).toBeNull();
  });

  it('refuses to restore a file over itself', () => {
    expect(() => service.restore({ sourcePath: snapshotPath, databasePath: snapshotPath })).toThrow(
      'same file',
    );
  });

  it('refuses a missing snapshot without touching the database', () => {
    expect(() => service.restore({ sourcePath: join(dir, 'missing.db'), databasePath })).toThrow(
      'Snapshot not found',
    );
    expect(readMarker(databasePath)).toBe('current');
  });

  it('refuses a non-SQLite file', () => {
    const textPath = join(dir, 'not-a-db.txt');
    writeFileSync(textPath, 'this is not sqlite');

    expect(() => service.restore({ sourcePath: textPath, databasePath })).toThrow('Not a SQLite');
    expect(readMarker(databasePath)).toBe('current');
  });

  it('removes stale WAL sidecars from the replaced database', () => {
    const walPath = `${databasePath}-wal`;
    writeFileSync(walPath, 'stale');

    service.restore({ sourcePath: snapshotPath, databasePath });

    expect(existsSync(walPath)).toBe(false);
  });
});
