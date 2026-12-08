/**
 * sqliteFile.test.ts
 *
 * The header and integrity checks are what stop the restore script from
 * replacing a database with an arbitrary file.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSqliteIntegrity, hasSqliteHeader } from '../../../src/services/system/sqliteFile.js';
import { createMarkerDatabase } from '../../helpers/sqlite.js';

describe('sqliteFile', () => {
  let dir: string;
  let sqlitePath: string;
  let textPath: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-sqlite-file-'));
    sqlitePath = join(dir, 'valid.db');
    textPath = join(dir, 'plain.txt');
    createMarkerDatabase(sqlitePath, 'ok');
    writeFileSync(textPath, 'SQLite is not this');
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('detects the SQLite header', () => {
    expect(hasSqliteHeader(sqlitePath)).toBe(true);
    expect(hasSqliteHeader(textPath)).toBe(false);
  });

  it('accepts a healthy database', () => {
    expect(() => assertSqliteIntegrity(sqlitePath)).not.toThrow();
  });

  it('rejects a file that is not a database', () => {
    expect(() => assertSqliteIntegrity(textPath)).toThrow();
  });
});
