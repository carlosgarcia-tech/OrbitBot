/**
 * commandModule.ts
 *
 * Shared extraction rules for command modules. Both the runtime plugin loader
 * and the build-time manifest generator must agree on what counts as a command,
 * so the logic lives here instead of being duplicated in the generator.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import type { ICommand } from '@/types/index.js';
import { logError } from '@/utils/logger.js';

/** Shape probed before trusting an exported value as a command. */
interface MaybeCommand {
  name?: unknown;
  execute?: unknown;
  prototype?: { execute?: unknown };
}

type CommandConstructor = new () => MaybeCommand;

/**
 * True when the value is a ready-to-use command instance.
 *
 * @param cmd Exported module value.
 * @returns Whether it exposes a non-empty name and an execute function.
 */
export function isValidCommand(cmd: unknown): cmd is ICommand {
  if (typeof cmd !== 'object' || cmd === null) return false;
  const candidate = cmd as MaybeCommand;
  return (
    typeof candidate.name === 'string' &&
    candidate.name.length > 0 &&
    typeof candidate.execute === 'function'
  );
}

/**
 * True when the value is a command class the loader may instantiate.
 *
 * Classes with mandatory constructor parameters (for example `ListaCommand`)
 * are skipped: the loader cannot build them without configuration.
 *
 * @param value Exported module value.
 * @returns Whether it is a no-argument class with an `execute` method.
 */
export function isCommandClass(value: unknown): value is CommandConstructor {
  return (
    typeof value === 'function' &&
    (value as CommandConstructor).length === 0 &&
    typeof (value as CommandConstructor).prototype?.execute === 'function'
  );
}

/**
 * Pulls command instances out of an imported module, accepting either a ready
 * instance or an exported command class that needs instantiation. A class whose
 * constructor throws is logged and skipped, so one broken plugin cannot prevent
 * the rest of the module from loading.
 *
 * @param module Imported module namespace.
 * @param filePath File being inspected, used only for error logs.
 * @returns Unique commands found in the module, in export order.
 */
export function extractCommandsFromModule(
  module: Record<string, unknown>,
  filePath: string,
): ICommand[] {
  const results: ICommand[] = [];
  const seen = new Set<string>();

  for (const value of Object.values(module)) {
    if (!value) continue;

    if (typeof value === 'object' && isValidCommand(value)) {
      if (!seen.has(value.name)) {
        seen.add(value.name);
        results.push(value);
      }
      continue;
    }

    if (isCommandClass(value)) {
      try {
        const instance = new value();
        if (isValidCommand(instance) && !seen.has(instance.name)) {
          // Modules may export both the class and an instance (or a default
          // alias); the name check keeps one command per file from becoming
          // two registry entries and a collision warning.
          seen.add(instance.name);
          results.push(instance);
        }
      } catch (error) {
        logError(`[commandModule] ${filePath}`, error);
      }
    }
  }

  return results;
}
