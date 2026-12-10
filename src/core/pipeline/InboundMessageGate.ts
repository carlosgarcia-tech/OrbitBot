/**
 * InboundMessageGate.ts
 *
 * The cheapest stage of the pipeline: decides whether an inbound message is
 * processable and runs the side effects that are independent of the command
 * path.
 *
 * Dropping own messages, duplicates and pre-startup echoes here means the
 * expensive stages never pay for work that cannot produce a reply.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { WASocket, WAMessage } from 'baileys';
import { mediaGroupBuffer } from '../MediaGroupBuffer.js';
import { cacheManager } from '@/core/CacheManager.js';
import { logger, logError } from '@/utils/logger.js';
import { processedMessagesRepository } from '@/repositories/ProcessedMessagesRepository.js';
import { runtimeStateRepository } from '@/repositories/RuntimeStateRepository.js';
import { contactsCache } from '@/utils/ContactsCache.js';
import { handleReaccion } from '@/handlers/ReaccionHandler.js';
import { handleAudioResponse } from '@/handlers/AudioResponseHandler.js';
import { antiDeleteService } from '@/services/system/AntiDeleteService.js';
import { hasCacheableMedia, mediaMessageCache } from '@/services/media/MediaMessageCache.js';
import type { PipelineStats } from './types.js';

/** Dependencies of the inbound gate. */
export interface InboundMessageGateDeps {
  sock: WASocket;
  stats: PipelineStats;
  /** Reads the current bot JID; it is learned when the connection opens. */
  getMainBotId: () => string | null;
}

export class InboundMessageGate {
  private readonly sock: WASocket;
  private readonly stats: PipelineStats;
  private readonly getMainBotId: () => string | null;

  /**
   * @param deps Socket, shared counters and a getter for the live bot JID.
   */
  constructor(deps: InboundMessageGateDeps) {
    this.sock = deps.sock;
    this.stats = deps.stats;
    this.getMainBotId = deps.getMainBotId;
  }

  /**
   * Cheap gate before any lateral work.
   *
   * Reuses the pipeline's own validity checks, so own messages, duplicates and
   * pre-startup echoes are dropped before contacts, media or anti-delete touch
   * them. The one explicit exception is the bot's own media: it stays in the
   * quoted-media cache so users can reply to a sticker/audio the bot sent.
   *
   * @param message Inbound message.
   * @returns True when the side effects and the command path should run.
   */
  shouldProcess(message: WAMessage): boolean {
    if (message.key.fromMe) {
      if (hasCacheableMedia(message)) mediaMessageCache.put(message);
      logger.debug(`[msg] id=${message.key.id ?? 'sin-id'} descartado: mensaje propio`);
      this.stats.lateralSkipped++;
      return false;
    }

    if (!this.isProcessableMessage(message)) {
      this.stats.lateralSkipped++;
      return false;
    }

    const botId = this.getMainBotId();
    if (botId && this.isPreStartupEcho(message, botId)) {
      const messageId = message.key.id as string;
      logger.info(`[msg] id=${messageId} descartado: eco anterior al arranque`);
      processedMessagesRepository.markProcessed(messageId, botId);
      cacheManager.markMessageProcessed(messageId);
      this.stats.lateralSkipped++;
      return false;
    }

    return true;
  }

  /**
   * Side effects that are independent of the command path.
   *
   * Only runs for valid inbound messages. `mediaMessageCache.put()` skips plain
   * text and `handleAudioResponse()` tests its triggers before reading group
   * settings, so neither pays on ordinary chatter.
   *
   * @param message Inbound message.
   * @returns False when the message is a reaction: it is handled here and must
   *   not reach the command path, matching the pre-existing `continue`.
   */
  runSideEffects(message: WAMessage): boolean {
    const senderJid = message.key.participant ?? message.key.remoteJid ?? '';
    if (senderJid) contactsCache.ingestMessageIdentity(message.key, message.pushName);

    const chatJid = message.key.remoteJid ?? '';
    if (chatJid.endsWith('@g.us')) {
      contactsCache
        .warmGroup(this.sock, chatJid)
        .catch((error: unknown) => logError('[MainMessagePipeline]', error));
    }

    if (message.message?.imageMessage) {
      mediaGroupBuffer.add(chatJid, senderJid, message);
    }

    // Quoted-media commands (sticker, IA enhance…) need the ORIGINAL message —
    // contextInfo stubs arrive without the CDN url.
    mediaMessageCache.put(message);

    if (message.message?.reactionMessage) {
      handleReaccion(this.sock, message).catch(err => logError('handleReaccion', err));
      return false;
    }

    handleAudioResponse(this.sock, message).catch(err => logError('handleAudioResponse', err));
    antiDeleteService
      .storeMessage(this.sock, message)
      .catch((error: unknown) => logError('[MainMessagePipeline]', error));
    return true;
  }

  /**
   * Ensures a LID sender has a phone mapping before its command runs.
   *
   * Message keys usually carry `participantAlt`, but not always. This fills the
   * gap from Baileys' LID store so ownership and the canonical user record are
   * correct on the very first LID-addressed message.
   *
   * @param message Inbound message.
   */
  async hydrateIdentity(message: WAMessage): Promise<void> {
    const sender = message.key.participant ?? message.key.remoteJid ?? '';
    if (!sender.endsWith('@lid')) return;

    await contactsCache.hydrateLid(this.sock, sender);

    // Group metadata often carries `phoneNumber` next to the LID participant,
    // so wait for the (shared) warmup when the LID store had no mapping.
    if (!contactsCache.getPhone(sender)) {
      const chatJid = message.key.remoteJid ?? '';
      if (chatJid.endsWith('@g.us')) {
        await contactsCache.warmGroup(this.sock, chatJid);
      }
    }
  }

  /**
   * One-line summary of the message text (or its media type) for the logs.
   *
   * @param message Inbound message.
   * @returns A short preview.
   */
  preview(message: WAMessage): string {
    const text = message.message?.conversation || message.message?.extendedTextMessage?.text || '';
    if (text) return text.replace(/\s+/g, ' ').slice(0, 80);
    const kind = message.message
      ? (Object.keys(message.message)[0] ?? 'desconocido')
      : 'desconocido';
    return `<${kind}>`;
  }

  /**
   * Cheap synchronous validity checks.
   *
   * @param message Inbound message.
   * @returns True when the message can be processed.
   */
  private isProcessableMessage(message: WAMessage): boolean {
    const id = message?.key?.id ?? 'sin-id';
    if (!message?.message) {
      logger.info(`[msg] id=${id} descartado: sin contenido`);
      return false;
    }
    if (message.key.fromMe) {
      logger.debug(`[msg] id=${id} descartado: mensaje propio`);
      return false;
    }
    if (!message.key.id) {
      logger.info('[msg] descartado: sin id de mensaje');
      return false;
    }
    if (cacheManager.hasProcessedMessage(message.key.id)) {
      logger.info(`[msg] id=${id} descartado: ya estaba marcado como procesado`);
      return false;
    }
    return true;
  }

  /**
   * True for messages timestamped before the bot's last startup — offline
   * echoes that must not be re-processed.
   *
   * @param message Inbound message.
   * @param botId Bot JID whose startup timestamp is compared.
   * @returns Whether the message predates the current startup.
   */
  private isPreStartupEcho(message: WAMessage, botId: string): boolean {
    const lastStartup = runtimeStateRepository.getLastStartupAt(botId);
    if (!lastStartup) return false;

    const rawTimestamp = message.messageTimestamp;
    const msgTimestamp =
      rawTimestamp !== undefined && rawTimestamp !== null ? Number(rawTimestamp) * 1000 : 0;
    const startupTime = new Date(lastStartup).getTime();
    return msgTimestamp > 0 && msgTimestamp < startupTime;
  }
}
