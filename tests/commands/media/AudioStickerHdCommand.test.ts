/**
 * AudioStickerHdCommand.test.ts
 *
 * `saudiohd` is `saudio` with its own identity and HD encoding options.
 */

import { describe, it, expect } from 'vitest';
import { AudioStickerCommand } from '@/commands/media/AudioStickerCommand.js';
import { AudioStickerHdCommand } from '@/commands/media/AudioStickerHdCommand.js';

class ExposedHdCommand extends AudioStickerHdCommand {
  options() {
    return this.stickerOptions();
  }
}

describe('AudioStickerHdCommand', () => {
  const command = new ExposedHdCommand();

  it('asks the service for HD limited to ten seconds', () => {
    expect(command.options()).toEqual({ maxSeconds: 10, hd: true });
  });

  it('does not collide with the saudio name or aliases', () => {
    const base = new AudioStickerCommand();
    const baseNames = [base.name, ...base.aliases];

    expect([command.name, ...command.aliases].filter(name => baseNames.includes(name))).toEqual([]);
    expect(command.name).toBe('saudiohd');
    expect(command.heavy).toBe(true);
  });
});
