/**
 * Database.sqlite.test.ts
 *
 * Integration tests for the node:sqlite engine: WAL mode, migrations, query
 * helpers and write-through durability across a reopen.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/repositories/Database.js';

describe('DatabaseManager (node:sqlite)', () => {
  let dir: string;
  let dbPath: string;
  let manager: DatabaseManager;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-db-'));
    // Nested path: initialize must create the missing parent directory.
    dbPath = join(dir, 'nested', 'orbit.db');
    manager = DatabaseManager.create({ path: dbPath });
    await manager.initialize();
  });

  afterAll(() => {
    manager.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the schema, the parent directory and WAL mode', () => {
    const mode = manager.fetchOne<{ journal_mode: string }>('PRAGMA journal_mode');
    expect(mode?.journal_mode).toBe('wal');

    const tables = manager
      .fetchAll<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map(row => row.name);
    expect(tables).toContain('users');
    expect(tables).toContain('groups');
    expect(tables).toContain('nsfw_toggle');
    expect(tables).toContain('game_state');
    expect(tables).toContain('legacy_migrations');
    expect(tables).toContain('_migrations');
  });

  it('records every migration exactly once', () => {
    const applied = manager.fetchAll<{ version: number }>(
      'SELECT version FROM _migrations ORDER BY version',
    );
    expect(applied.length).toBeGreaterThan(20);
    expect(new Set(applied.map(row => row.version)).size).toBe(applied.length);
  });

  it('keys processed messages by bot, not by message alone', () => {
    const columns = manager.fetchAll<{ name: string; pk: number }>(
      'PRAGMA table_info(processed_messages)',
    );
    const primaryKey = columns.filter(column => column.pk > 0).map(column => column.name);

    expect(primaryKey.sort()).toEqual(['bot_id', 'message_id']);
  });

  it('creates the moderation and mute indexes used by their queries', () => {
    const indexes = manager
      .fetchAll<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
      .map(row => row.name);

    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_moderation_logs_user',
        'idx_moderation_logs_group',
        'idx_mutes_group',
        'idx_mutes_expires',
        'idx_processed_messages_bot_time',
      ]),
    );
  });

  it('applies the custom column-checking migrations', () => {
    const userColumns = manager
      .fetchAll<{ name: string }>('PRAGMA table_info(users)')
      .map(row => row.name);
    expect(userColumns).toContain('quizStats');

    const runtimeColumns = manager
      .fetchAll<{ name: string }>('PRAGMA table_info(bot_runtime_state)')
      .map(row => row.name);
    expect(runtimeColumns).toEqual(
      expect.arrayContaining([
        'error_count_total',
        'messages_total',
        'quarantined_until',
        'quarantine_count',
      ]),
    );
  });

  it('roundtrips bound parameters through query/fetchOne/fetchAll', () => {
    const inserted = manager.query('INSERT INTO users (jid, name, level, xp) VALUES (?, ?, ?, ?)', {
      params: ['u1@test', 'Ada', 3, 42],
    });
    expect(inserted.changes).toBe(1);
    expect(inserted.lastInsertRowid).toBeGreaterThan(0);

    expect(
      manager.fetchOne<{ name: string; level: number }>(
        'SELECT name, level FROM users WHERE jid = ?',
        { params: ['u1@test'] },
      ),
    ).toEqual({ name: 'Ada', level: 3 });

    manager.query('INSERT INTO users (jid, name, level) VALUES (?, ?, ?)', {
      params: ['u2@test', 'Lin', 1],
    });
    const all = manager.fetchAll<{ jid: string }>('SELECT jid FROM users ORDER BY jid');
    expect(all.map(row => row.jid)).toEqual(['u1@test', 'u2@test']);
  });

  it('returns null/[] instead of throwing on read errors', () => {
    expect(manager.fetchOne('SELECT * FROM does_not_exist')).toBeNull();
    expect(manager.fetchAll('SELECT * FROM does_not_exist')).toEqual([]);
  });

  it('persists committed writes across a reopen (write-through WAL)', async () => {
    manager.close();

    const reopened = DatabaseManager.create({ path: dbPath });
    await reopened.initialize();
    expect(
      reopened.fetchOne<{ name: string }>('SELECT name FROM users WHERE jid = ?', {
        params: ['u1@test'],
      }),
    ).toEqual({ name: 'Ada' });
    reopened.close();

    // Leave a live manager for afterAll, like the singleton in production.
    manager = DatabaseManager.create({ path: dbPath });
    await manager.initialize();
  });

  it('fails when mustExist is set and the file is missing', async () => {
    const missing = DatabaseManager.create({ path: join(dir, 'missing.db'), mustExist: true });
    await expect(missing.initialize()).rejects.toThrow(/not found/);
  });
});
