/**
 * database/SQLiteAdapter.ts
 *
 * Maps the document-style IDatabase API onto the relational schema in
 * repositories/Database.ts.
 *
 * Two translation layers make this work:
 * - Collection names are mapped to physical table names (see TABLE_NAME_MAP),
 *   because a few collections are namespaced (e.g. `system:reminders`).
 * - Each table's primary-key column is looked up in COLLECTION_KEY_COLUMN, since
 * it varies (`jid`, `key`, `slot_number`, ...).
 *
 * Objects are stored JSON-encoded in TEXT columns and transparently re-parsed on
 * read. Writes are filtered against the table's real columns, so a field added
 * to a TypeScript type but not yet migrated is silently ignored instead of
 * producing invalid SQL.
 *
 * Tables shaped exactly like `(key TEXT PRIMARY KEY, data TEXT)` are treated as
 * blob collections: the whole value is JSON-encoded in `data` and returned
 * as-is on read. `system:reminders`, `system:polls`, `game:listas`,
 * `game_state` and `nsfw_toggle` use that shape because their consumers store
 * one document per key instead of a flat record.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

import { Database, type PaginatedResult } from './Database.js';
import { getDatabase, type DatabaseManager } from '@/repositories/Database.js';

/** Logical collection name -> physical table name. */
const TABLE_NAME_MAP: Record<string, string> = {
  'system:reminders': 'reminders',
  'system:polls': 'polls',
  'game:listas': 'listas',
  bans: 'bans',
  mutes: 'mutes',
  moderation_logs: 'moderation_logs',
};

/** Collection name -> the column holding its primary key. */
const COLLECTION_KEY_COLUMN: Record<string, string> = {
  users: 'jid',
  groups: 'jid',
  orbit_toggle: 'key',
  reports: 'id',
  reminders: 'key',
  polls: 'key',
  listas: 'key',
  nsfw_toggle: 'key',
  game_state: 'key',
  legacy_migrations: 'id',
  bans: 'id',
  mutes: 'id',
  moderation_logs: 'id',
  ai_sessions: 'id',
  subbots: 'id',
  subbot_slots: 'slot_number',
  cooldowns: 'id',
  locks: 'key',
  jobs: 'id',
  anticall_config: 'id',
  anticall_blocked_users: 'id',
  bot_runtime_state: 'bot_id',
  health_events: 'id',
  orchestrator_state: 'id',
  processed_messages: 'message_id',
};

export class SQLiteAdapter extends Database {
  /**
   * The engine is owned by repositories/Database.ts and opened during startup,
   * so this adapter never has its own connection state to track.
   */
  protected connected = true;
  private readonly tableColumnsCache = new Map<string, string[]>();

  /**
   * @param resolveManager Returns the engine that owns the connection. It
   *   defaults to the process-wide manager; tests inject their own to isolate
   *   each database file without touching global state.
   */
  constructor(private readonly resolveManager: () => DatabaseManager = getDatabase) {
    super();
  }

  private getDb(): DatabaseManager {
    return this.resolveManager();
  }

  /** No-op: the shared engine is already open by the time this runs. */
  async connect(): Promise<void> {}

  /** Flushes pending WAL pages before shutdown; statements are already durable. */
  async disconnect(): Promise<void> {
    this.getDb().forceSave();
  }

  isConnected(): boolean {
    return true;
  }

  /** Physical table name for a collection, defaulting to the collection name. */
  private getTableName(collection: string): string {
    return TABLE_NAME_MAP[collection] || collection;
  }

  /** Primary-key column for a collection, defaulting to `id`. */
  private getKeyColumn(collection: string): string {
    if (this.isBlobCollection(collection)) return 'key';
    return COLLECTION_KEY_COLUMN[collection] || 'id';
  }

  /** True when the collection has a physical table in the current schema. */
  supportsCollection(collection: string): boolean {
    return this.getTableColumns(this.getTableName(collection)).length > 0;
  }

  /**
   * Blob tables hold one JSON document in `data` instead of a flat record.
   * They are recognised by shape, so a future table with the same two columns
   * gets the same behaviour without another allow-list to maintain.
   */
  private isBlobCollection(collection: string): boolean {
    const columns = this.getTableColumns(this.getTableName(collection));
    return columns.includes('key') && columns.includes('data');
  }

  /**
   * Rehydrates JSON-encoded columns on read.
   *
   * Only strings that start with `[` or `{` are parsed, so ordinary text columns
   * are left untouched; unparsable content is returned as-is rather than lost.
   * Keys that could pollute the prototype chain (`__proto__`, `constructor`,
   * `prototype`) are dropped, since filter keys come from caller input.
   */
  private parseJsonFields(obj: Record<string, unknown>): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) {
        continue;
      }
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (value === undefined) {
        continue;
      }
      if (value === null) {
        result[key] = null;
        continue;
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('[')) {
          try {
            result[key] = JSON.parse(value);
          } catch {
            result[key] = value;
          }
        } else if (trimmed.startsWith('{')) {
          try {
            result[key] = JSON.parse(value);
          } catch {
            result[key] = value;
          }
        } else {
          result[key] = value;
        }
      } else {
        result[key] = value;
      }
    }
    return result;
  }

  /** Converts a stored row back into the value callers originally wrote. */
  private deserializeRow<T>(collection: string, row: Record<string, unknown>): T {
    if (this.isBlobCollection(collection)) {
      return this.parseJsonFields({ data: row['data'] })['data'] as T;
    }
    return this.parseJsonFields(row) as T;
  }

  /** Reads one row by primary key. */
  async get<T>(collection: string, key: string): Promise<T | null> {
    const table = this.getTableName(collection);
    const keyCol = this.getKeyColumn(collection);
    const result = this.getDb().fetchOne<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE ${keyCol} = ?`,
      { params: [key] },
    );
    if (!result) return null;
    return this.deserializeRow<T>(collection, result);
  }

  /**
   * Real column names for a table, via PRAGMA.
   * Cached because the schema only changes at startup, before any adapter call.
   */
  private getTableColumns(table: string): string[] {
    const cached = this.tableColumnsCache.get(table);
    if (cached) return cached;

    try {
      const columns = this.getDb()
        .fetchAll<{ name: string }>(`PRAGMA table_info(${table})`)
        .map(col => col.name);
      this.tableColumnsCache.set(table, columns);
      return columns;
    } catch {
      return [];
    }
  }

  /** Builds the row to persist; imports skip the timestamp refresh. */
  private buildRow(
    collection: string,
    key: string,
    value: unknown,
    touchTimestamps: boolean,
  ): Record<string, unknown> {
    const keyCol = this.getKeyColumn(collection);
    const row: Record<string, unknown> = this.isBlobCollection(collection)
      ? { [keyCol]: key, data: value }
      : { ...(value as Record<string, unknown>), [keyCol]: key };

    if (touchTimestamps) {
      const now = Date.now();
      row['updatedAt'] = now;
      if (!row['createdAt']) {
        row['createdAt'] = now;
      }
    }
    return row;
  }

  /** Filters a row to real columns and JSON-encodes nested values. */
  private encodeRow(
    collection: string,
    row: Record<string, unknown>,
  ): { names: string[]; values: unknown[] } {
    const columns = this.getTableColumns(this.getTableName(collection));
    const filtered = Object.fromEntries(
      Object.entries(row).filter(([column]) => columns.includes(column)),
    );
    const names = Object.keys(filtered);
    const values = names.map(column => {
      const value = filtered[column];
      if (value === undefined || value === null) return null;
      if (typeof value === 'object') return JSON.stringify(value);
      return value;
    });
    return { names, values };
  }

  /** Inserts or replaces a row; shared by normal writes and legacy imports. */
  private writeRow(
    collection: string,
    key: string,
    value: unknown,
    touchTimestamps: boolean,
  ): void {
    const row = this.buildRow(collection, key, value, touchTimestamps);
    const { names, values } = this.encodeRow(collection, row);
    if (names.length === 0) return;

    const placeholders = names.map(() => '?').join(', ');
    const table = this.getTableName(collection);
    this.getDb().query(
      `INSERT OR REPLACE INTO ${table} (${names.join(', ')}) VALUES (${placeholders})`,
      { params: values },
    );
  }

  /**
   * Inserts or replaces a row.
   *
   * Unknown fields are filtered out against the live schema, timestamps are
   * maintained automatically, and objects are JSON-encoded. This is a full
   * replace, not a merge: fields absent from `value` are cleared.
   */
  async set<T>(collection: string, key: string, value: T): Promise<void> {
    this.writeRow(collection, key, value, true);
  }

  /**
   * Writes a value during a legacy import, preserving its original timestamps.
   * Unlike `set`, it does not pretend the record was updated just now.
   */
  async importRecord<T>(collection: string, key: string, value: T): Promise<void> {
    this.writeRow(collection, key, value, false);
  }

  /** Deletes a row. Always reports success (the row may simply not have existed). */
  async delete(collection: string, key: string): Promise<boolean> {
    const table = this.getTableName(collection);
    const keyCol = this.getKeyColumn(collection);
    this.getDb().query(`DELETE FROM ${table} WHERE ${keyCol} = ?`, { params: [key] });
    return true;
  }

  /** Existence check by primary key. */
  async has(collection: string, key: string): Promise<boolean> {
    const table = this.getTableName(collection);
    const keyCol = this.getKeyColumn(collection);
    const result = this.getDb().fetchOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM ${table} WHERE ${keyCol} = ?`,
      { params: [key] },
    );
    return (result?.cnt ?? 0) > 0;
  }

  /**
   * Rows matching a shallow equality filter.
   * Undefined/null filter values are ignored; an empty filter returns everything.
   */
  async find<T>(collection: string, filter: Record<string, unknown>): Promise<T[]> {
    const table = this.getTableName(collection);
    const filterKeys = Object.keys(filter).filter(
      k => filter[k] !== undefined && filter[k] !== null,
    );
    const conditions = filterKeys.map(key => `${key} = ?`).join(' AND ');
    const values = filterKeys.map(k => {
      const v = filter[k];
      if (typeof v === 'object') return JSON.stringify(v);
      return v;
    });

    if (!conditions) {
      return this.getAll<T>(collection);
    }

    const results = this.getDb().fetchAll<Record<string, unknown>>(
      `SELECT * FROM ${table} WHERE ${conditions}`,
      { params: values },
    );
    return results.map(r => this.deserializeRow<T>(collection, r));
  }

  /** First row matching the filter, or null. */
  async findOne<T>(collection: string, filter: Record<string, unknown>): Promise<T | null> {
    const results = await this.find<T>(collection, filter);
    return results[0] || null;
  }

  /**
   * Applies a partial update, refreshing `updatedAt`.
   * Unlike `set`, fields absent from `updates` are left untouched.
   */
  async update<T>(collection: string, key: string, updates: Partial<T>): Promise<void> {
    const table = this.getTableName(collection);
    const keyCol = this.getKeyColumn(collection);
    const updateData = updates as Record<string, unknown>;

    const setClauses = Object.keys(updateData)
      .map(key => `${key} = ?`)
      .join(', ');

    const values = Object.values(updateData).map(v => {
      if (v === undefined || v === null) return null;
      if (typeof v === 'object') return JSON.stringify(v);
      return v;
    });

    const sql = `UPDATE ${table} SET ${setClauses}, updatedAt = ? WHERE ${keyCol} = ?`;
    this.getDb().query(sql, { params: [...values, Date.now(), key] });
  }

  /** Every row in the collection. */
  async getAll<T>(collection: string): Promise<T[]> {
    const table = this.getTableName(collection);
    const results = this.getDb().fetchAll<Record<string, unknown>>(`SELECT * FROM ${table}`);
    return results.map(r => this.deserializeRow<T>(collection, r));
  }

  /** Every primary key in the collection. */
  async keys(collection: string): Promise<string[]> {
    const table = this.getTableName(collection);
    const keyCol = this.getKeyColumn(collection);
    const results = this.getDb().fetchAll<{ key: string }>(`SELECT ${keyCol} as key FROM ${table}`);
    return results.map(r => r.key);
  }

  /**
   * Paginated, sorted and filtered read.
   * Issues a separate COUNT so the caller gets the total without a second call.
   */
  async getPaginated<T>(
    collection: string,
    options?: {
      page?: number;
      limit?: number;
      sortBy?: string;
      sortOrder?: 'asc' | 'desc';
      filter?: Record<string, unknown>;
    },
  ): Promise<PaginatedResult<T>> {
    const table = this.getTableName(collection);
    const keyCol = this.getKeyColumn(collection);
    const page = options?.page ?? 1;
    const limit = options?.limit ?? 20;
    const sortBy = options?.sortBy || keyCol;
    const sortOrder = options?.sortOrder || 'asc';
    const filter = options?.filter || {};

    const filterKeys = Object.keys(filter).filter(
      k => filter[k] !== undefined && filter[k] !== null,
    );
    const whereClauses = filterKeys.map(key => `${key} = ?`);
    const where = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const params = filterKeys.map(k => {
      const v = filter[k];
      if (typeof v === 'object') return JSON.stringify(v);
      return v;
    });

    const countResult = this.getDb().fetchOne<{ cnt: number }>(
      where
        ? `SELECT COUNT(*) as cnt FROM ${table} ${where}`
        : `SELECT COUNT(*) as cnt FROM ${table}`,
      where ? { params } : undefined,
    );
    const total = countResult?.cnt ?? 0;

    const offset = (page - 1) * limit;
    const order = sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const rawItems =
      params.length > 0
        ? this.getDb().fetchAll<Record<string, unknown>>(
            `SELECT * FROM ${table} ${where} ORDER BY ${sortBy} ${order} LIMIT ? OFFSET ?`,
            { params: [...params, limit, offset] },
          )
        : this.getDb().fetchAll<Record<string, unknown>>(
            `SELECT * FROM ${table} ORDER BY ${sortBy} ${order} LIMIT ? OFFSET ?`,
            { params: [limit, offset] },
          );

    const items = rawItems.map(r => this.deserializeRow<T>(collection, r));

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      hasNext: page * limit < total,
      hasPrev: page > 1,
    };
  }

  /** Counts rows, optionally filtered. */
  async count(collection: string, filter?: Record<string, unknown>): Promise<number> {
    const table = this.getTableName(collection);
    const filterObj = filter || {};
    const filterKeys = Object.keys(filterObj).filter(
      k => filterObj[k] !== undefined && filterObj[k] !== null,
    );

    if (filterKeys.length === 0) {
      const result = this.getDb().fetchOne<{ cnt: number }>(`SELECT COUNT(*) as cnt FROM ${table}`);
      return result?.cnt ?? 0;
    }

    const conditions = filterKeys.map(key => `${key} = ?`).join(' AND ');
    const values = filterKeys.map(k => {
      const v = filterObj[k];
      if (typeof v === 'object') return JSON.stringify(v);
      return v;
    });
    const result = this.getDb().fetchOne<{ cnt: number }>(
      `SELECT COUNT(*) as cnt FROM ${table} WHERE ${conditions}`,
      { params: values },
    );
    return result?.cnt ?? 0;
  }

  /** Deletes every row in the collection. */
  async clear(collection: string): Promise<void> {
    const table = this.getTableName(collection);
    this.getDb().query(`DELETE FROM ${table}`);
  }

  /** Persists the in-memory database to disk. */
  async flush(): Promise<void> {
    this.getDb().forceSave();
  }
}

export const sqliteAdapter = new SQLiteAdapter();
