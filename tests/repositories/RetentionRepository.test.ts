/**
 * RetentionRepository.test.ts
 *
 * Retention windows are enforced per table against a real SQLite file.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDatabase, initializeDatabase } from '../../src/repositories/Database.js';
import {
  RETENTION_WINDOWS_MS,
  retentionRepository,
} from '../../src/repositories/RetentionRepository.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('RetentionRepository', () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-retention-'));
    await initializeDatabase({ path: join(dir, 'orbit.db') });
  });

  afterAll(() => {
    getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('deletes only rows older than their table window', () => {
    const now = Date.now();
    const db = getDatabase();

    const insertProcessed = (messageId: string, processedAt: string): void => {
      db.query(
        'INSERT INTO processed_messages (message_id, bot_id, processed_at) VALUES (?, ?, ?)',
        {
          params: [messageId, 'bot-a', processedAt],
        },
      );
    };
    insertProcessed(
      'old-processed',
      new Date(now - RETENTION_WINDOWS_MS.processedMessages - DAY_MS).toISOString(),
    );
    insertProcessed(
      'fresh-processed',
      new Date(now - RETENTION_WINDOWS_MS.processedMessages + DAY_MS).toISOString(),
    );

    const insertLog = (id: string, timestamp: number): void => {
      db.query('INSERT INTO moderation_logs (id, userId, action, timestamp) VALUES (?, ?, ?, ?)', {
        params: [id, 'user-a', 'mute', timestamp],
      });
    };
    insertLog('old-log', now - RETENTION_WINDOWS_MS.moderationLogs - DAY_MS);
    insertLog('fresh-log', now - RETENTION_WINDOWS_MS.moderationLogs + DAY_MS);

    const result = retentionRepository.purge(now);

    expect(result).toEqual({ processedMessages: 1, moderationLogs: 1 });
    expect(
      db.fetchOne<{ id: string }>("SELECT id FROM moderation_logs WHERE id = 'old-log'"),
    ).toBeNull();
    expect(
      db.fetchOne<{ id: string }>("SELECT id FROM moderation_logs WHERE id = 'fresh-log'"),
    ).not.toBeNull();
    expect(
      db.fetchOne<{ message_id: string }>(
        "SELECT message_id FROM processed_messages WHERE message_id = 'old-processed'",
      ),
    ).toBeNull();
  });

  it('exposes the documented windows in days', () => {
    expect(RETENTION_WINDOWS_MS.processedMessages).toBe(7 * DAY_MS);
    expect(RETENTION_WINDOWS_MS.moderationLogs).toBe(90 * DAY_MS);
  });
});
