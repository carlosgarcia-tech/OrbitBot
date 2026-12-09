/**
 * MessageGuards.ts
 *
 * The guard chain that runs before command resolution. Each guard can
 * short-circuit the whole message: mutes, the orbit toggle, antilink, quiz
 * answers, AI mentions and owner PIN confirmation.
 *
 * Non-command guard classes:
 * - **B (cheap, inline):** the chat-summary buffer, an in-memory push whose
 *   disk write is already debounced.
 * - **C (I/O or expensive, deadline-bounded on the guard lane):** mute, orbit
 *   toggle, antilink and group conversation (quiz + AI mention).
 * - **Command-only (not run here):** rate limits and availability gates live
 *   in CommandExecutor. PIN confirmation is the one non-command message that
 *   becomes a command; it is classified onto the sequential command path.
 *
 * Guards that write state (chat summary, antilink/mute deletions) keep doing
 * so; the only accepted change is that a later command may read the summary
 * before the most recent chatter has been buffered on a busy guard lane.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { WASocket } from 'baileys';
import { cacheManager } from '@/core/CacheManager.js';
import type { MessageContext } from '@/core/MessageContext.js';
import { logger, logError } from '@/utils/logger.js';
import { matchCommandPrefix } from '@/utils/prefix.js';
import { withTimeout } from '@/services/system/RetryService.js';
import { serviceManager } from '@/services/system/Servicemanager.js';
import { chatSummaryService } from '@/services/chat/ChatSummaryService.js';
import { quizAnswerHandler } from '@/handlers/QuizAnswerHandler.js';
import { handleMention } from '@/handlers/AiMentionHandler.js';
import { MuteMiddleware } from '@/middlewares/MuteMiddleware.js';
import { PinVerificationMiddleware } from '@/middlewares/PinVerificationMiddleware.js';
import type { RealTimeMessageProcessor } from '../RealTimeMessageProcessor.js';
import { AntilinkGuard } from './AntilinkGuard.js';
import { GuardResult } from './types.js';

/**
 * Hard ceiling on one non-command guard. Guards are best-effort moderation and
 * must never hold a guard slot on a stuck DB read or socket call.
 */
const GUARD_TIMEOUT_MS = 10000;

/** Bare owner confirmation code; the guard turns it into a real command. */
const PIN_CODE_PATTERN = /^\d{6}$/;

/** The processor surface the guard chain needs, kept narrow for testability. */
type GuardTimeoutRecorder = Pick<RealTimeMessageProcessor, 'recordGuardTimeout'>;

export class MessageGuards {
  /**
   * Owner PIN confirmation. Runs as a guard (not a chain middleware) because
   * only guards see messages without a resolved command — a bare 6-digit code
   * is exactly that. On success it injects the verified command/args into the
   * context so the message continues through the FULL middleware chain.
   */
  private readonly pinVerificationGuard = new PinVerificationMiddleware();
  /** Link moderation is large enough to own its rules and I/O. */
  private readonly antilink = new AntilinkGuard();

  /**
   * @param sock Live socket, used for group-conversation bot identity.
   * @param messageProcessor Processor that records guard deadline overruns.
   */
  constructor(
    private readonly sock: WASocket,
    private readonly messageProcessor: GuardTimeoutRecorder,
  ) {}

  /**
   * Sequential guard chain run before command resolution.
   *
   * @param ctx Message context under inspection.
   * @param messageId Dedup key, marked when a guard consumes the message.
   * @param bounded When true (non-command path), expensive guards run under a
   *   deadline so a stuck I/O call cannot hold a guard slot.
   * @returns Continue when the message should keep processing, Stop otherwise.
   */
  async run(ctx: MessageContext, messageId: string, bounded = false): Promise<GuardResult> {
    const runGuard = (name: string, run: () => Promise<boolean>): Promise<boolean> =>
      bounded ? this.runWithTimeout(name, run) : run();

    if (ctx.chat.isGroup) {
      if (await runGuard('mute', () => this.handleMutedUser(ctx, messageId))) {
        return GuardResult.Stop;
      }
      if (await runGuard('orbit', () => this.handleOrbitToggle(ctx, messageId))) {
        return GuardResult.Stop;
      }
      if (await runGuard('antilink', () => this.antilink.handle(ctx, messageId))) {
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
  private async runWithTimeout(name: string, run: () => Promise<boolean>): Promise<boolean> {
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

  /**
   * True for a bare 6-digit message in a private chat from the owner.
   *
   * @param ctx Message context under inspection.
   * @returns Whether the message is an owner PIN confirmation.
   */
  private isPinConfirmationMessage(ctx: MessageContext): boolean {
    const code = ctx.command || ctx.text.trim();
    return !ctx.chat.isGroup && ctx.sender.isOwner && PIN_CODE_PATTERN.test(code);
  }

  /**
   * Delegates to the PIN guard; true when the guard called next(), which only
   * happens after a successful verification and command injection.
   *
   * @param ctx Message context carrying the code.
   * @returns Whether the PIN was accepted.
   */
  private async confirmPin(ctx: MessageContext): Promise<boolean> {
    let confirmed = false;
    await this.pinVerificationGuard.execute(ctx, async () => {
      confirmed = true;
    });
    return confirmed;
  }

  /**
   * True when the text starts with any configured command prefix.
   *
   * @param text Message text.
   * @returns Whether the message looks like a command.
   */
  private isPrefixed(text: string): boolean {
    return matchCommandPrefix(text) !== undefined;
  }

  /**
   * Deletes non-command messages from muted users.
   *
   * @param ctx Message context under inspection.
   * @param messageId Dedup key.
   * @returns True when the message was suppressed.
   */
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
   * executes them against itself); slot-addressed toggles are swallowed here
   * (the subbot instance handles them via its own socket) and everything else
   * in a disabled chat is dropped.
   *
   * @param ctx Message context under inspection.
   * @param messageId Dedup key.
   * @returns True when the message was handled (stop processing).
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

  /**
   * Routes non-command group chatter to quiz answers or AI mention handling.
   *
   * @param ctx Message context under inspection.
   * @param messageId Dedup key.
   * @returns Always true: conversation guards consume non-command chatter.
   */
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
}
