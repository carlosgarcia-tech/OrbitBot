/**
 * restore-db.ts
 *
 * Offline restore of a SQLite snapshot. Stop the bot first: this replaces the
 * database file. The previous file is preserved next to it as
 * `<db>.pre-restore-<timestamp>`.
 *
 * Usage:
 *   npx tsx scripts/restore-db.ts --file data/backups/sqlite_backup_<ts>.db --yes
 *   npx tsx scripts/restore-db.ts --file <snapshot> --db storage/database/orbit.db --yes
 *
 * @author **Carlos G**
 */

import { DEFAULT_DATABASE_PATH } from '../src/repositories/Database.js';
import { databaseRestoreService } from '../src/services/system/DatabaseRestoreService.js';

interface RestoreArgs {
  file?: string;
  databasePath: string;
  confirmed: boolean;
}

/** Parses the three supported flags; unknown flags are ignored on purpose. */
function parseArgs(argv: string[]): RestoreArgs {
  const args: RestoreArgs = {
    databasePath: process.env.DB_PATH ?? DEFAULT_DATABASE_PATH,
    confirmed: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === '--yes') {
      args.confirmed = true;
    } else if ((flag === '--file' || flag === '--db') && argv[index + 1]) {
      if (flag === '--file') args.file = argv[index + 1];
      else args.databasePath = argv[index + 1] ?? DEFAULT_DATABASE_PATH;
      index++;
    }
  }
  return args;
}

function usage(): void {
  console.error(
    'Usage: npx tsx scripts/restore-db.ts --file <snapshot.db> [--db <target.db>] --yes',
  );
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file || !args.confirmed) {
    if (!args.file) console.error('Missing --file <snapshot.db>');
    if (!args.confirmed) console.error('Refusing to restore without --yes (stop the bot first)');
    usage();
    process.exitCode = 1;
    return;
  }

  const result = databaseRestoreService.restore({
    sourcePath: args.file,
    databasePath: args.databasePath,
  });

  console.log(`[restore] database: ${result.databasePath}`);
  console.log(`[restore] previous database: ${result.preservedPath ?? 'none'}`);
  console.log('[restore] start the bot and check /api/health');
}

main();
