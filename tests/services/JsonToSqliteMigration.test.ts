/**
 * JsonToSqliteMigration.test.ts
 *
 * Covers the one-shot import of the removed JSON backend: happy path for flat
 * and blob collections, idempotency, missing/invalid files, backup rotation and
 * the transaction that prevents a partial import from being marked as applied.
 *
 * @author **Carlos G**
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/repositories/Database.js';
import {
  isLegacyJsonRequested,
  LEGACY_MIGRATION_ID,
  migrateLegacyJsonToSqlite,
} from '../../src/services/database/JsonToSqliteMigration.js';
import { SQLiteAdapter } from '../../src/services/database/SQLiteAdapter.js';

const TIMESTAMP = 1_700_000_000_000;

const LEGACY_DATA = {
  _meta: { version: 1 },
  users: {
    'u1@s.whatsapp.net': {
      jid: 'u1@s.whatsapp.net',
      name: 'Ada',
      createdAt: 111,
      updatedAt: 222,
    },
  },
  groups: {
    'g1@g.us': { jid: 'g1@g.us', name: 'Group' },
  },
  'system:reminders': {
    data: { 'R-1': { id: 'R-1', message: 'hola', triggerAt: TIMESTAMP } },
  },
  game_state: {
    state: {
      marketOffers: [],
      userMissions: [],
      activeCombats: [],
      loans: [],
      savedAt: TIMESTAMP,
    },
  },
  nsfw_toggle: {
    global: { key: 'global', scope: 'global', enabled: true, changedBy: 'owner', changedAt: 5 },
  },
  legacy_only: { anything: { value: 1 } },
};

describe('JsonToSqliteMigration', () => {
  let dir: string;
  let manager: DatabaseManager;
  let adapter: SQLiteAdapter;
  let jsonPath: string;
  let backupDir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-json-migration-'));
    manager = DatabaseManager.create({ path: join(dir, 'orbit.db') });
    await manager.initialize();
    adapter = new SQLiteAdapter(() => manager);
    jsonPath = join(dir, 'database.json');
    backupDir = join(dir, 'backups');
  });

  afterEach(() => {
    manager.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function writeLegacyFile(data: unknown = LEGACY_DATA): void {
    writeFileSync(jsonPath, JSON.stringify(data), 'utf-8');
  }

  function migrate() {
    return migrateLegacyJsonToSqlite({
      jsonPath,
      backupDir,
      adapter,
      manager,
      now: () => TIMESTAMP,
    });
  }

  it('imports flat and blob collections, skips unknown ones and backs up the file', async () => {
    writeLegacyFile();
    const original = readFileSync(jsonPath, 'utf-8');

    const report = await migrate();

    expect(report).toMatchObject({
      status: 'migrated',
      collections: 5,
      records: 5,
      skippedCollections: ['legacy_only'],
    });
    expect(report.backupPath).toBe(join(backupDir, `db_backup_${TIMESTAMP}.json`));
    expect(readFileSync(report.backupPath!, 'utf-8')).toBe(original);

    await expect(adapter.get('users', 'u1@s.whatsapp.net')).resolves.toMatchObject({
      jid: 'u1@s.whatsapp.net',
      name: 'Ada',
    });
    await expect(adapter.get('system:reminders', 'data')).resolves.toEqual(
      LEGACY_DATA['system:reminders'].data,
    );
    await expect(adapter.get('game_state', 'state')).resolves.toEqual(LEGACY_DATA.game_state.state);
    await expect(adapter.get('nsfw_toggle', 'global')).resolves.toEqual(
      LEGACY_DATA.nsfw_toggle.global,
    );
  });

  it('preserves the original createdAt/updatedAt values', async () => {
    writeLegacyFile();
    await migrate();

    expect(
      manager.fetchOne<{ createdAt: number; updatedAt: number }>(
        'SELECT createdAt, updatedAt FROM users WHERE jid = ?',
        { params: ['u1@s.whatsapp.net'] },
      ),
    ).toEqual({ createdAt: 111, updatedAt: 222 });
  });

  it('runs only once, even if the legacy file stays on disk', async () => {
    writeLegacyFile();
    await migrate();

    const second = await migrate();

    expect(second).toEqual({
      status: 'already-applied',
      collections: 0,
      records: 0,
      skippedCollections: [],
    });
    expect(
      manager.fetchOne('SELECT id FROM legacy_migrations WHERE id = ?', {
        params: [LEGACY_MIGRATION_ID],
      }),
    ).not.toBeNull();
  });

  it('reports a missing file without creating a backup', async () => {
    const report = await migrate();

    expect(report.status).toBe('missing');
    expect(existsSync(backupDir)).toBe(false);
  });

  it('backs up an invalid file and leaves the marker unset', async () => {
    writeFileSync(jsonPath, 'not json', 'utf-8');

    const report = await migrate();

    expect(report.status).toBe('invalid');
    expect(report.backupPath).toBeDefined();
    expect(existsSync(report.backupPath!)).toBe(true);
    expect(
      manager.fetchOne('SELECT id FROM legacy_migrations WHERE id = ?', {
        params: [LEGACY_MIGRATION_ID],
      }),
    ).toBeNull();
  });

  it('rolls back every row when a write fails mid-import', async () => {
    writeLegacyFile({ users: { u1: { name: 'Ada' }, u2: { name: 'Lin' } } });

    let writes = 0;
    class FailingAdapter extends SQLiteAdapter {
      override async importRecord<T>(collection: string, key: string, value: T): Promise<void> {
        writes++;
        if (writes === 2) throw new Error('disk full');
        await super.importRecord(collection, key, value);
      }
    }
    const failing = new FailingAdapter(() => manager);

    await expect(
      migrateLegacyJsonToSqlite({
        jsonPath,
        backupDir,
        adapter: failing,
        manager,
        now: () => TIMESTAMP,
      }),
    ).rejects.toThrow('disk full');

    await expect(adapter.get('users', 'u1')).resolves.toBeNull();
    expect(
      manager.fetchOne('SELECT id FROM legacy_migrations WHERE id = ?', {
        params: [LEGACY_MIGRATION_ID],
      }),
    ).toBeNull();
  });

  it('keeps only the five newest backups', async () => {
    mkdirSync(backupDir, { recursive: true });
    for (let i = 0; i < 7; i++) {
      writeFileSync(join(backupDir, `db_backup_${i}.json`), '{}', 'utf-8');
    }
    writeLegacyFile();

    await migrate();

    const remaining = readdirSync(backupDir)
      .filter(name => name.startsWith('db_backup_') && name.endsWith('.json'))
      .sort();
    expect(remaining).toHaveLength(5);
    expect(remaining).toContain(`db_backup_${TIMESTAMP}.json`);
    expect(remaining).not.toContain('db_backup_0.json');
    expect(remaining).not.toContain('db_backup_1.json');
  });
});

describe('isLegacyJsonRequested', () => {
  it('accepts the removed DB_TYPE=json so existing installs can migrate', () => {
    expect(isLegacyJsonRequested({ DB_TYPE: 'json' })).toBe(true);
    expect(isLegacyJsonRequested({ DB_TYPE: ' JSON ' })).toBe(true);
  });

  it('accepts the explicit MIGRATE_JSON_DB flag', () => {
    expect(isLegacyJsonRequested({ MIGRATE_JSON_DB: 'true' })).toBe(true);
    expect(isLegacyJsonRequested({ MIGRATE_JSON_DB: ' TRUE ' })).toBe(true);
  });

  it('ignores sqlite, mongodb and an unset environment', () => {
    expect(isLegacyJsonRequested({ DB_TYPE: 'sqlite' })).toBe(false);
    expect(isLegacyJsonRequested({ DB_TYPE: 'mongodb' })).toBe(false);
    expect(isLegacyJsonRequested({})).toBe(false);
  });
});
