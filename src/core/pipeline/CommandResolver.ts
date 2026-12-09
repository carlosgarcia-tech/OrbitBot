/**
 * CommandResolver.ts
 *
 * Shared command lookup for the two pipeline stages that need it: message
 * classification (to choose a lane before the lane slot is taken) and command
 * execution (to run the resolved command).
 *
 * Both probe the in-memory registry first and fall back to the lazy plugin
 * loader, so keeping that order in one function avoids the two stages drifting
 * apart.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { ICommand } from '@/types/index.js';
import { commandRegistry } from '../CommandRegistry.js';
import { pluginLoader } from '../PluginLoader.js';

/** A command plus whether it had to be imported by the lazy loader. */
export interface ResolvedCommand {
  command: ICommand;
  lazy: boolean;
}

/**
 * Resolves a command from the in-memory registry, then from the lazy loader.
 *
 * Candidates are tried in order, so callers can ask for a two-word name before
 * the bare one as long as both lists use the same priority. A name that is
 * already registered never reaches the loader.
 *
 * @param registryNames Names to probe in the registry, in priority order.
 * @param lazyNames Names to ask the plugin loader, in priority order. Defaults
 *   to none, which resolves registry commands only.
 * @returns The command and whether it was lazy-loaded, or null when no
 *   candidate matches.
 */
export async function resolveCommand(
  registryNames: readonly string[],
  lazyNames: readonly string[] = [],
): Promise<ResolvedCommand | null> {
  const registered = findRegistered(registryNames);
  if (registered) return { command: registered, lazy: false };

  for (const name of uniqueNames(lazyNames)) {
    const loaded = await pluginLoader.getCommand(name);
    if (loaded) {
      commandRegistry.register(loaded);
      return { command: loaded, lazy: true };
    }
  }

  return null;
}

/**
 * First registered command among the candidates.
 *
 * @param names Candidate names in priority order; blanks are ignored.
 * @returns The matching command, or null.
 */
function findRegistered(names: readonly string[]): ICommand | null {
  for (const name of uniqueNames(names)) {
    const command = commandRegistry.get(name);
    if (command) return command;
  }
  return null;
}

/**
 * Drops blanks and repeated names so a single-word command is not probed or
 * imported twice.
 *
 * @param names Candidate names.
 * @returns The names to visit, in order.
 */
function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of names) {
    if (!name || seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}
