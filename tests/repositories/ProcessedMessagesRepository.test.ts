/**
 * ProcessedMessagesRepository.test.ts
 *
 * Dedup ledger: per-bot keys, idempotent writes and retention pruning against a
 * real SQLite file.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, initializeDatabase } from '../../src/repositories/Database.js';
import { processedMessagesRepository } from '../../src/repositories/ProcessedMessagesRepository.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('ProcessedMessagesRepository', () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-processed-'));
    await initializeDatabase({ path: join(dir, 'orbit.db') });
  });

  beforeEach(() => {
    getDatabase().query('DELETE FROM processed_messages');
  });

  afterAll(() => {
    getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('keys rows by message and bot so one bot cannot overwrite another', () => {
    processedMessagesRepository.markProcessed('shared-message', 'bot-a');
    processedMessagesRepository.markProcessed('shared-message', 'bot-b');

    const rows = getDatabase().fetchAll(
      'SELECT bot_id FROM processed_messages WHERE message_id = ?',
      { params: ['shared-message'] },
    );

    expect(rows).toHaveLength(2);
    expect(processedMessagesRepository.isProcessed('shared-message', 'bot-a')).toBe(true);
    expect(processedMessagesRepository.isProcessed('shared-message', 'bot-b')).toBe(true);
  });

  it('keeps the first timestamp when the same message is replayed', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      processedMessagesRepository.markProcessed('replayed', 'bot-a');
      const first = getDatabase().fetchOne<{ processed_at: string }>(
        'SELECT processed_at FROM processed_messages WHERE message_id = ?',
        { params: ['replayed'] },
      );

      vi.setSystemTime(new Date('2026-01-01T00:05:00.000Z'));
      processedMessagesRepository.markProcessed('replayed', 'bot-a');

      const rows = getDatabase().fetchAll<{ processed_at: string }>(
        'SELECT processed_at FROM processed_messages WHERE message_id = ?',
        { params: ['replayed'] },
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].processed_at).toBe(first?.processed_at);
    } finally {
      vi.useRealTimers();
    }
  });

  it('purges entries past the retention window and keeps fresh ones', () => {
    const oldTimestamp = new Date(Date.now() - 8 * DAY_MS).toISOString();
    getDatabase().query(
      'INSERT INTO processed_messages (message_id, bot_id, processed_at) VALUES (?, ?, ?)',
      { params: ['old-message', 'bot-a', oldTimestamp] },
    );
    processedMessagesRepository.markProcessed('fresh-message', 'bot-a');

    const deleted = processedMessagesRepository.purgeOlderThan(7 * DAY_MS);

    expect(deleted).toBe(1);
    expect(processedMessagesRepository.isProcessed('old-message', 'bot-a')).toBe(false);
    expect(processedMessagesRepository.isProcessed('fresh-message', 'bot-a')).toBe(true);
  });
});
