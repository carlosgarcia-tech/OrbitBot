/**
 * MessageClassifier.ts
 *
 * Decides, before any lane slot is taken, whether an inbound message is a
 * command and which concurrency lane it belongs to.
 *
 * Plain chatter never touches the lazy plugin loader: only real command
 * candidates pay for an import. A prefixed message whose command cannot be
 * resolved still takes the command path, preserving the existing "command not
 * found" handling and keeping its text out of the conversation guards.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { WAMessage } from 'baileys';
import { logger } from '@/utils/logger.js';
import { matchCommandPrefix } from '@/utils/prefix.js';
import { extractMessageText } from '@/utils/messageText.js';
import { normalizeJid, PermissionService } from '@/services/PermissionService.js';
import { laneForCommand } from '../CommandLane.js';
import type { MessageLane } from '../RealTimeMessageProcessor.js';
import { resolveCommand } from './CommandResolver.js';
import type { DispatchPlan } from './types.js';

/** Owner PIN confirmations use the sequential command lane explicitly. */
const PIN_CODE_PATTERN = /^\d{6}$/;

export class MessageClassifier {
  /**
   * Classifies an inbound message as a command (with its lane) or guard work.
   *
   * Captions count: a command sent as a photo/video caption is just as heavy
   * as the same command typed as text.
   *
   * @param message Inbound message.
   * @returns The command lane to use, or the guard path for non-commands.
   */
  async classify(message: WAMessage): Promise<DispatchPlan> {
    const text = extractMessageText(message.message);
    const matchedPrefix = matchCommandPrefix(text);

    if (matchedPrefix === undefined) {
      if (this.isPinCandidate(message, text)) {
        return { kind: 'command', lane: 'sequential' };
      }
      logger.debug('[guard] sin prefijo de comando → camino de guards');
      return { kind: 'guard' };
    }

    return { kind: 'command', lane: await this.laneFor(text, matchedPrefix) };
  }

  /**
   * Resolves the command behind a prefixed message and maps it to a lane.
   *
   * Two-word names (`rules clk`) are valid commands too: the lazy loader is
   * asked for the two-word form before the bare one. Only commands that are
   * already registered avoid the import.
   *
   * @param text Full message text.
   * @param prefixMatched Prefix that was stripped from `text`.
   * @returns The lane for the resolved command, or sequential when unknown.
   */
  private async laneFor(text: string, prefixMatched: string): Promise<MessageLane> {
    const commandRest = text.slice(prefixMatched.length);
    const commandName = commandRest.split(' ')[0]?.toLowerCase() ?? '';
    const fullCommandName = commandRest.toLowerCase();
    const twoWordName = commandRest.split(/\s+/).slice(0, 2).join(' ').toLowerCase();

    const resolved = await resolveCommand(
      [fullCommandName, commandName],
      commandName ? [twoWordName, commandName] : [],
    );
    const command = resolved?.command;
    const lane = laneForCommand(command);

    logger.info(
      `[lane] comando=${commandName} elegido=${lane} categoria=${command?.category ?? 'desconocida'} ` +
        `parallelizable=${command?.parallelizable ?? 'auto'} heavy=${Boolean(command?.heavy)} ` +
        `lazy=${resolved?.lazy ?? false}`,
    );
    return lane;
  }

  /**
   * True for a private six-digit message from the owner: the only non-prefixed
   * message that the PIN guard can turn into a command.
   *
   * @param message Inbound message.
   * @param text Extracted message text.
   * @returns Whether the message could be an owner PIN confirmation.
   */
  private isPinCandidate(message: WAMessage, text: string): boolean {
    const remoteJid = message.key.remoteJid ?? '';
    if (remoteJid.endsWith('@g.us')) return false;
    if (!PIN_CODE_PATTERN.test(text.trim())) return false;
    const senderJid = normalizeJid(message.key.participant ?? remoteJid);
    return PermissionService.isOwner(senderJid);
  }
}
