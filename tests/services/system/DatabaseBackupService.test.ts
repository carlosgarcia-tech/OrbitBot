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
  STALE_AFTER_INTERVALS,
  assessBackup,
  backupTimestamp,
} from '../../../src/services/system/DatabaseBackupService.js';
import { getDatabase, initializeDatabase } from '../../../src/repositories/Database.js';
import { createMarkerDatabase, listSnapshots, readMarker } from '../../helpers/sqlite.js';

const HOUR_MS = 60 * 60 * 1000;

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

  it('assesses freshness with its own interval and status', () => {
    const backups = service();
    const now = Date.now();

    expect(backups.assessFreshness(now).state).toBe('missing');

    backups.backupNow(now);
    expect(backups.assessFreshness(now + HOUR_MS).state).toBe('current');
    expect(backups.assessFreshness(now + 3 * HOUR_MS).state).toBe('stale');
  });
});

describe('assessBackup', () => {
  const now = 10 * HOUR_MS;
  const config = { enabled: true, backend: 'sqlite' as const, intervalMinutes: 60, now };

  it('is disabled when the service is off or the backend is Mongo', () => {
    expect(assessBackup({ ...config, enabled: false, lastBackupAt: now }).state).toBe('disabled');
    expect(assessBackup({ ...config, backend: 'mongodb', lastBackupAt: now }).state).toBe(
      'disabled',
    );
  });

  it('is missing before the first snapshot', () => {
    expect(assessBackup({ ...config, lastBackupAt: null })).toEqual({
      state: 'missing',
      ageMs: null,
      staleAfterMs: STALE_AFTER_INTERVALS * HOUR_MS,
    });
  });

  it('is current up to the staleness threshold', () => {
    const assessment = assessBackup({ ...config, lastBackupAt: now - 2 * HOUR_MS });

    expect(assessment.state).toBe('current');
    expect(assessment.ageMs).toBe(2 * HOUR_MS);
  });

  it('is stale one millisecond after the threshold', () => {
    expect(assessBackup({ ...config, lastBackupAt: now - 2 * HOUR_MS - 1 }).state).toBe('stale');
  });

  it('treats a clock jump backwards as a fresh snapshot', () => {
    const assessment = assessBackup({ ...config, lastBackupAt: now + HOUR_MS });

    expect(assessment.state).toBe('current');
    expect(assessment.ageMs).toBe(0);
  });
});
