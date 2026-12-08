/**
 * CommandRegistry.ts
 *
 * Central registry for managing bot commands and their aliases.
 * Handles command registration, retrieval, and cooldown tracking.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { ICommand } from '@/types/index.js';
import { logger } from '@/utils/logger.js';

/** One active cooldown: the instant after which the command is available. */
interface CooldownEntry {
  /** Epoch milliseconds after which the command is available again. */
  expiresAt: number;
}

/**
 * Registry for managing commands and their aliases.
 */
export class CommandRegistry {
  private commands = new Map<string, ICommand>();
  private aliases = new Map<string, string>();
  /**
   * Active cooldowns keyed `command|user`. Entries carry their own expiry and
   * are swept lazily, so a cooldown does not keep a timer alive per user.
   */
  private cooldowns = new Map<string, CooldownEntry>();
  /** Entries allowed before an opportunistic sweep of expired cooldowns. */
  private static readonly COOLDOWN_SWEEP_THRESHOLD = 10_000;

  register(command: ICommand): void {
    const existing = this.commands.get(command.name);
    if (existing && existing !== command) {
      logger.warn(
        `⚠️ Command name collision: '${command.name}' from ${existing.constructor?.name ?? 'unknown'} ` +
          `is being overwritten by ${command.constructor?.name ?? 'unknown'}`,
      );
    }

    this.commands.set(command.name, command);

    logger.debug(`Registrando comando: ${command.name}`);

    command.aliases?.forEach(alias => {
      const aliasOwner = this.aliases.get(alias);
      if (aliasOwner && aliasOwner !== command.name) {
        logger.warn(
          `⚠️ Alias collision: '${alias}' currently maps to '${aliasOwner}' ` +
            `but is being remapped to '${command.name}'`,
        );
      }
      this.aliases.set(alias, command.name);
      logger.debug(`  - Alias registrado: ${alias} → ${command.name}`);
    });
  }

  get(nameOrAlias: string): ICommand | undefined {
    const commandName = this.aliases.get(nameOrAlias) || nameOrAlias;
    return this.commands.get(commandName);
  }

  getAll(): ICommand[] {
    return Array.from(this.commands.values());
  }

  checkCooldown(commandName: string, userId: string, cooldownTime: number): boolean {
    const key = this.cooldownKey(commandName, userId);
    const now = Date.now();
    const entry = this.cooldowns.get(key);

    if (entry && now < entry.expiresAt) {
      return false;
    }

    if (this.cooldowns.size >= CommandRegistry.COOLDOWN_SWEEP_THRESHOLD) {
      this.sweepExpiredCooldowns(now);
    }

    this.cooldowns.set(key, { expiresAt: now + cooldownTime });

    return true;
  }

  clearCooldowns(): void {
    this.cooldowns.clear();
  }

  /**
   * Milliseconds left until the user can execute the command again,
   * 0 when no active cooldown exists.
   */
  getCooldownRemaining(commandName: string, userId: string): number {
    const key = this.cooldownKey(commandName, userId);
    const entry = this.cooldowns.get(key);
    if (!entry) return 0;

    const remaining = entry.expiresAt - Date.now();
    if (remaining <= 0) {
      this.cooldowns.delete(key);
      return 0;
    }

    return remaining;
  }

  private cooldownKey(commandName: string, userId: string): string {
    return `${commandName}|${userId}`;
  }

  /** Drops every expired entry so the map stays bounded without timers. */
  private sweepExpiredCooldowns(now: number): void {
    for (const [key, entry] of this.cooldowns) {
      if (now >= entry.expiresAt) {
        this.cooldowns.delete(key);
      }
    }
  }

  get size(): number {
    return this.commands.size;
  }
}

export const commandRegistry = new CommandRegistry();
