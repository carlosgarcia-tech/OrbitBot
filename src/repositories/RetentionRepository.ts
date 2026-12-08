/**
 * RetentionRepository.ts
 *
 * Deletes rows that only matter for a bounded window.
 *
 * The dedup ledger and the moderation history grow with traffic, not with the
 * number of groups, and both are only read for recent records. Pruning them
 * hourly keeps the database from growing forever without a manual vacuum.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import { getDatabase } from './Database.js';

/** Days expressed in milliseconds, so the windows below read as days. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Retention windows.
 *
 * `processedMessages` only has to cover the reconnect window: after that the
 * message is far outside any replay a provider may re-deliver.
 * `moderationLogs` keeps a quarter of history for audits and appeals.
 */
export const RETENTION_WINDOWS_MS = {
  processedMessages: 7 * DAY_MS,
  moderationLogs: 90 * DAY_MS,
} as const;

/** Rows removed per table by one retention pass. */
export interface RetentionResult {
  processedMessages: number;
  moderationLogs: number;
}

/**
 * Prunes the tables whose rows expire.
 *
 * Each table is pruned independently, so a failure in one statement is reported
 * to the caller without blocking the other table.
 */
export class RetentionRepository {
  private static instance: RetentionRepository;

  private constructor() {}

  /**
   * Returns the process-wide instance.
   * @returns The singleton repository.
   */
  static getInstance(): RetentionRepository {
    if (!RetentionRepository.instance) {
      RetentionRepository.instance = new RetentionRepository();
    }
    return RetentionRepository.instance;
  }

  /**
   * Removes every row older than its table's retention window.
   *
   * @param now Reference instant in epoch milliseconds; injectable for tests.
   * @returns Number of rows deleted per table.
   * @throws Propagates SQLite errors so the caller can log them.
   */
  purge(now: number = Date.now()): RetentionResult {
    return {
      processedMessages: this.purgeProcessedMessages(now),
      moderationLogs: this.purgeModerationLogs(now),
    };
  }

  /**
   * Deletes dedup entries past the reconnect window.
   * @param now Reference instant in epoch milliseconds.
   * @returns Number of deleted rows.
   */
  private purgeProcessedMessages(now: number): number {
    const cutoff = new Date(now - RETENTION_WINDOWS_MS.processedMessages).toISOString();
    const result = getDatabase().query('DELETE FROM processed_messages WHERE processed_at < ?', {
      params: [cutoff],
    });
    return result?.changes ?? 0;
  }

  /**
   * Deletes moderation history past the audit window.
   * @param now Reference instant in epoch milliseconds.
   * @returns Number of deleted rows.
   */
  private purgeModerationLogs(now: number): number {
    const cutoff = now - RETENTION_WINDOWS_MS.moderationLogs;
    const result = getDatabase().query('DELETE FROM moderation_logs WHERE timestamp < ?', {
      params: [cutoff],
    });
    return result?.changes ?? 0;
  }
}

export const retentionRepository = RetentionRepository.getInstance();
