/**
 * SQLiteAdapter.test.ts
 *
 * Integration tests for the document-to-SQL translation layer. The important
 * cases are the two storage shapes:
 *
 * - Flat records (`users`, `groups`) map field-by-field to table columns.
 * - Blob collections (`system:reminders`, `game_state`, `nsfw_toggle`) keep one
 *   JSON document per key in `(key, data)` and must round-trip the whole value,
 *   not the wrapper row.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/repositories/Database.js';
import { SQLiteAdapter } from '../../src/services/database/SQLiteAdapter.js';

describe('SQLiteAdapter', () => {
  let dir: string;
  let manager: DatabaseManager;
  let adapter: SQLiteAdapter;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-adapter-'));
    manager = DatabaseManager.create({ path: join(dir, 'orbit.db') });
    await manager.initialize();
    adapter = new SQLiteAdapter(() => manager);
  });

  afterEach(() => {
    manager.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a flat record and ignores fields without a column', async () => {
    await adapter.set('users', 'u1@s.whatsapp.net', {
      jid: 'u1@s.whatsapp.net',
      name: 'Ada',
      level: 3,
      notAColumn: 'ignored',
    });

    await expect(adapter.get('users', 'u1@s.whatsapp.net')).resolves.toMatchObject({
      jid: 'u1@s.whatsapp.net',
      name: 'Ada',
      level: 3,
    });
  });

  it('round-trips a blob collection as the original document', async () => {
    const reminders = {
      'R-1': { id: 'R-1', message: 'hola', triggerAt: 1_700_000_000_000 },
      'R-2': { id: 'R-2', message: 'adios', triggerAt: 1_700_000_100_000 },
    };

    await adapter.set('system:reminders', 'data', reminders);

    await expect(adapter.get('system:reminders', 'data')).resolves.toEqual(reminders);
    await expect(adapter.getAll('system:reminders')).resolves.toEqual([reminders]);
  });

  it('round-trips the game state and NSFW toggle blobs', async () => {
    const gameState = {
      marketOffers: [{ id: 'offer-1', itemId: 'sword', price: 10 }],
      userMissions: [],
      activeCombats: [],
      loans: [],
      savedAt: 1_700_000_000_000,
    };
    const nsfw = {
      key: 'global',
      scope: 'global',
      enabled: true,
      changedBy: 'owner',
      changedAt: 5,
    };

    await adapter.set('game_state', 'state', gameState);
    await adapter.set('nsfw_toggle', 'global', nsfw);

    await expect(adapter.get('game_state', 'state')).resolves.toEqual(gameState);
    await expect(adapter.get('nsfw_toggle', 'global')).resolves.toEqual(nsfw);
  });

  it('importRecord preserves the original timestamps', async () => {
    await adapter.importRecord('users', 'u2@s.whatsapp.net', {
      jid: 'u2@s.whatsapp.net',
      name: 'Lin',
      createdAt: 111,
      updatedAt: 222,
    });

    expect(
      manager.fetchOne<{ createdAt: number; updatedAt: number }>(
        'SELECT createdAt, updatedAt FROM users WHERE jid = ?',
        { params: ['u2@s.whatsapp.net'] },
      ),
    ).toEqual({ createdAt: 111, updatedAt: 222 });
  });

  it('reports which collections have a physical table', () => {
    expect(adapter.supportsCollection('users')).toBe(true);
    expect(adapter.supportsCollection('system:reminders')).toBe(true);
    expect(adapter.supportsCollection('game_state')).toBe(true);
    expect(adapter.supportsCollection('legacy_json_only')).toBe(false);
  });
});
