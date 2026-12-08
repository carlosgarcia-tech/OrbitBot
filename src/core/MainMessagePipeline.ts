/**
 * MainMessagePipeline.ts
 *
 * The hot path for every inbound message: listener registration, filtering,
 * guard checks, command resolution, middleware execution and metrics.
 *
 * Processing is split into three stages, cheapest first:
 *
 * 1. Synchronous filters inline in the `messages.upsert` handler
 *    (self-messages, missing payload, already-processed IDs, pre-startup
 *    offline echoes).
 * 2. Guards that may short-circuit the whole message (mute, orbit toggle,
 *    antilink, quiz answers, AI mentions, PIN confirmation).
 * 3. The middleware chain plus command execution, run through
 *    RealTimeMessageProcessor so concurrency is bounded per message.
 *
 * Messages that are not commands never take a command lane: their guards run
 * on a separate, smaller guard lane so group chatter cannot delay commands.
 *
 * A rebuilt instance is created for every socket (see setupPipeline), so
 * listeners registered in `registerListeners` are never duplicated.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { WASocket, WAMessage } from 'baileys';
import { mediaGroupBuffer } from './MediaGroupBuffer.js';
import { commandRegistry } from './CommandRegistry.js';
import { pluginLoader } from './PluginLoader.js';
import { MessageContext } from './MessageContext.js';
import { serviceManager } from '@/services/system/Servicemanager.js';
import { logger, logError } from '@/utils/logger.js';
import { CommandExecutionError } from '@/utils/errors.js';
import { matchCommandPrefix } from '@/utils/prefix.js';
import { extractMessageText } from '@/utils/messageText.js';
import { cacheManager } from '@/core/CacheManager.js';
import type { AntiSpamService } from '@/services/system/AntiSpamService.js';
import { handleReaccion } from '@/handlers/ReaccionHandler.js';
import { quizAnswerHandler } from '@/handlers/QuizAnswerHandler.js';
import { handleMention } from '@/handlers/AiMentionHandler.js';
import { getAudioResponseStats, handleAudioResponse } from '@/handlers/AudioResponseHandler.js';
import type { IMiddleware } from '@/types/index.js';
import { rateLimitService } from '@/services/system/RateLimitService.js';
import { withTimeout } from '@/services/system/RetryService.js';
import { persistenceService } from '@/services/system/PersistenceService.js';
import { antiDeleteService } from '@/services/system/AntiDeleteService.js';
import { runtimeStateRepository } from '@/repositories/RuntimeStateRepository.js';
import { processedMessagesRepository } from '@/repositories/ProcessedMessagesRepository.js';
import { MuteMiddleware } from '@/middlewares/MuteMiddleware.js';
import { contactsCache } from '@/utils/ContactsCache.js';
import { antilinkService } from '@/services/moderation/AntilinkService.js';
import { chatSummaryService } from '@/services/chat/ChatSummaryService.js';
import { PinVerificationMiddleware } from '@/middlewares/PinVerificationMiddleware.js';
import { hasCacheableMedia, mediaMessageCache } from '@/services/media/MediaMessageCache.js';
import type { RealTimeMessageProcessor, MessageLane } from './RealTimeMessageProcessor.js';
import { laneForCommand } from './CommandLane.js';
import { normalizeJid, PermissionService } from '@/services/PermissionService.js';

/** Entry in the middleware chain; see Client.ts for the field semantics. */
interface MiddlewareConfig {
  middleware: IMiddleware;
  priority: number;
  canRunParallel: boolean;
}

/** Hard ceiling on a single command's runtime before the user is told to retry. */
const COMMAND_TIMEOUT_MS = 30000;
/**
 * Hard ceiling on one non-command guard. Guards are best-effort moderation and
 * must never hold a guard slot on a stuck DB read or socket call.
 */
const GUARD_TIMEOUT_MS = 10000;
/** Minimum interval between periodic metrics lines. */
const STATS_LOG_INTERVAL_MS = 300000;

/**
 * Counters shared by reference with WhatsAppClient, so both the client and the
 * pipeline observe the same mutable stats object rather than copies.
 */
interface PipelineStats {
  messagesReceived: number;
  messagesProcessed: number;
  commandsExecuted: number;
  errorsCount: number;
  spamBlocked: number;
  totalProcessingTime: number;
  lastStatsLog: number;
  /** Messages dropped by the listener filter before any lateral work. */
  lateralSkipped: number;
}

/** Outcome of the per-message guard checks that can short-circuit processing. */
enum GuardResult {
  Continue,
  Stop,
}

/** Where a message goes before any lane slot is taken. */
type DispatchPlan = { kind: 'command'; lane: MessageLane } | { kind: 'guard' };

export class MainMessagePipeline {
  /**
   * Owner PIN confirmation. Runs as a guard (not a chain middleware)
   * because only guards see messages without a resolved command — a bare
   * 6-digit code is exactly that. On success it injects the verified
   * command/args into the context so the message continues through the
   * FULL middleware chain.
   */
  private readonly pinVerificationGuard = new PinVerificationMiddleware();

  constructor(
    private sock: WASocket,
    private middlewares: MiddlewareConfig[],
    private antiSpam: AntiSpamService,
    private messageProcessor: RealTimeMessageProcessor,
    private stats: PipelineStats,
    private commandMetrics: Map<string, { count: number; totalTime: number; errors: number }>,
    private mainBotId: string | null,
    private logStats: () => void,
  ) {}

  /**
   * Subscribes to the socket events the pipeline owns.
   *
   * A cheap validity gate runs first, so messages that cannot be processed
   * (own, duplicate, pre-startup echo) never pay for the side effects below.
   * For valid inbound messages, side-effect routing happens before the message
   * is handed to the regular processing path, because those concerns are
   * independent of whether the message turns out to be a command.
   */
  registerListeners(): void {
    this.sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const msg of messages) {
        if (!this.shouldRunLateralWork(msg)) continue;
        if (!this.runLateralWork(msg)) continue;
        this.handleMessage(msg);
      }
    });

    this.sock.ev.on('connection.update', update => {
      if (update.connection === 'open' && this.sock.user?.id) {
        this.mainBotId = this.sock.user.id;
        runtimeStateRepository.setStartupTimestamp(this.mainBotId);
        // Re-schedule persisted reminders/polls now that we have a live socket.
        persistenceService.setSocket(this.sock);
        logger.info(`[Client] Set startup timestamp for ${this.mainBotId}`);
      }
    });

    this.sock.ev.on('groups.update', updates => {
      for (const update of updates) {
        if (update.id) cacheManager.invalidateGroupMetadata(update.id);
      }
    });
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
   * @returns True when the inbound side effects and the command path should run.
   */
  private shouldRunLateralWork(message: WAMessage): boolean {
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

    if (this.isPreStartupEcho(message)) {
      const messageId = message.key.id as string;
      logger.info(`[msg] id=${messageId} descartado: eco anterior al arranque`);
      processedMessagesRepository.markProcessed(messageId, this.mainBotId as string);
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
   * @returns False when the message is a reaction: it is handled here and must
   *   not reach the command path, matching the pre-existing `continue`.
   */
  private runLateralWork(message: WAMessage): boolean {
    const senderJid = message.key.participant ?? message.key.remoteJid ?? '';
    if (senderJid && message.pushName) contactsCache.set(senderJid, message.pushName);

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
   * Entry point for every message that already passed the listener gate
   * (`shouldRunLateralWork`). The command/non-command decision starts here and
   * the work is dispatched through the message processor (dedupe +
   * sequential/parallel/guard scheduling) inside a microtask.
   */
  private handleMessage(message: WAMessage): void {
    const messageId = message.key.id as string;
    const summary =
      `[msg] recibido id=${messageId} chat=${message.key.remoteJid ?? '?'} ` +
      `de=${message.key.participant ?? message.key.remoteJid ?? '?'} ` +
      `texto="${this.textPreview(message)}"`;
    logger.info(summary);

    // Starts the command/non-command decision now (lazy commands need an
    // import); the microtask below awaits it before scheduling.
    const dispatch = this.classifyMessage(message);
    this.stats.messagesReceived++;

    queueMicrotask(() => {
      void (async () => {
        const plan = await dispatch;
        if (plan.kind === 'guard') {
          await this.messageProcessor.processGuard(messageId, () =>
            this.processNonCommand(message, messageId),
          );
        } else {
          await this.messageProcessor.process(
            messageId,
            () => this.processCommand(message, messageId),
            plan.lane,
            // Sequential commands are serialized per chat, so one slow group
            // cannot hold up every other conversation.
            message.key.remoteJid ?? undefined,
          );
        }
        this.maybeLogStats();
      })();
    });
  }

  /**
   * Runs the guard chain, rate limits and the resolved command.
   *
   * Only invoked for messages classified as commands; it runs inside the
   * command lane chosen by `classifyMessage`.
   */
  private async processCommand(message: WAMessage, messageId: string): Promise<void> {
    const startTime = Date.now();
    try {
      const ctx = new MessageContext(this.sock, message, 'main');

      const stop = await this.runGuards(ctx, messageId);
      if (stop) {
        logger.info(`[msg] id=${messageId} detenido en los guards`);
        return;
      }

      if (!ctx.command) {
        logger.debug(`[msg] id=${messageId} sin comando resuelto`);
        cacheManager.markMessageProcessed(messageId);
        return;
      }

      if (!this.checkRateLimits(ctx)) {
        logger.info(`[msg] id=${messageId} bloqueado por rate limit`);
        return;
      }

      await this.resolveAndExecute(ctx, messageId, startTime);
    } catch (error) {
      logError('handleMessageRealTime', error);
    }
  }

  /**
   * Runs the guard chain for a message without a command on the guard lane.
   *
   * Expensive guards carry their own deadline there, so a stuck DB read or
   * socket call cannot hold a guard slot and delay the messages behind it.
   */
  private async processNonCommand(message: WAMessage, messageId: string): Promise<void> {
    try {
      const ctx = new MessageContext(this.sock, message, 'main');
      await this.runGuards(ctx, messageId, true);
    } catch (error) {
      logError('handleNonCommand', error);
    }
  }

  /** Cheap synchronous validity checks. */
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

  /** One-line summary of the message text (or its media type) for the logs. */
  private textPreview(message: WAMessage): string {
    const text = message.message?.conversation || message.message?.extendedTextMessage?.text || '';
    if (text) return text.replace(/\s+/g, ' ').slice(0, 80);
    const kind = message.message
      ? (Object.keys(message.message)[0] ?? 'desconocido')
      : 'desconocido';
    return `<${kind}>`;
  }

  /**
   * True for messages timestamped before the bot's last startup — offline
   * echoes that must not be re-processed.
   */
  private isPreStartupEcho(message: WAMessage): boolean {
    if (!this.mainBotId) return false;
    const lastStartup = runtimeStateRepository.getLastStartupAt(this.mainBotId);
    if (!lastStartup) return false;

    const rawTimestamp = message.messageTimestamp;
    const msgTimestamp =
      rawTimestamp !== undefined && rawTimestamp !== null ? Number(rawTimestamp) * 1000 : 0;
    const startupTime = new Date(lastStartup).getTime();
    return msgTimestamp > 0 && msgTimestamp < startupTime;
  }

  /**
   * Decides whether a message is a command before any lane slot is taken.
   *
   * Plain chatter does not start with a prefix, so it is classified without
   * touching the lazy plugin loader: only real command candidates pay for an
   * import. A prefixed message whose command cannot be resolved still takes the
   * command path, preserving the existing "command not found" handling and
   * keeping its text out of the conversation guards.
   *
   * Owner PIN confirmations are private six-digit messages that only become a
   * command after the guard injects it. They keep the sequential command lane
   * as an explicit exception so the verified command runs through the normal
   * command path.
   *
   * @param message Inbound message.
   * @returns The command lane to use, or the guard path for non-commands.
   */
  private async classifyMessage(message: WAMessage): Promise<DispatchPlan> {
    // Captions count: a command sent as a photo/video caption is just as
    // heavy as the same command typed as text.
    const text = extractMessageText(message.message);
    const matchedPrefix = matchCommandPrefix(text);

    if (matchedPrefix === undefined) {
      if (this.isPinCandidate(message, text)) {
        return { kind: 'command', lane: 'sequential' };
      }
      logger.debug('[guard] sin prefijo de comando → camino de guards');
      return { kind: 'guard' };
    }

    const commandRest = text.slice(matchedPrefix.length);
    const commandName = commandRest.split(' ')[0]?.toLowerCase() ?? '';
    const fullCommandName = commandRest.toLowerCase();
    let cmd = commandRegistry.get(fullCommandName) || commandRegistry.get(commandName);

    // Only 190 commands load at boot; the rest are lazy, and an unregistered
    // command has no flags yet, so it used to be classified as sequential.
    let lazy = false;
    if (!cmd && commandName) {
      // Two-word names (`rules clk`) are valid commands too.
      const twoWordName = commandRest.split(/\s+/).slice(0, 2).join(' ').toLowerCase();
      const loaded =
        (twoWordName !== commandName ? await pluginLoader.getCommand(twoWordName) : null) ??
        (await pluginLoader.getCommand(commandName));
      if (loaded) {
        commandRegistry.register(loaded);
        cmd = loaded;
        lazy = true;
      }
    }

    const lane = laneForCommand(cmd);
    logger.info(
      `[lane] comando=${commandName} elegido=${lane} categoria=${cmd?.category ?? 'desconocida'} ` +
        `parallelizable=${cmd?.parallelizable ?? 'auto'} heavy=${Boolean(cmd?.heavy)} lazy=${lazy}`,
    );
    return { kind: 'command', lane };
  }

  /**
   * True for a private six-digit message from the owner: the only non-prefixed
   * message that the PIN guard can turn into a command.
   */
  private isPinCandidate(message: WAMessage, text: string): boolean {
    const remoteJid = message.key.remoteJid ?? '';
    if (remoteJid.endsWith('@g.us')) return false;
    if (!/^\d{6}$/.test(text.trim())) return false;
    const senderJid = normalizeJid(message.key.participant ?? remoteJid);
    return PermissionService.isOwner(senderJid);
  }

  /**
   * Sequential guard chain run before command resolution. Each guard can
   * short-circuit processing (mute, orbit toggle, quiz/mention interception).
   *
   * Non-command guard classes:
   * - **B (cheap, inline):** the chat-summary buffer, an in-memory push whose
   *   disk write is already debounced.
   * - **C (I/O or expensive, deadline-bounded on the guard lane):** mute,
   *   orbit toggle, antilink and group conversation (quiz + AI mention).
   * - **Command-only (not run here):** rate limits and availability gates live
   *   in `processCommand`. PIN confirmation is the one non-command message that
   *   becomes a command; it is classified onto the sequential command path.
   *
   * Guards that write state (chat summary, antilink/mute deletions) keep doing
   * so; the only accepted change is that a later command may read the summary
   * before the most recent chatter has been buffered on a busy guard lane.
   *
   * @param ctx Message context under inspection.
   * @param messageId Dedup key, marked when a guard consumes the message.
   * @param bounded When true (non-command path), expensive guards run under a
   *   deadline so a stuck I/O call cannot hold a guard slot.
   */
  private async runGuards(
    ctx: MessageContext,
    messageId: string,
    bounded = false,
  ): Promise<GuardResult> {
    const runGuard = (name: string, run: () => Promise<boolean>): Promise<boolean> =>
      bounded ? this.runGuardWithTimeout(name, run) : run();

    if (ctx.chat.isGroup) {
      if (await runGuard('mute', () => this.handleMutedUser(ctx, messageId))) {
        return GuardResult.Stop;
      }
      if (await runGuard('orbit', () => this.handleOrbitToggle(ctx, messageId))) {
        return GuardResult.Stop;
      }
      if (await runGuard('antilink', () => this.handleAntilink(ctx, messageId))) {
        return GuardResult.Stop;
      }
      if (!ctx.command) {
        // Buffer non-command group chatter for !resumirchat (chat summary).
        // In-memory and cheap, so it runs inline; the debounced disk write
        // stays outside the guard deadline.
        if (ctx.text.length >= 2 && !this.isPrefixed(ctx.text)) {
          chatSummaryService.addMessage(ctx.chat.jid, ctx.sender.pushName || 'User', ctx.text);
        }
        if (await runGuard('conversation', () => this.handleGroupConversation(ctx, messageId))) {
          return GuardResult.Stop;
        }
      }
    }

    if (!ctx.command) {
      if (this.isPinConfirmationMessage(ctx)) {
        const confirmed = await runGuard('pin', () => this.confirmPin(ctx));
        if (!confirmed) {
          cacheManager.markMessageProcessed(messageId);
          return GuardResult.Stop;
        }
        // Confirmed: the guard injected ctx.command/args — fall through so
        // the command resolves and runs through the middleware chain below.
      } else {
        cacheManager.markMessageProcessed(messageId);
        return GuardResult.Stop;
      }
    }

    return GuardResult.Continue;
  }

  /**
   * Runs one guard with a hard deadline.
   *
   * A timed-out guard is treated as "did not handle the message" (fail open)
   * and processing continues, because these guards are best-effort moderation
   * and one slow read must not stall the whole guard lane. The underlying
   * promise may still settle later; its result is ignored.
   *
   * @param name Guard label used in logs and the timeout metric.
   * @param run Guard body.
   * @returns The guard result, or false when it timed out.
   */
  private async runGuardWithTimeout(name: string, run: () => Promise<boolean>): Promise<boolean> {
    try {
      return await withTimeout(
        run(),
        GUARD_TIMEOUT_MS,
        `Guard ${name} timed out after ${GUARD_TIMEOUT_MS}ms`,
      );
    } catch (error) {
      if (error instanceof Error && error.message.includes('timed out')) {
        this.messageProcessor.recordGuardTimeout();
        logger.warn(`[guard] timeout nombre=${name} limite=${GUARD_TIMEOUT_MS}ms`);
        return false;
      }
      throw error;
    }
  }

  /** True for a bare 6-digit message in a private chat from the owner. */
  private isPinConfirmationMessage(ctx: MessageContext): boolean {
    const code = ctx.command || ctx.text.trim();
    return !ctx.chat.isGroup && ctx.sender.isOwner && /^\d{6}$/.test(code);
  }

  /**
   * Delegates to the PIN guard; true when the guard called next(), which
   * only happens after a successful verification and command injection.
   */
  private async confirmPin(ctx: MessageContext): Promise<boolean> {
    let confirmed = false;
    await this.pinVerificationGuard.execute(ctx, async () => {
      confirmed = true;
    });
    return confirmed;
  }

  /** True when the text starts with any configured command prefix. */
  private isPrefixed(text: string): boolean {
    return matchCommandPrefix(text) !== undefined;
  }

  /**
   * Per-group antilink moderation (delete/kick). Runs before command
   * resolution so it also covers plain messages. Replaces the dead
   * AntilinkMiddleware that was never registered in any pipeline. Owners
   * and group admins are exempt; commands go through the permission
   * chain anyway, so only their text is inspected here.
   */
  private async handleAntilink(ctx: MessageContext, messageId: string): Promise<boolean> {
    if (!ctx.text || typeof ctx.text !== 'string') return false;
    if (ctx.sender.isOwner) return false;

    const checkResult = antilinkService.getBlockedLinkInfo(ctx.chat.jid, ctx.text);
    if (!checkResult.blocked) return false;

    // Exempt group admins (permission lookup is LRU-cached, so this is cheap
    // and only runs for messages that actually contain a blocked link).
    await ctx.loadSenderPermissions();
    if (ctx.sender.isAdmin) return false;

    try {
      if (checkResult.action === 'kick' && ctx.chat.isBotAdmin) {
        const senderJid = ctx.message.key.participant ?? null;
        if (senderJid) {
          await ctx.sock.groupParticipantsUpdate(ctx.chat.jid, [senderJid], 'remove');
          await ctx.reply(
            `Enlace bloqueado: *${checkResult.link?.domain || checkResult.link?.raw}*\nExpulsado automáticamente.`,
          );
          cacheManager.markMessageProcessed(messageId);
          return true;
        }
      }
      await ctx.sock.sendMessage(ctx.chat.jid, { delete: ctx.message.key });
      await ctx.reply(`Enlace bloqueado: *${checkResult.link?.domain || checkResult.link?.raw}*`);
    } catch (error) {
      logError('[Antilink]', error);
    }
    cacheManager.markMessageProcessed(messageId);
    return true;
  }

  /** Deletes non-command messages from muted users; true when handled. */
  private async handleMutedUser(ctx: MessageContext, messageId: string): Promise<boolean> {
    await ctx.loadBotPermissions();

    const muted = await MuteMiddleware.resolveMute(ctx.chat.jid, ctx.sender.jid);
    if (!muted) return false;

    if (ctx.chat.isBotAdmin) {
      try {
        await ctx.sock.sendMessage(ctx.chat.jid, { delete: ctx.message.key });
      } catch (err) {
        logError('[MUTE] Error eliminando mensaje normal', err);
      }
    }
    cacheManager.markMessageProcessed(messageId);
    return true;
  }

  /**
   * Applies the per-chat orbit toggle via the shared guard in
   * OrbitToggleService. Bare toggle commands pass through (the main bot
   * executes them against itself); slot-addressed toggles are swallowed
   * here (the subbot instance handles them via its own socket) and
   * everything else in a disabled chat is dropped. Returns true when the
   * message was handled (stop processing).
   */
  private async handleOrbitToggle(ctx: MessageContext, messageId: string): Promise<boolean> {
    const allowed = await serviceManager.orbitToggleService.isAllowedForMain(
      ctx.chat.jid,
      ctx.command,
      ctx.args,
    );

    if (allowed) return false;

    cacheManager.markMessageProcessed(messageId);
    return true;
  }

  /** Routes non-command group chatter to quiz answers or AI mention handling. */
  private async handleGroupConversation(ctx: MessageContext, messageId: string): Promise<boolean> {
    const quizHandled = await quizAnswerHandler.handle(ctx);
    if (quizHandled) {
      cacheManager.markMessageProcessed(messageId);
      return true;
    }
    const botJid = this.sock.user?.id ?? '';
    // AI replies can take seconds. Keeping them off the sequential lane lets
    // a mention coexist with quick commands and other chats' messages.
    void handleMention(ctx, botJid).catch(error =>
      logError('[MainMessagePipeline] handleMention', error),
    );
    cacheManager.markMessageProcessed(messageId);
    return true;
  }

  /** Anti-spam / anti-flood / group-load checks. False when blocked. */
  private checkRateLimits(ctx: MessageContext): boolean {
    const rateLimit = this.antiSpam.check(ctx.sender.jid);
    if (!rateLimit.allowed) {
      this.stats.spamBlocked++;
      void ctx
        .reply(rateLimit.reason ?? '⚠️ Demasiados mensajes')
        .catch((error: unknown) => logError('[MainMessagePipeline]', error));
      return false;
    }

    if (ctx.chat.isGroup) {
      const floodCheck = rateLimitService.checkFlood(ctx.sender.jid);
      if (!floodCheck.allowed) {
        this.stats.spamBlocked++;
        void ctx
          .reply(floodCheck.reason ?? '⚠️ Estás escribiendo muy rápido')
          .catch((error: unknown) => logError('[MainMessagePipeline]', error));
        return false;
      }
      const groupRateLimit = rateLimitService.checkGroupRateLimit(ctx.chat.jid);
      if (!groupRateLimit.allowed) {
        this.stats.spamBlocked++;
        void ctx
          .reply(groupRateLimit.reason ?? '⚠️ El grupo está muy activo')
          .catch((error: unknown) => logError('[MainMessagePipeline]', error));
        return false;
      }
    }

    return true;
  }

  /**
   * Resolves the command (registry → lazy plugin) and runs the full chain.
   *
   * Two-word commands (`armor set`) are supported: the registry is probed with
   * `command + firstArg` first, and the consumed argument is removed from
   * `ctx.args` so the command only sees its real parameters.
   */
  private async resolveAndExecute(
    ctx: MessageContext,
    messageId: string,
    startTime: number,
  ): Promise<void> {
    const fullCommand = ctx.args.length > 0 ? `${ctx.command} ${ctx.args[0]}` : null;
    let command =
      (fullCommand ? commandRegistry.get(fullCommand) : null) ?? commandRegistry.get(ctx.command);

    if (!command) {
      // Same lazy fallback as the lane: two-word name first, then the bare one.
      const lazyCmd =
        (fullCommand ? await pluginLoader.getCommand(fullCommand) : null) ??
        (await pluginLoader.getCommand(ctx.command));
      if (lazyCmd) {
        commandRegistry.register(lazyCmd);
        command = lazyCmd;
      }
    }

    if (!command) {
      logger.warn(`❌ Command not found in registry: ${ctx.command}`);
      cacheManager.markMessageProcessed(messageId);
      return;
    }

    // Two-word command (e.g. "armor set") consumed its first arg.
    if (fullCommand && commandRegistry.get(fullCommand)) {
      ctx.args = ctx.args.slice(1);
    }

    if (command.permissions?.user || command.permissions?.bot) {
      if (ctx.chat.isGroup) {
        await Promise.all([ctx.loadSenderPermissions(), ctx.loadBotPermissions()]);
      } else {
        await ctx.loadSenderPermissions();
      }
    }
    await this.executeWithMiddlewares(ctx, async () => {
      const allowed = await this.checkCommandAvailability(ctx, command);
      if (!allowed) return;
      await this.runCommand(ctx, command);
    });

    cacheManager.markMessageProcessed(messageId);
    const processingTime = Date.now() - startTime;
    this.stats.totalProcessingTime += processingTime;
    if (processingTime > 500) logger.warn(`⚠️ ${ctx.command}: ${processingTime}ms`);
  }

  /** Enabled/NSFW gates. False when the command must not run. */
  private async checkCommandAvailability(
    ctx: MessageContext,
    command: NonNullable<ReturnType<typeof commandRegistry.get>>,
  ): Promise<boolean> {
    if (command.enabled === false) {
      await ctx
        .reply('❌ Este comando está deshabilitado.')
        .catch((error: unknown) => logError('[MainMessagePipeline]', error));
      return false;
    }

    if (command.nsfw === true) {
      const nsfwAllowed = await serviceManager.nsfwToggleService
        .isEnabled(ctx.chat.isGroup ? ctx.chat.jid : null)
        .catch((error: unknown) => {
          logError('[MainMessagePipeline] nsfwToggleService', error);
          return false; // fail closed
        });
      if (!nsfwAllowed) {
        await ctx
          .reply('🔞 Los comandos NSFW están deshabilitados.\nUsa !nsfw on para habilitar.')
          .catch((error: unknown) => logError('[MainMessagePipeline]', error));
        return false;
      }
    }

    return true;
  }

  private async runCommand(
    ctx: MessageContext,
    command: NonNullable<ReturnType<typeof commandRegistry.get>>,
  ): Promise<void> {
    const cmdStartTime = Date.now();
    const messageId = ctx.message.key.id ?? 'sin-id';
    logger.info(`[cmd] id=${messageId} nombre=${command.name} inicio`);
    try {
      await withTimeout(
        command.execute(ctx),
        command.timeout ?? COMMAND_TIMEOUT_MS,
        `Command ${command.name} timed out after ${command.timeout ?? COMMAND_TIMEOUT_MS}ms`,
      );
      logger.info(
        `[cmd] id=${messageId} nombre=${command.name} fin duracion=${Date.now() - cmdStartTime}ms`,
      );
      this.stats.commandsExecuted++;
      this.trackCommandMetric(command.name, Date.now() - cmdStartTime, false);
    } catch (error) {
      if (error instanceof Error && error.message.includes('timed out')) {
        // Soft deadline: the pipeline stops waiting (frees its queue slot) but
        // the command keeps running in the background and will still deliver
        // its result — a slow download over a bad network is normal, not an
        // error, so never kill it or tell the user it failed.
        logger.info(`⏳ id=${messageId} ${command.name} sigue ejecutándose en segundo plano`);
        return;
      }
      this.stats.errorsCount++;
      this.trackCommandMetric(command.name, Date.now() - cmdStartTime, true);
      logger.error(`[cmd] id=${messageId} nombre=${command.name} error`, { error });
      logError('Command', new CommandExecutionError(ctx.command, error));
      await ctx
        .reply('Error al ejecutar el comando.')
        .catch((err: unknown) => logError('[MainMessagePipeline]', err));
    }
  }

  /** Flushes the aggregated metrics line at most once per STATS_LOG_INTERVAL_MS. */
  private maybeLogStats(): void {
    if (Date.now() - this.stats.lastStatsLog > STATS_LOG_INTERVAL_MS) {
      this.logStats();
      this.logLateralStats();
      this.stats.lastStatsLog = Date.now();
    }
  }

  /**
   * Periodic counters for the work avoided before the command path:
   * messages dropped by the listener gate, group-settings reads skipped by the
   * audio trigger pre-check, and anti-delete download state.
   */
  private logLateralStats(): void {
    const audio = getAudioResponseStats();
    const antiDelete = antiDeleteService.getStats();
    logger.info(
      `[proc] lateral-skip=${this.stats.lateralSkipped} audio-skip=${audio.settingsSkipped} ` +
        `adl-active=${antiDelete.activeDownloads} adl-too-big=${antiDelete.skippedTooLarge}`,
    );
  }

  /**
   * Middleware chain executor.
   *
   * Consecutive `canRunParallel` middlewares are collected and awaited together
   * as one batch; the first non-parallel one runs alone and is handed `next`.
   * When the chain is exhausted the real handler runs. The parallel batch
   * receives a no-op `next` precisely because it is an observer that cannot
   * influence the rest of the chain.
   */
  private async executeWithMiddlewares(
    ctx: MessageContext,
    handler: () => Promise<void>,
  ): Promise<void> {
    let index = 0;
    const next = async (): Promise<void> => {
      const parallelBatch: IMiddleware[] = [];
      while (index < this.middlewares.length && this.middlewares[index].canRunParallel) {
        parallelBatch.push(this.middlewares[index].middleware);
        index++;
      }
      if (parallelBatch.length > 0) {
        await Promise.all(parallelBatch.map(mw => mw.execute(ctx, async () => {})));
      }
      if (index < this.middlewares.length) {
        const config = this.middlewares[index++];
        try {
          await config.middleware.execute(ctx, next);
        } catch (error) {
          logError(`Middleware:${config.middleware.name}`, error);
          throw error;
        }
      } else {
        await handler();
      }
    };
    await next();
  }

  private trackCommandMetric(name: string, time: number, error: boolean): void {
    const existing = this.commandMetrics.get(name) || { count: 0, totalTime: 0, errors: 0 };
    this.commandMetrics.set(name, {
      count: existing.count + 1,
      totalTime: existing.totalTime + time,
      errors: existing.errors + (error ? 1 : 0),
    });
  }

  getCommandMetrics(): Array<{ command: string; count: number; avgTime: number; errors: number }> {
    return Array.from(this.commandMetrics.entries()).map(([command, data]) => ({
      command,
      count: data.count,
      avgTime: Math.round(data.totalTime / data.count),
      errors: data.errors,
    }));
  }
}
