/**
 * CommandResolver.test.ts
 *
 * Unit tests for the shared registry/lazy-loader lookup used by message
 * classification and command execution.
 *
 * @author **Carlos G** ⭐
 */

import { describe, it, expect, beforeEach, afterEach, vi, type MockInstance } from 'vitest';
import { commandRegistry } from '../../../src/core/CommandRegistry.js';
import { pluginLoader } from '../../../src/core/PluginLoader.js';
import { resolveCommand } from '../../../src/core/pipeline/CommandResolver.js';
import { CommandCategory, type ICommand } from '../../../src/types/index.js';

/** Builds a minimal command with a unique name. */
const makeCommand = (name: string, extra: Partial<ICommand> = {}): ICommand => ({
  name,
  description: `test ${name}`,
  category: CommandCategory.UTILITY,
  execute: vi.fn().mockResolvedValue(undefined),
  ...extra,
});

describe('resolveCommand', () => {
  let getCommandSpy: MockInstance<typeof pluginLoader.getCommand>;

  beforeEach(() => {
    getCommandSpy = vi.spyOn(pluginLoader, 'getCommand').mockResolvedValue(null);
  });

  afterEach(() => {
    getCommandSpy.mockRestore();
  });

  it('returns an already registered command without touching the lazy loader', async () => {
    const command = makeCommand('resolver-registered');
    commandRegistry.register(command);

    const resolved = await resolveCommand(['resolver-registered']);

    expect(resolved).toEqual({ command, lazy: false });
    expect(getCommandSpy).not.toHaveBeenCalled();
  });

  it('resolves registered aliases through the registry', async () => {
    const command = makeCommand('resolver-canonical', { aliases: ['resolver-alias'] });
    commandRegistry.register(command);

    const resolved = await resolveCommand(['resolver-alias']);

    expect(resolved?.command).toBe(command);
    expect(resolved?.lazy).toBe(false);
  });

  it('lazy-loads an unknown command and registers it', async () => {
    const lazyCommand = makeCommand('resolver-lazy');
    getCommandSpy.mockResolvedValue(lazyCommand);

    const resolved = await resolveCommand(['resolver-lazy'], ['resolver-lazy']);

    expect(resolved).toEqual({ command: lazyCommand, lazy: true });
    expect(getCommandSpy).toHaveBeenCalledWith('resolver-lazy');
    expect(commandRegistry.get('resolver-lazy')).toBe(lazyCommand);
  });

  it('tries the two-word name before the bare one', async () => {
    const twoWord = makeCommand('resolver-word cmd');
    getCommandSpy.mockImplementation((name: string) =>
      Promise.resolve(name === 'resolver-word cmd' ? twoWord : null),
    );

    const resolved = await resolveCommand(
      ['resolver-word'],
      ['resolver-word cmd', 'resolver-word'],
    );

    expect(resolved?.command).toBe(twoWord);
    expect(getCommandSpy.mock.calls.map(call => call[0])).toEqual(['resolver-word cmd']);
  });

  it('returns null when nothing matches', async () => {
    await expect(resolveCommand(['resolver-missing'], ['resolver-missing'])).resolves.toBeNull();
  });

  it('ignores blank and repeated names', async () => {
    await resolveCommand(
      ['', 'resolver-single', 'resolver-single'],
      ['resolver-single', 'resolver-single'],
    );

    expect(getCommandSpy).toHaveBeenCalledTimes(1);
    expect(getCommandSpy).toHaveBeenCalledWith('resolver-single');
  });
});
