/**
 * runtimeEntry.ts
 *
 * Resolves how the supervisor launches the bot process: the compiled `dist`
 * entry in production or `tsx` over the TypeScript sources in development.
 *
 * @author **Carlos G**
 */

import { existsSync } from 'fs';
import { join } from 'path';

/** Command and arguments used to spawn the bot child process. */
export interface BotEntryCommand {
  /** Executable to spawn (Node itself or the local tsx binary). */
  command: string;
  /** Arguments passed to the executable. */
  args: string[];
}

/** Options accepted by {@link resolveBotEntry}; all have production defaults. */
export interface BotEntryOptions {
  /** Value of `ORBIT_RUNTIME`; `dist` runs the compiled build. */
  runtime?: string;
  /** Working directory that contains `dist/` and `src/`. */
  cwd?: string;
  /** Node executable used to run `dist/index.js`. */
  nodeExecPath?: string;
  /** Injectable existence check, for tests. */
  exists?: (path: string) => boolean;
}

/**
 * Chooses the bot entrypoint.
 *
 * `ORBIT_RUNTIME=dist` runs `dist/index.js` with the current Node executable.
 * Anything else keeps the development path (`tsx src/index.ts`).
 *
 * @param options - Overrides for the runtime flag, working directory and checks.
 * @returns The command and arguments to spawn.
 * @throws When `ORBIT_RUNTIME=dist` but the compiled entry is missing.
 */
export function resolveBotEntry(options: BotEntryOptions = {}): BotEntryCommand {
  const runtime = options.runtime ?? process.env.ORBIT_RUNTIME;
  const cwd = options.cwd ?? process.cwd();
  const nodeExecPath = options.nodeExecPath ?? process.execPath;
  const fileExists = options.exists ?? existsSync;

  if (runtime !== 'dist') {
    return { command: 'node_modules/.bin/tsx', args: ['src/index.ts'] };
  }

  const entry = join(cwd, 'dist', 'index.js');
  if (!fileExists(entry)) {
    throw new Error('ORBIT_RUNTIME=dist but dist/index.js is missing; run `npm run build`');
  }
  return { command: nodeExecPath, args: [entry] };
}
