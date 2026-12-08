/**
 * DatabaseRestoreService.ts
 *
 * Restores one SQLite snapshot over the live database file.
 *
 * Restoring is destructive, so it only runs when the bot is stopped, validates
 * the snapshot before touching anything, and keeps the previous database as
 * `<db>.pre-restore-<timestamp>`. The current file is only replaced after the
 * snapshot passed `PRAGMA integrity_check`.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'fs';
import { dirname, resolve } from 'path';
import { DEFAULT_DATABASE_PATH } from '@/repositories/Database.js';
import { logger } from '@/utils/logger.js';
import { backupTimestamp } from './DatabaseBackupService.js';
import { assertSqliteIntegrity, hasSqliteHeader } from './sqliteFile.js';

/** Inputs for {@link DatabaseRestoreService.restore}. */
export interface DatabaseRestoreOptions {
  /** Snapshot to restore; must be a valid SQLite file. */
  sourcePath: string;
  /** Destination database; defaults to the bot's SQLite path. */
  databasePath?: string;
  /** Restore instant, injectable for deterministic tests. */
  now?: number;
}

/** Paths involved in a completed restore. */
export interface DatabaseRestoreResult {
  databasePath: string;
  /** Renamed copy of the previous database, or null when it did not exist. */
  preservedPath: string | null;
}

export class DatabaseRestoreService {
  /**
   * Replaces the database with a validated snapshot.
   *
   * @param options Snapshot, destination and clock.
   * @returns The restored path and the preserved previous file.
   * @throws Error when the snapshot is missing, is not SQLite, fails its
   *   integrity check or points at the live database itself.
   */
  restore(options: DatabaseRestoreOptions): DatabaseRestoreResult {
    const source = resolve(options.sourcePath);
    const target = resolve(options.databasePath ?? process.env.DB_PATH ?? DEFAULT_DATABASE_PATH);
    this.validateSource(source, target);

    const preserved = this.preserveCurrent(target, options.now ?? Date.now());
    this.clearSidecars(target);
    mkdirSync(dirname(target), { recursive: true });

    try {
      copyFileSync(source, target);
      assertSqliteIntegrity(target);
    } catch (error) {
      this.rollback(target, preserved);
      throw error;
    }

    logger.info(`[DatabaseRestore] restored ${source} into ${target}`);
    return { databasePath: target, preservedPath: preserved };
  }

  /**
   * Checks the snapshot before any file is touched.
   *
   * @param source Resolved snapshot path.
   * @param target Resolved database path.
   * @throws Error with an operator-friendly message.
   */
  private validateSource(source: string, target: string): void {
    if (source === target) {
      throw new Error('Source and destination are the same file');
    }
    if (!existsSync(source)) {
      throw new Error(`Snapshot not found: ${source}`);
    }
    if (!hasSqliteHeader(source)) {
      throw new Error(`Not a SQLite file: ${source}`);
    }
    assertSqliteIntegrity(source);
  }

  /**
   * Renames the current database so a failed restore can roll back.
   *
   * @param target Resolved database path.
   * @param now Timestamp for the preserved file name.
   * @returns Preserved path, or null when there was no database yet.
   */
  private preserveCurrent(target: string, now: number): string | null {
    if (!existsSync(target)) return null;
    const preserved = `${target}.pre-restore-${backupTimestamp(now)}`;
    renameSync(target, preserved);
    return preserved;
  }

  /**
   * Removes WAL/SHM files that belong to the replaced database.
   *
   * @param target Resolved database path.
   */
  private clearSidecars(target: string): void {
    rmSync(`${target}-wal`, { force: true });
    rmSync(`${target}-shm`, { force: true });
  }

  /**
   * Puts the previous database back when the copy or verification fails.
   *
   * @param target Resolved database path.
   * @param preserved Renamed previous database, when it existed.
   */
  private rollback(target: string, preserved: string | null): void {
    rmSync(target, { force: true });
    if (preserved && existsSync(preserved)) renameSync(preserved, target);
  }
}

/** Process-wide restore helper used by `scripts/restore-db.ts`. */
export const databaseRestoreService = new DatabaseRestoreService();
