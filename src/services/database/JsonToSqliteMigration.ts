/**
 * JsonToSqliteMigration.ts
 *
 * One-shot import of the legacy `data/database.json` store into SQLite.
 *
 * The JSON backend is gone, but existing installations may still have data in
 * that file. This module copies it to `data/backups/db_backup_<ts>.json`, writes
 * every collection through `SQLiteAdapter.importRecord` and records a marker in
 * the `legacy_migrations` table, so the import runs exactly once even across
 * restarts.
 *
 * The import only runs when the operator asked for it (`DB_TYPE=json`, the
 * removed backend, or `MIGRATE_JSON_DB=true`). That prevents a stale JSON file
 * from overwriting newer SQLite rows on installations that already use SQLite.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from 'fs';
import { join } from 'path';
import { getDatabase, type DatabaseManager } from '@/repositories/Database.js';
import { sqliteAdapter, type SQLiteAdapter } from './SQLiteAdapter.js';

/** Default location of the removed JSON backend's file. */
export const LEGACY_JSON_PATH = './data/database.json';
/** Marker id stored in `legacy_migrations`; change it only for a new import. */
export const LEGACY_MIGRATION_ID = 'json-database-v1';

const DEFAULT_BACKUP_DIR = './data/backups';
const MAX_BACKUPS = 5;
const BACKUP_PREFIX = 'db_backup_';
const BACKUP_SUFFIX = '.json';

export type LegacyMigrationStatus = 'migrated' | 'already-applied' | 'missing' | 'invalid';

export interface LegacyMigrationReport {
  status: LegacyMigrationStatus;
  /** Collections whose records were written. */
  collections: number;
  /** Individual records written. */
  records: number;
  /** Collections present in JSON but without a SQLite table. */
  skippedCollections: string[];
  /** Where the original file was copied before touching anything. */
  backupPath?: string;
}

export interface LegacyMigrationOptions {
  jsonPath?: string;
  backupDir?: string;
  /** SQLite adapter to write through; defaults to the shared singleton. */
  adapter?: SQLiteAdapter;
  /** Engine that owns the transaction and the marker; defaults to the singleton. */
  manager?: DatabaseManager;
  /** Injectable clock, for deterministic backup names in tests. */
  now?: () => number;
}

/**
 * True when the operator explicitly asked to import the legacy JSON store.
 *
 * `DB_TYPE=json` is no longer a valid backend, but reading it here lets an
 * existing `.env` trigger the migration instead of silently ignoring its data.
 */
export function isLegacyJsonRequested(source: NodeJS.ProcessEnv = process.env): boolean {
  const dbType = source.DB_TYPE?.trim().toLowerCase();
  const forced = source.MIGRATE_JSON_DB?.trim().toLowerCase();
  return dbType === 'json' || forced === 'true';
}

/** Narrow unknown JSON to a plain collection map. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Parses the legacy file.
 * @throws When the payload is not a JSON object; callers turn that into an
 *   `invalid` report after the file has been backed up.
 */
function parseLegacyJson(raw: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new Error('Legacy JSON database must contain an object');
  }
  return parsed;
}

/** Extracts the numeric timestamp from a backup filename. */
function backupTimestamp(name: string): number {
  return Number(name.slice(BACKUP_PREFIX.length, -BACKUP_SUFFIX.length));
}

/** Keeps the five newest backups, matching the old JSON backend's rotation. */
function pruneBackups(backupDir: string): void {
  const backups = readdirSync(backupDir)
    .filter(name => name.startsWith(BACKUP_PREFIX) && name.endsWith(BACKUP_SUFFIX))
    .sort((a, b) => backupTimestamp(a) - backupTimestamp(b));

  while (backups.length > MAX_BACKUPS) {
    const oldest = backups.shift();
    if (oldest) {
      unlinkSync(join(backupDir, oldest));
    }
  }
}

/**
 * Copies the legacy file before any write, so a failed or partial import never
 * leaves the operator without the original data.
 */
function createBackup(jsonPath: string, backupDir: string, timestamp: number): string {
  mkdirSync(backupDir, { recursive: true });
  const backupPath = join(backupDir, `${BACKUP_PREFIX}${timestamp}${BACKUP_SUFFIX}`);
  cpSync(jsonPath, backupPath);
  pruneBackups(backupDir);
  return backupPath;
}

/**
 * Writes every collection through the adapter.
 * Collections without a table are reported instead of silently dropped.
 */
async function importCollections(
  adapter: SQLiteAdapter,
  data: Record<string, unknown>,
): Promise<Pick<LegacyMigrationReport, 'collections' | 'records' | 'skippedCollections'>> {
  let collections = 0;
  let records = 0;
  const skippedCollections: string[] = [];

  for (const [collection, value] of Object.entries(data)) {
    if (collection === '_meta') continue;

    if (!isRecord(value) || !adapter.supportsCollection(collection)) {
      skippedCollections.push(collection);
      continue;
    }

    for (const [key, record] of Object.entries(value)) {
      if (record === undefined) continue;
      await adapter.importRecord(collection, key, record);
      records++;
    }
    collections++;
  }

  return { collections, records, skippedCollections };
}

/** Reads the marker written after a successful import. */
function hasMigrationMarker(manager: DatabaseManager): boolean {
  return (
    manager.fetchOne<{ id: string }>('SELECT id FROM legacy_migrations WHERE id = ?', {
      params: [LEGACY_MIGRATION_ID],
    }) !== null
  );
}

/** Persists the marker inside the same transaction as the imported rows. */
function recordMigration(manager: DatabaseManager, timestamp: number): void {
  manager.query('INSERT OR REPLACE INTO legacy_migrations (id, applied_at) VALUES (?, ?)', {
    params: [LEGACY_MIGRATION_ID, timestamp],
  });
}

/**
 * Imports `data/database.json` into SQLite once.
 *
 * @param options Overrides for tests and tooling; production uses the shared
 *   adapter, manager and default paths.
 * @returns What happened, including counts and the backup location.
 * @throws When the backup or the database write fails. The transaction is
 *   rolled back first, so a retry starts from a clean state.
 */
export async function migrateLegacyJsonToSqlite(
  options: LegacyMigrationOptions = {},
): Promise<LegacyMigrationReport> {
  const manager = options.manager ?? getDatabase();
  const adapter = options.adapter ?? sqliteAdapter;
  const jsonPath = options.jsonPath ?? LEGACY_JSON_PATH;
  const backupDir = options.backupDir ?? DEFAULT_BACKUP_DIR;
  const timestamp = (options.now ?? Date.now)();

  if (hasMigrationMarker(manager)) {
    return { status: 'already-applied', collections: 0, records: 0, skippedCollections: [] };
  }
  if (!existsSync(jsonPath)) {
    return { status: 'missing', collections: 0, records: 0, skippedCollections: [] };
  }

  const backupPath = createBackup(jsonPath, backupDir, timestamp);

  let data: Record<string, unknown>;
  try {
    data = parseLegacyJson(readFileSync(jsonPath, 'utf-8'));
  } catch {
    return { status: 'invalid', collections: 0, records: 0, skippedCollections: [], backupPath };
  }

  manager.query('BEGIN IMMEDIATE');
  try {
    const stats = await importCollections(adapter, data);
    recordMigration(manager, timestamp);
    manager.query('COMMIT');
    return { status: 'migrated', ...stats, backupPath };
  } catch (error) {
    manager.query('ROLLBACK');
    throw error;
  }
}
