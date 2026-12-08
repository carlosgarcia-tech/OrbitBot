/**
 * DatabaseBackupService.test.ts
 *
 * Snapshots must be valid SQLite files, rotate to the configured count and
 * skip cleanly for disabled or MongoDB deployments. These tests use real files
 * with the real `VACUUM INTO` path.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DatabaseBackupService,
  backupTimestamp,
} from '../../../src/services/system/DatabaseBackupService.js';
import { getDatabase, initializeDatabase } from '../../../src/repositories/Database.js';
import { createMarkerDatabase, listSnapshots, readMarker } from '../../helpers/sqlite.js';

describe('DatabaseBackupService', () => {
  let dir: string;
  let databasePath: string;
  let backupPath: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-db-backup-'));
    databasePath = join(dir, 'orbit.db');
    backupPath = join(dir, 'backups');
    await initializeDatabase({ path: databasePath });
    getDatabase().query('CREATE TABLE marker (value TEXT NOT NULL)');
    getDatabase().query('INSERT INTO marker (value) VALUES (?)', { params: ['snapshot'] });
  });

  beforeEach(() => {
    // The live DB persists between tests; only the backup directory is reset.
    rmSync(backupPath, { recursive: true, force: true });
  });

  afterAll(() => {
    getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Builds a service pointed at the temporary database. */
  const service = (overrides = {}): DatabaseBackupService =>
    new DatabaseBackupService({
      enabled: true,
      backend: 'sqlite',
      intervalMinutes: 60,
      maxBackups: 2,
      backupPath,
      ...overrides,
    });

  it('writes a snapshot that opens as a valid database', () => {
    const path = service().backupNow(Date.now());

    expect(path).not.toBeNull();
    expect(existsSync(path as string)).toBe(true);
    expect(readMarker(path as string)).toBe('snapshot');
  });

  it('keeps only the newest snapshots', () => {
    const backups = service();
    const base = Date.parse('2026-12-08T00:00:00.000Z');
    backups.backupNow(base);
    backups.backupNow(base + 1_000);
    backups.backupNow(base + 2_000);

    const snapshots = listSnapshots(backupPath);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0]).toBe(`sqlite_backup_${backupTimestamp(base + 1_000)}.db`);
    expect(snapshots[1]).toBe(`sqlite_backup_${backupTimestamp(base + 2_000)}.db`);
  });

  it('does nothing when disabled', () => {
    expect(service({ enabled: false }).backupNow()).toBeNull();
    expect(existsSync(backupPath)).toBe(false);
  });

  it('does nothing for MongoDB deployments', () => {
    expect(service({ backend: 'mongodb' }).backupNow()).toBeNull();
  });

  it('reports the last snapshot', () => {
    const backups = service();
    const path = backups.backupNow(Date.now());

    expect(backups.getStatus()).toEqual({ lastBackupPath: path, lastBackupAt: expect.any(Number) });
  });

  it('takes one backup on start and stops its timer', async () => {
    const backups = service();
    await backups.start();
    backups.stop();

    expect(listSnapshots(backupPath)).toHaveLength(1);
  });
});
