/**
 * DatabaseBackupService.ts
 *
 * Periodic, rotating SQLite snapshots.
 *
 * Users, economy, moderation and group settings live in one SQLite file. A
 * corrupted or deleted file is a full data loss, so the bot writes a consistent
 * snapshot with `VACUUM INTO`, verifies it with `PRAGMA integrity_check`, and
 * keeps a bounded number of copies. Session backups cover the WhatsApp
 * credentials; this service covers the database.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { existsSync, mkdirSync, readdirSync, rmSync } from 'fs';
import { join } from 'path';
import { env } from '@/config/env.js';
import { getDatabase } from '@/repositories/Database.js';
import { logger, logError } from '@/utils/logger.js';
import { assertSqliteIntegrity } from './sqliteFile.js';

/** Storage backend the bot is using. */
export type DatabaseBackend = 'sqlite' | 'mongodb';

/** Runtime configuration for the backup loop. */
export interface DatabaseBackupOptions {
  enabled: boolean;
  intervalMinutes: number;
  /** Number of snapshots kept; oldest are deleted after each backup. */
  maxBackups: number;
  backupPath: string;
  backend: DatabaseBackend;
}

/** File-name parts shared by the writer and the rotation logic. */
export const BACKUP_PREFIX = 'sqlite_backup_';
export const BACKUP_EXTENSION = '.db';

/**
 * Builds the options from environment variables.
 *
 * @returns Configuration with the safe defaults from `env.ts`.
 */
export function buildBackupOptions(): DatabaseBackupOptions {
  return {
    enabled: env.DB_BACKUP_ENABLED,
    intervalMinutes: env.DB_BACKUP_INTERVAL_HOURS * 60,
    maxBackups: env.DB_BACKUP_RETENTION,
    backupPath: env.DB_BACKUP_PATH,
    backend: env.DB_TYPE,
  };
}

/**
 * Turns an instant into a sortable, filesystem-safe timestamp.
 *
 * @param now Epoch milliseconds.
 * @returns ISO timestamp with `:` and `.` replaced, e.g. `2026-12-08T19-00-00-000Z`.
 */
export function backupTimestamp(now: number): string {
  return new Date(now).toISOString().replace(/[:.]/g, '-');
}

export class DatabaseBackupService {
  private static instance: DatabaseBackupService;
  private options: DatabaseBackupOptions;
  private interval: NodeJS.Timeout | null = null;
  private lastBackupPath: string | null = null;
  private lastBackupAt: number | null = null;

  constructor(options: Partial<DatabaseBackupOptions> = {}) {
    this.options = { ...buildBackupOptions(), ...options };
  }

  /** Process-wide service, matching the other system services. */
  static getInstance(): DatabaseBackupService {
    if (!DatabaseBackupService.instance) {
      DatabaseBackupService.instance = new DatabaseBackupService();
    }
    return DatabaseBackupService.instance;
  }

  /**
   * Takes one backup immediately and schedules the next ones.
   *
   * A failed first backup is logged but never aborts startup: losing backups is
   * bad, but refusing to boot the bot is worse. Mongo deployments skip the loop.
   */
  async start(): Promise<void> {
    if (this.interval) return;
    if (!this.options.enabled) {
      logger.info('[DatabaseBackup] disabled by DB_BACKUP_ENABLED');
      return;
    }
    if (this.options.backend !== 'sqlite') {
      logger.info('[DatabaseBackup] skipped: DB_TYPE is not sqlite');
      return;
    }

    try {
      this.runBackup();
    } catch (error) {
      logError('[DatabaseBackup] initial backup failed:', error);
    }

    this.interval = setInterval(
      () => {
        try {
          this.runBackup();
        } catch (error) {
          logError('[DatabaseBackup] scheduled backup failed:', error);
        }
      },
      this.options.intervalMinutes * 60 * 1000,
    );
    this.interval.unref();
  }

  /** Stops the scheduled loop; a backup in flight is not interrupted. */
  stop(): void {
    if (!this.interval) return;
    clearInterval(this.interval);
    this.interval = null;
  }

  /**
   * Writes, verifies and rotates one snapshot.
   *
   * @param now Capture instant, injectable for deterministic tests.
   * @returns Path of the new snapshot, or null when the service is disabled or
   *   the backend is not SQLite.
   * @throws Propagates SQLite or filesystem errors so the caller can log them.
   */
  backupNow(now: number = Date.now()): string | null {
    if (!this.options.enabled || this.options.backend !== 'sqlite') return null;

    mkdirSync(this.options.backupPath, { recursive: true });
    const destination = join(
      this.options.backupPath,
      `${BACKUP_PREFIX}${backupTimestamp(now)}${BACKUP_EXTENSION}`,
    );

    getDatabase().backupTo(destination);
    try {
      assertSqliteIntegrity(destination);
    } catch (error) {
      // A copy that only exists is not a backup; never let it evict a good one.
      rmSync(destination, { force: true });
      throw error;
    }
    this.lastBackupPath = destination;
    this.lastBackupAt = now;
    this.prune();
    logger.info(`[DatabaseBackup] snapshot written: ${destination}`);
    return destination;
  }

  /** Last successful snapshot, or null before the first one. */
  getStatus(): { lastBackupPath: string | null; lastBackupAt: number | null } {
    return { lastBackupPath: this.lastBackupPath, lastBackupAt: this.lastBackupAt };
  }

  /** Runs `backupNow` with the configured path; kept for the interval callback. */
  private runBackup(): void {
    this.backupNow();
  }

  /**
   * Deletes the oldest snapshots beyond `maxBackups`.
   *
   * ISO timestamps sort lexicographically, so the file name is also the age
   * order and no `statSync` is needed.
   */
  private prune(): void {
    if (!existsSync(this.options.backupPath)) return;
    const snapshots = readdirSync(this.options.backupPath)
      .filter(name => name.startsWith(BACKUP_PREFIX) && name.endsWith(BACKUP_EXTENSION))
      .sort();

    for (const expired of snapshots.slice(
      0,
      Math.max(0, snapshots.length - this.options.maxBackups),
    )) {
      rmSync(join(this.options.backupPath, expired), { force: true });
      logger.debug(`[DatabaseBackup] pruned ${expired}`);
    }
  }
}

/** Process-wide backup service started and stopped by `ServiceManager`. */
export const databaseBackupService = DatabaseBackupService.getInstance();
