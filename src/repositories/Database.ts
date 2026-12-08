/**
 * Database.ts
 *
 * SQLite Database wrapper for OrbitBot multi-bot architecture.
 * Provides connection management, migrations, and query helpers.
 *
 * NO Redis dependency - SQLite as single source of truth.
 * Uses Node's built-in `node:sqlite` (DatabaseSync) with WAL enabled, so writes
 * are durable without the export-every-30s cycle sql.js needed. It also avoids
 * a native module, which keeps Termux/arm64 installs working.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { logger, logError } from '@/utils/logger.js';

const DB_DIR = './storage/database';
/** Default SQLite file, also used by the backup and restore tooling. */
export const DEFAULT_DATABASE_PATH: string = join(DB_DIR, 'orbit.db');

export interface DatabaseConfig {
  /** File path of the database; defaults to ./storage/database/orbit.db. */
  path?: string;
  /** When true, initialization fails instead of creating a missing file. */
  mustExist?: boolean;
}

export interface Migration {
  /** Monotonic version; applied exactly once and recorded in _migrations. */
  version: number;
  /** Human-readable label used in logs. */
  name: string;
  /** Raw SQL applied verbatim. Leave empty when using `custom`. */
  up: string;
  /**
   * Optional JS runner for statements SQLite cannot make idempotent
   * (e.g. ALTER TABLE ADD COLUMN, which throws if the column exists).
   */
  custom?: (db: DatabaseSync) => void;
}

/**
 * Ordered schema history.
 *
 * Append-only: never edit or renumber an existing entry, because every applied
 * version is persisted and a changed older entry would never re-run on deployed
 * databases. The apparent gaps (v20 is absent) are historical and intentional.
 */
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'create_subbots_table',
    up: `
      CREATE TABLE IF NOT EXISTS subbots (
        id TEXT PRIMARY KEY,
        phone_number TEXT UNIQUE NOT NULL,
        display_name TEXT,
        role TEXT NOT NULL DEFAULT 'subbot',
        status TEXT NOT NULL DEFAULT 'pending',
        enabled INTEGER NOT NULL DEFAULT 1,
        owner_jid TEXT,
        owner_name TEXT,
        session_path TEXT,
        prefix TEXT DEFAULT '.',
        slot_number INTEGER,
        bio TEXT,
        photo_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        autostart INTEGER DEFAULT 1,
        safe_mode INTEGER DEFAULT 0,
        safe_mode_reason TEXT,
        feature_flags TEXT,
        safe_mode_backup_flags TEXT
      );
    `,
  },
  {
    version: 2,
    name: 'create_subbot_slots',
    up: `
      CREATE TABLE IF NOT EXISTS subbot_slots (
        slot_number INTEGER PRIMARY KEY,
        bot_id TEXT,
        owner_jid TEXT,
        owner_name TEXT,
        phone_number TEXT,
        name TEXT,
        status TEXT NOT NULL DEFAULT 'free',
        requester_number TEXT,
        requested_at TEXT,
        released_at TEXT,
        connected_at TEXT,
        bio TEXT,
        photo_url TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_slots_status ON subbot_slots(status);
      CREATE INDEX IF NOT EXISTS idx_slots_bot ON subbot_slots(bot_id);
    `,
  },
  {
    version: 3,
    name: 'create_subbot_settings',
    up: `
      CREATE TABLE IF NOT EXISTS subbot_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR IGNORE INTO subbot_settings (key, value) VALUES ('maxSlots', '50');
      INSERT OR IGNORE INTO subbot_settings (key, value) VALUES ('publicRequests', 'true');
    `,
  },
  {
    version: 4,
    name: 'create_cooldowns',
    up: `
      CREATE TABLE IF NOT EXISTS cooldowns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_jid TEXT NOT NULL,
        command TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cooldowns_user ON cooldowns(user_jid, command);
      CREATE INDEX IF NOT EXISTS idx_cooldowns_expires ON cooldowns(expires_at);
    `,
  },
  {
    version: 5,
    name: 'create_locks',
    up: `
      CREATE TABLE IF NOT EXISTS locks (
        key TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    name: 'create_jobs',
    up: `
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        payload TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        scheduled_at TEXT NOT NULL,
        available_at TEXT NOT NULL,
        started_at TEXT,
        completed_at TEXT,
        result TEXT,
        error TEXT,
        retry_count INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, available_at);
      CREATE INDEX IF NOT EXISTS idx_jobs_type ON jobs(type);
    `,
  },
  {
    version: 7,
    name: 'create_anticall_config',
    up: `
      CREATE TABLE IF NOT EXISTS anticall_config (
        id INTEGER PRIMARY KEY,
        enabled INTEGER DEFAULT 1,
        block_video INTEGER DEFAULT 1,
        block_unknown INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      INSERT OR IGNORE INTO anticall_config (id, enabled, block_video, block_unknown, updated_at) 
      VALUES (1, 1, 1, 0, datetime('now'));
    `,
  },
  {
    version: 8,
    name: 'create_anticall_blocked',
    up: `
      CREATE TABLE IF NOT EXISTS anticall_blocked_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jid TEXT UNIQUE NOT NULL,
        blocked_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_anticall_jid ON anticall_blocked_users(jid);
    `,
  },
  {
    version: 9,
    name: 'create_bot_runtime_state',
    up: `
      CREATE TABLE IF NOT EXISTS bot_runtime_state (
        bot_id TEXT PRIMARY KEY,
        is_connected INTEGER DEFAULT 0,
        last_heartbeat TEXT,
        last_message_processed_at TEXT,
        last_connection_event_at TEXT,
        connection_state TEXT,
        reconnect_attempts INTEGER DEFAULT 0,
        restart_count INTEGER DEFAULT 0,
        last_disconnect_reason TEXT,
        last_error TEXT,
        memory_usage_mb INTEGER,
        connection_latency_ms INTEGER,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_runtime_connected ON bot_runtime_state(is_connected);
      CREATE INDEX IF NOT EXISTS idx_runtime_heartbeat ON bot_runtime_state(last_heartbeat);
    `,
  },
  {
    version: 10,
    name: 'create_health_events',
    up: `
      CREATE TABLE IF NOT EXISTS health_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bot_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        details TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_health_bot ON health_events(bot_id, created_at);
    `,
  },
  {
    version: 11,
    name: 'create_orchestrator_state',
    up: `
      CREATE TABLE IF NOT EXISTS orchestrator_state (
        id INTEGER PRIMARY KEY,
        is_running INTEGER DEFAULT 0,
        last_health_check TEXT,
        active_bots INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      INSERT OR IGNORE INTO orchestrator_state (id, is_running, active_bots, updated_at) 
      VALUES (1, 0, 0, datetime('now'));
    `,
  },
  {
    version: 12,
    name: 'add_job_priority_columns',
    up: `
      ALTER TABLE jobs ADD COLUMN priority INTEGER DEFAULT 5;
      CREATE INDEX IF NOT EXISTS idx_jobs_priority ON jobs(priority, available_at);
    `,
  },
  {
    version: 13,
    name: 'add_startup_timestamp',
    up: `
      ALTER TABLE bot_runtime_state ADD COLUMN last_startup_at TEXT;
    `,
  },
  {
    version: 14,
    name: 'add_processed_messages_table',
    up: `
      CREATE TABLE IF NOT EXISTS processed_messages (
        message_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        processed_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_processed_messages_bot ON processed_messages(bot_id);
      CREATE INDEX IF NOT EXISTS idx_processed_messages_time ON processed_messages(processed_at);
    `,
  },
  {
    version: 15,
    name: 'create_users_table',
    up: `
      CREATE TABLE IF NOT EXISTS users (
        jid TEXT PRIMARY KEY,
        name TEXT,
        isOwner INTEGER DEFAULT 0,
        isAdmin INTEGER DEFAULT 0,
        isBanned INTEGER DEFAULT 0,
        level INTEGER DEFAULT 1,
        xp INTEGER DEFAULT 0,
        money INTEGER DEFAULT 0,
        bank INTEGER DEFAULT 0,
        lastDaily INTEGER,
        lastWeekly INTEGER,
        lastMonthly INTEGER,
        weeklyStreak INTEGER DEFAULT 0,
        totalCommands INTEGER DEFAULT 0,
        warnings INTEGER DEFAULT 0,
        inventory TEXT DEFAULT '[]',
        achievements TEXT DEFAULT '[]',
        createdAt INTEGER,
        updatedAt INTEGER,
        currentClass TEXT,
        stats TEXT DEFAULT '{"hp":100,"maxHp":100,"energy":100,"maxEnergy":100,"stamina":100,"maxStamina":100,"atk":10,"def":5,"str":10,"int":10,"agi":10,"vit":10,"luck":10,"critChance":5,"dodgeChance":5}',
        pets TEXT DEFAULT '[]',
        activeQuests TEXT DEFAULT '[]',
        completedQuests TEXT DEFAULT '[]',
        activeBuffs TEXT DEFAULT '[]',
        premium INTEGER DEFAULT 0,
        premium_expires_at INTEGER,
        daily_streak INTEGER DEFAULT 0,
        last_daily TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_users_level ON users(level);
      CREATE INDEX IF NOT EXISTS idx_users_banned ON users(isBanned);
    `,
  },
  {
    version: 16,
    name: 'create_groups_table',
    up: `
      CREATE TABLE IF NOT EXISTS groups (
        jid TEXT PRIMARY KEY,
        name TEXT DEFAULT 'Group',
        isActive INTEGER DEFAULT 1,
        onlyAdmin INTEGER DEFAULT 0,
        welcome TEXT DEFAULT '{"enabled":false,"message":""}',
        goodbye TEXT DEFAULT '{"enabled":false,"message":""}',
        antiSpam TEXT DEFAULT '{"enabled":true,"maxMessages":10,"timeWindow":60}',
        antiLink TEXT DEFAULT '{"enabled":false,"allowedDomains":[]}',
        antiWords TEXT DEFAULT '{"enabled":false,"words":[]}',
        levels TEXT DEFAULT '{"enabled":true,"announceOnLevelUp":true}',
        economy TEXT DEFAULT '{"enabled":true}',
        audios INTEGER DEFAULT 0,
        nsfw INTEGER DEFAULT 0,
        prime TEXT DEFAULT '{"enabled":false}',
        license TEXT,
        autoMod TEXT DEFAULT '{"enabled":false}',
        stats TEXT DEFAULT '{"totalMessages":0,"totalCommands":0}',
        createdAt INTEGER,
        updatedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_groups_active ON groups(isActive);
    `,
  },
  {
    version: 17,
    name: 'create_orbit_toggle_table',
    up: `
      CREATE TABLE IF NOT EXISTS orbit_toggle (
        key TEXT PRIMARY KEY,
        chatJid TEXT NOT NULL,
        botId TEXT NOT NULL,
        enabled INTEGER DEFAULT 0,
        enabledBy TEXT,
        enabledAt INTEGER,
        disabledBy TEXT,
        disabledAt INTEGER,
        createdAt INTEGER,
        updatedAt INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_orbit_toggle_chat ON orbit_toggle(chatJid);
      CREATE INDEX IF NOT EXISTS idx_orbit_toggle_bot ON orbit_toggle(botId);
    `,
  },
  {
    version: 18,
    name: 'create_reports_table',
    up: `
      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        type TEXT,
        user_jid TEXT,
        group_jid TEXT,
        reason TEXT,
        status TEXT DEFAULT 'pending',
        created_at INTEGER,
        resolved_at INTEGER,
        resolved_by TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status);
      CREATE INDEX IF NOT EXISTS idx_reports_user ON reports(user_jid);
    `,
  },
  {
    version: 19,
    name: 'create_persistence_tables',
    up: `
      CREATE TABLE IF NOT EXISTS reminders (
        key TEXT PRIMARY KEY,
        data TEXT
      );
      CREATE TABLE IF NOT EXISTS polls (
        key TEXT PRIMARY KEY,
        data TEXT
      );
      CREATE TABLE IF NOT EXISTS listas (
        key TEXT PRIMARY KEY,
        data TEXT
      );
    `,
  },
  {
    version: 21,
    name: 'fix_mutes_table',
    up: `
      DROP TABLE IF EXISTS mutes;
      CREATE TABLE IF NOT EXISTS mutes (
        id TEXT PRIMARY KEY,
        jid TEXT,
        userId TEXT,
        userName TEXT,
        reason TEXT,
        mutedBy TEXT,
        timestamp INTEGER,
        duration INTEGER,
        expiresAt INTEGER,
        groupId TEXT,
        updatedAt INTEGER,
        createdAt INTEGER,
        created_at INTEGER
      );

      -- bans table
      CREATE TABLE IF NOT EXISTS bans (
        id TEXT PRIMARY KEY,
        jid TEXT,
        user_name TEXT,
        banned_by TEXT,
        reason TEXT,
        timestamp INTEGER,
        created_at INTEGER,
        updated_at INTEGER
      );

      -- moderation_logs table
      DROP TABLE IF EXISTS moderation_logs;
      CREATE TABLE IF NOT EXISTS moderation_logs (
        id TEXT PRIMARY KEY,
        userId TEXT,
        userName TEXT,
        action TEXT,
        reason TEXT,
        moderator TEXT,
        timestamp INTEGER,
        duration INTEGER,
        expiresAt INTEGER,
        groupId TEXT,
        createdAt INTEGER,
        updatedAt INTEGER
      );

      -- ai_sessions table
      CREATE TABLE IF NOT EXISTS ai_sessions (
        id TEXT PRIMARY KEY,
        jid TEXT,
        data TEXT,
        updated_at INTEGER
      );
    `,
  },
  {
    version: 22,
    name: 'fix_persistence_tables_columns',
    up: `
      ALTER TABLE reminders ADD COLUMN id TEXT;
      ALTER TABLE reminders ADD COLUMN createdAt INTEGER;
      ALTER TABLE reminders ADD COLUMN updatedAt INTEGER;
      
      ALTER TABLE polls ADD COLUMN id TEXT;
      ALTER TABLE polls ADD COLUMN createdAt INTEGER;
      ALTER TABLE polls ADD COLUMN updatedAt INTEGER;
      
      ALTER TABLE listas ADD COLUMN id TEXT;
      ALTER TABLE listas ADD COLUMN createdAt INTEGER;
      ALTER TABLE listas ADD COLUMN updatedAt INTEGER;
    `,
  },
  {
    version: 23,
    name: 'add_quiz_stats_column',
    up: '',
    custom: (db: DatabaseSync): void => {
      // ADD COLUMN is not idempotent in SQLite: check before altering.
      const existing = db
        .prepare('PRAGMA table_info(users)')
        .all()
        .map(row => String((row as { name: unknown }).name));
      if (existing.length > 0 && !existing.includes('quizStats')) {
        db.exec('ALTER TABLE users ADD COLUMN quizStats TEXT');
      }
    },
  },
  {
    version: 24,
    name: 'add_bot_runtime_state_missing_columns',
    up: '',
    custom: (db: DatabaseSync): void => {
      // Columns used by RuntimeStateRepository (Watchdog/Recovery/Quarantine)
      // that were never created by migration v9.
      const existing = db
        .prepare('PRAGMA table_info(bot_runtime_state)')
        .all()
        .map(row => String((row as { name: unknown }).name));
      if (existing.length === 0) return;
      const additions: Array<[string, string]> = [
        ['error_count_total', 'INTEGER DEFAULT 0'],
        ['messages_total', 'INTEGER DEFAULT 0'],
        ['quarantined_until', 'TEXT'],
        ['quarantine_count', 'INTEGER DEFAULT 0'],
      ];
      for (const [column, definition] of additions) {
        if (!existing.includes(column)) {
          db.exec(`ALTER TABLE bot_runtime_state ADD COLUMN ${column} ${definition}`);
        }
      }
    },
  },
  {
    version: 25,
    name: 'create_nsfw_toggle_table',
    up: `
      CREATE TABLE IF NOT EXISTS nsfw_toggle (
        key TEXT PRIMARY KEY,
        data TEXT
      );
    `,
  },
  {
    version: 26,
    name: 'create_game_state_table',
    up: `
      CREATE TABLE IF NOT EXISTS game_state (
        key TEXT PRIMARY KEY,
        data TEXT
      );
    `,
  },
  {
    version: 27,
    name: 'create_legacy_migrations_table',
    up: `
      CREATE TABLE IF NOT EXISTS legacy_migrations (
        id TEXT PRIMARY KEY,
        applied_at INTEGER NOT NULL
      );
    `,
  },
  {
    version: 28,
    name: 'processed_messages_composite_key_and_indexes',
    up: `
      -- The old primary key was message_id alone, so a second bot recording the
      -- same message replaced the first bot's row: one of them lost its dedup
      -- entry and replayed commands after a reconnect. Dedup is per bot, so the
      -- pair is the key.
      CREATE TABLE IF NOT EXISTS processed_messages_v2 (
        message_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        processed_at TEXT NOT NULL,
        PRIMARY KEY (message_id, bot_id)
      );
      INSERT OR IGNORE INTO processed_messages_v2 (message_id, bot_id, processed_at)
        SELECT message_id, bot_id, processed_at FROM processed_messages;
      DROP TABLE processed_messages;
      ALTER TABLE processed_messages_v2 RENAME TO processed_messages;

      -- Per-bot retention and the MAX(processed_at) watermark.
      CREATE INDEX IF NOT EXISTS idx_processed_messages_bot_time
        ON processed_messages(bot_id, processed_at);
      CREATE INDEX IF NOT EXISTS idx_processed_messages_time
        ON processed_messages(processed_at);

      -- Moderation history is always read filtered by user or group, sorted by
      -- timestamp, so the composite indexes cover filter and order together.
      CREATE INDEX IF NOT EXISTS idx_moderation_logs_user
        ON moderation_logs(userId, timestamp);
      CREATE INDEX IF NOT EXISTS idx_moderation_logs_group
        ON moderation_logs(groupId, timestamp);

      -- Active mutes per group and the expiry sweep.
      CREATE INDEX IF NOT EXISTS idx_mutes_group
        ON mutes(groupId, expiresAt);
      CREATE INDEX IF NOT EXISTS idx_mutes_expires
        ON mutes(expiresAt);
    `,
  },
  {
    version: 29,
    name: 'create_sticker_metrics_snapshots',
    up: `
      -- The canary needs evidence that survives restarts. One row per hourly
      -- snapshot keeps the 5 -> 50 -> 100 rollout auditable without storing
      -- every sticker.
      CREATE TABLE IF NOT EXISTS sticker_metrics_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at INTEGER NOT NULL,
        engine TEXT NOT NULL,
        canary_percent INTEGER NOT NULL,
        sample_count INTEGER NOT NULL,
        duration_p50 REAL NOT NULL,
        duration_p95 REAL NOT NULL,
        duration_p99 REAL NOT NULL,
        failure_count INTEGER NOT NULL,
        failure_rate REAL NOT NULL,
        fallback_count INTEGER NOT NULL,
        fallback_rate REAL NOT NULL,
        rust_count INTEGER NOT NULL,
        ts_count INTEGER NOT NULL,
        output_p95 INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sticker_snapshots_captured
        ON sticker_metrics_snapshots(captured_at);
    `,
  },
];

export interface QueryResult {
  /** Rows affected by the statement. */
  changes: number;
  /** Rowid of the last inserted row. */
  lastInsertRowid: number;
}

export interface QueryOptions {
  params?: unknown[];
}

/** Values accepted by `node:sqlite` bound parameters. */
type SqlValue = string | number | bigint | null | Uint8Array;

/**
 * Singleton wrapper around a SQLite database opened with `node:sqlite`.
 *
 * WAL mode is enabled on open, so every committed statement is already on disk:
 * there is no export timer, no dirty flag and no whole-file rewrite. `forceSave`
 * only checkpoints the WAL to keep the main file compact before shutdown.
 */
class DatabaseManager {
  private static _instance: DatabaseManager;
  private db: DatabaseSync | null = null;
  private config: DatabaseConfig;
  private _initialized = false;

  private constructor(config: DatabaseConfig = {}) {
    this.config = {
      path: DEFAULT_DATABASE_PATH,
      mustExist: false,
      ...config,
    };
  }

  static getInstance(config?: DatabaseConfig): DatabaseManager {
    if (!DatabaseManager._instance) {
      DatabaseManager._instance = new DatabaseManager(config);
    }
    return DatabaseManager._instance;
  }

  /** Builds an independent manager, for tests and tooling that need their own file. */
  static create(config?: DatabaseConfig): DatabaseManager {
    return new DatabaseManager(config);
  }

  async initialize(): Promise<void> {
    if (this._initialized) return;

    try {
      const dbPath = this.config.path ?? DEFAULT_DATABASE_PATH;

      if (!existsSync(dbPath)) {
        if (this.config.mustExist) {
          throw new Error(`Database file not found: ${dbPath}`);
        }
        mkdirSync(dirname(dbPath), { recursive: true });
      }

      this.db = new DatabaseSync(dbPath);
      this.applyPragmas();
      await this.runMigrations();
      this._initialized = true;
      logger.debug('✅ Database initialized');
    } catch (error) {
      logError('[Database] Initialization failed', error);
      throw error;
    }
  }

  /**
   * WAL keeps readers and the writer from blocking each other and makes every
   * commit durable without a manual flush. `busy_timeout` absorbs the brief
   * lock contention of concurrent repositories.
   */
  private applyPragmas(): void {
    if (!this.db) return;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
  }

  /**
   * Applies every migration whose version is not yet recorded in `_migrations`.
   * Each migration is recorded only after it succeeds, so a failing migration is
   * retried on the next boot rather than being silently skipped.
   */
  private async runMigrations(): Promise<void> {
    if (!this.db) return;

    try {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS _migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);

      const applied = this.db
        .prepare('SELECT version FROM _migrations ORDER BY version')
        .all()
        .map(row => Number((row as { version: unknown }).version));

      for (const migration of MIGRATIONS) {
        if (applied.includes(migration.version)) continue;

        logger.debug(`🔄 Running migration v${migration.version}: ${migration.name}`);
        if (migration.custom) {
          migration.custom(this.db);
        } else {
          this.db.exec(migration.up);
        }
        this.db
          .prepare('INSERT INTO _migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.version, migration.name, new Date().toISOString());
        logger.debug(`✅ Migration v${migration.version} applied successfully`);
      }
    } catch (error) {
      logError('[Database] Migration failed', error);
      throw error;
    }
  }

  /**
   * Checkpoints the WAL into the main database file. Statements are already
   * durable; this only keeps the `-wal` sidecar from growing between restarts.
   */
  forceSave(): void {
    if (!this.db) return;
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch (error) {
      logger.debug('[Database] WAL checkpoint failed:', error);
    }
  }

  /**
   * Runs a mutating statement.
   * @throws If the engine is not initialized or the SQL fails.
   */
  query(sql: string, options: QueryOptions = {}): QueryResult {
    if (!this.db) throw new Error('Database not initialized');

    try {
      const statement = this.db.prepare(sql);
      const params = (options.params ?? []) as SqlValue[];
      const result = statement.run(...params);

      return {
        changes: Number(result.changes),
        lastInsertRowid: Number(result.lastInsertRowid),
      };
    } catch (error) {
      logError('[Database] Query failed', error);
      throw error;
    }
  }

  /** Reads a single row, or null when there is no match. */
  fetchOne<T>(sql: string, options: QueryOptions = {}): T | null {
    if (!this.db) throw new Error('Database not initialized');

    try {
      const statement = this.db.prepare(sql);
      const params = (options.params ?? []) as SqlValue[];
      const row = statement.get(...params);
      return (row as T | undefined) ?? null;
    } catch (error) {
      logError('[Database] fetchOne failed', error);
      return null;
    }
  }

  /** Reads every matching row; returns an empty array when there are none or on error. */
  fetchAll<T>(sql: string, options: QueryOptions = {}): T[] {
    if (!this.db) throw new Error('Database not initialized');

    try {
      const statement = this.db.prepare(sql);
      const params = (options.params ?? []) as SqlValue[];
      return statement.all(...params) as T[];
    } catch (error) {
      logError('[Database] fetchAll failed', error);
      return [];
    }
  }

  /** Checkpoints pending WAL pages and releases the engine. */
  close(): void {
    if (this.db) {
      this.forceSave();
      this.db.close();
      this.db = null;
    }
    this._initialized = false;
    logger.info('🔒 Database closed');
  }

  isInitialized(): boolean {
    return this._initialized;
  }

  /**
   * Writes a consistent snapshot of the live database to `destination`.
   *
   * `VACUUM INTO` reads through the current connection, so it includes every
   * committed row and produces a defragmented file that can be opened directly.
   * It refuses to overwrite an existing file, which makes timestamped backups
   * the natural caller.
   *
   * @param destination Absolute or relative path of the new SQLite file.
   * @throws Error when the database is not initialized.
   * @throws SQLite errors (for example, destination already exists).
   */
  backupTo(destination: string): void {
    if (!this.db) throw new Error('Database not initialized');
    this.db.prepare('VACUUM INTO ?').run(destination);
  }

  isSQLite(): boolean {
    return true;
  }

  getDb(): DatabaseSync {
    if (!this.db) throw new Error('Database not initialized');
    return this.db;
  }
}

let _dbManager: DatabaseManager;

/** Opens the database and runs migrations. Must run before any repository call. */
export async function initializeDatabase(config?: DatabaseConfig): Promise<void> {
  _dbManager = DatabaseManager.getInstance(config);
  await _dbManager.initialize();
}

/**
 * Bootstraps the SQLite engine only when no live instance exists yet.
 *
 * index.ts owns the startup bootstrap (SubBotDatabase and repositories
 * consume the engine from there); this helper lets ServiceManager reuse
 * the same instance without re-running the bootstrap, while staying
 * usable standalone (tests, panel tooling).
 */
export async function ensureDatabaseInitialized(config?: DatabaseConfig): Promise<void> {
  if (_dbManager?.isInitialized()) return;
  await initializeDatabase(config);
}

export function getDatabase(): DatabaseManager {
  if (!_dbManager) {
    throw new Error('Database not initialized. Call initializeDatabase() first.');
  }
  return _dbManager;
}

export function getDbManager(): DatabaseManager | undefined {
  return _dbManager;
}

export { DatabaseManager };

export default DatabaseManager;
