/**
 * sqlite.ts
 *
 * Test-only helpers for backup/restore tests: build a small real SQLite file
 * and read a value back after a restore.
 *
 * @author **Carlos G**
 */

import { DatabaseSync } from 'node:sqlite';
import { readdirSync } from 'node:fs';

/**
 * Creates a database with one `marker` row.
 *
 * @param path File to create.
 * @param value Value stored in the marker row.
 */
export function createMarkerDatabase(path: string, value: string): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE marker (value TEXT NOT NULL)');
    db.prepare('INSERT INTO marker (value) VALUES (?)').run(value);
  } finally {
    db.close();
  }
}

/**
 * Reads the marker value from a database.
 *
 * @param path SQLite file.
 * @returns Stored marker.
 * @throws Error when the table or row is missing.
 */
export function readMarker(path: string): string {
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare('SELECT value FROM marker LIMIT 1').get() as
      { value?: string } | undefined;
    if (!row?.value) throw new Error(`Marker missing in ${path}`);
    return row.value;
  } finally {
    db.close();
  }
}

/** Lists `sqlite_backup_*` files in a directory, sorted by name. */
export function listSnapshots(directory: string): string[] {
  return readdirSync(directory)
    .filter(name => name.startsWith('sqlite_backup_'))
    .sort();
}
