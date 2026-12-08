/**
 * sqliteFile.ts
 *
 * Small, shared checks for SQLite files used by the backup and restore tooling.
 * Keeping them here means a snapshot is validated the same way when it is
 * written and when it is restored.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { DatabaseSync } from 'node:sqlite';
import { closeSync, openSync, readSync } from 'fs';

/** Magic bytes at the start of every SQLite 3 file. */
const SQLITE_HEADER = 'SQLite format 3\0';
const HEADER_BYTES = SQLITE_HEADER.length;

/**
 * Reads the file header without trusting its extension.
 *
 * @param path Candidate file.
 * @returns True when the first 16 bytes are the SQLite 3 magic header.
 */
export function hasSqliteHeader(path: string): boolean {
  const file = openSync(path, 'r');
  try {
    const header = Buffer.alloc(HEADER_BYTES);
    const read = readSync(file, header, 0, HEADER_BYTES, 0);
    return read === HEADER_BYTES && header.toString('latin1') === SQLITE_HEADER;
  } finally {
    closeSync(file);
  }
}

/**
 * Opens the file and runs `PRAGMA integrity_check`.
 *
 * @param path SQLite file to validate.
 * @throws Error when SQLite reports anything other than `ok`, including a
 *   corrupt header, a truncated page or a plain-text file.
 */
export function assertSqliteIntegrity(path: string): void {
  const probe = new DatabaseSync(path);
  try {
    const row = probe.prepare('PRAGMA integrity_check').get() as
      { integrity_check?: string } | undefined;
    const result = row?.integrity_check ?? 'unknown';
    if (result !== 'ok') throw new Error(`integrity_check returned "${result}"`);
  } finally {
    probe.close();
  }
}
