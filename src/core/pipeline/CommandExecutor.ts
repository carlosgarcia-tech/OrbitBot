/**
 * CommandExecutor.ts
 *
 * The command path: guard chain, rate limits, command resolution, availability
 * gates, middleware orchestration and command execution.
 *
 * Only messages classified as commands reach this stage; non-command guard
 * work runs on its own lane in MainMessagePipeline.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { WASocket, WAMessage } from 'baileys';
import { commandRegistry } from '../CommandRegistry.js';
import { MessageContext } from '../MessageContext.js';
import { cacheManager } from '@/core/CacheManager.js';
import { logger, logError } from '@/utils/logger.js';
import { CommandExecutionError } from '@/utils/errors.js';
import type { AntiSpamService } from '@/services/system/AntiSpamService.js';
import { rateLimitService } from '@/services/system/RateLimitService.js';
import { withTimeout } from '@/services/system/RetryService.js';
import { serviceManager } from '@/services/system/Servicemanager.js';
import { resolveCommand } from './CommandResolver.js';
import type { MessageGuards } from './MessageGuards.js';
import { MiddlewareChain } from './MiddlewareChain.js';
import type { PipelineMetrics } from './PipelineMetrics.js';
import type { MiddlewareConfig, PipelineStats } from './types.js';

/** Hard ceiling on a single command's runtime before the user is told to retry. */
const COMMAND_TIMEOUT_MS = 30000;

/** How long a command may take before the pipeline logs a slow-run warning. */
const SLOW_COMMAND_MS = 500;

/** Anything the registry can return, narrowed once for the method signatures. */
type Command = NonNullable<ReturnType<typeof commandRegistry.get>>;

/** Dependencies of the command stage. */
export interface CommandExecutorDeps {
  sock: WASocket;
  middlewares: MiddlewareConfig[];
  antiSpam: AntiSpamService;
  stats: PipelineStats;
  guards: MessageGuards;
  metrics: PipelineMetrics;
}

export class CommandExecutor {
  private readonly sock: WASocket;
  private readonly chain: MiddlewareChain;
  private readonly antiSpam: AntiSpamService;
  private readonly stats: PipelineStats;
  private readonly guards: MessageGuards;
  private readonly metrics: PipelineMetrics;

  /**
   * @param deps Socket, middleware chain, anti-spam service, shared stats,
   *   guard chain and metrics tracker.
   */
  constructor(deps: CommandExecutorDeps) {
    this.sock = deps.sock;
    this.chain = new MiddlewareChain(deps.middlewares);
    this.antiSpam = deps.antiSpam;
    this.stats = deps.stats;
    this.guards = deps.guards;
    this.metrics = deps.metrics;
  }

  /**
   * Runs the guard chain, rate limits and the resolved command.
   *
   * @param message Inbound command message.
   * @param messageId Dedup key, marked once the message is handled.
   */
  async execute(message: WAMessage, messageId: string): Promise<void> {
    const startTime = Date.now();
    try {
      const ctx = new MessageContext(this.sock, message, 'main');

      const stop = await this.guards.run(ctx, messageId);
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
   * Anti-spam / anti-flood / group-load checks.
   *
   * @param ctx Message context under inspection.
   * @returns False when the message must be blocked.
   */
  private checkRateLimits(ctx: MessageContext): boolean {
    const rateLimit = this.antiSpam.check(ctx.sender.jid);
    if (!rateLimit.allowed) {
      return this.denyWithReason(ctx, rateLimit.reason, '⚠️ Demasiados mensajes');
    }

    if (ctx.chat.isGroup) {
      const floodCheck = rateLimitService.checkFlood(ctx.sender.jid);
      if (!floodCheck.allowed) {
        return this.denyWithReason(ctx, floodCheck.reason, '⚠️ Estás escribiendo muy rápido');
      }
      const groupRateLimit = rateLimitService.checkGroupRateLimit(ctx.chat.jid);
      if (!groupRateLimit.allowed) {
        return this.denyWithReason(ctx, groupRateLimit.reason, '⚠️ El grupo está muy activo');
      }
    }

    return true;
  }

  /**
   * Counts a blocked message and tells the user why, without letting a socket
   * failure escape into the command path.
   *
   * @param ctx Message context that was blocked.
   * @param reason Service-provided reason, if any.
   * @param fallback Message used when the service provides no reason.
   * @returns Always false, so callers can `return` it directly.
   */
  private denyWithReason(ctx: MessageContext, reason: string | undefined, fallback: string): false {
    this.stats.spamBlocked++;
    void ctx
      .reply(reason ?? fallback)
      .catch((error: unknown) => logError('[MainMessagePipeline]', error));
    return false;
  }

  /**
   * Resolves the command (registry → lazy plugin) and runs the full chain.
   *
   * Two-word commands (`armor set`) are supported: the registry is probed with
   * `command + firstArg` first, and the consumed argument is removed from
   * `ctx.args` so the command only sees its real parameters.
   *
   * @param ctx Message context with the parsed command and args.
   * @param messageId Dedup key, marked once the command is handled.
   * @param startTime When the message started processing, for the slow warning.
   */
  private async resolveAndExecute(
    ctx: MessageContext,
    messageId: string,
    startTime: number,
  ): Promise<void> {
    const fullCommand = ctx.args.length > 0 ? `${ctx.command} ${ctx.args[0]}` : null;
    const candidates = fullCommand ? [fullCommand, ctx.command] : [ctx.command];
    const resolved = await resolveCommand(candidates, candidates);

    if (!resolved) {
      logger.warn(`❌ Command not found in registry: ${ctx.command}`);
      cacheManager.markMessageProcessed(messageId);
      return;
    }

    // Two-word command (e.g. "armor set") consumed its first arg.
    if (fullCommand && commandRegistry.get(fullCommand)) {
      ctx.args = ctx.args.slice(1);
    }

    const command = resolved.command;
    if (command.permissions?.user || command.permissions?.bot) {
      if (ctx.chat.isGroup) {
        await Promise.all([ctx.loadSenderPermissions(), ctx.loadBotPermissions()]);
      } else {
        await ctx.loadSenderPermissions();
      }
    }
    await this.chain.run(ctx, async () => {
      const allowed = await this.checkCommandAvailability(ctx, command);
      if (!allowed) return;
      await this.runCommand(ctx, command);
    });

    cacheManager.markMessageProcessed(messageId);
    const processingTime = Date.now() - startTime;
    this.stats.totalProcessingTime += processingTime;
    if (processingTime > SLOW_COMMAND_MS) logger.warn(`⚠️ ${ctx.command}: ${processingTime}ms`);
  }

  /**
   * Enabled/NSFW gates.
   *
   * @param ctx Message context under inspection.
   * @param command Resolved command.
   * @returns False when the command must not run.
   */
  private async checkCommandAvailability(ctx: MessageContext, command: Command): Promise<boolean> {
    if (command.enabled === false) {
      await this.replySafely(ctx, '❌ Este comando está deshabilitado.');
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
        await this.replySafely(
          ctx,
          '🔞 Los comandos NSFW están deshabilitados.\nUsa !nsfw on para habilitar.',
        );
        return false;
      }
    }

    return true;
  }

  /**
   * Executes one command with its deadline and records the outcome.
   *
   * A timeout is a soft deadline: the pipeline stops waiting (freeing its
   * queue slot) but the command keeps running in the background and still
   * delivers its result — a slow download over a bad network is normal, not an
   * error, so it is never killed or reported as failed.
   *
   * @param ctx Message context.
   * @param command Resolved command.
   */
  private async runCommand(ctx: MessageContext, command: Command): Promise<void> {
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
      this.metrics.trackCommand(command.name, Date.now() - cmdStartTime, false);
    } catch (error) {
      if (error instanceof Error && error.message.includes('timed out')) {
        logger.info(`⏳ id=${messageId} ${command.name} sigue ejecutándose en segundo plano`);
        return;
      }
      this.stats.errorsCount++;
      this.metrics.trackCommand(command.name, Date.now() - cmdStartTime, true);
      logger.error(`[cmd] id=${messageId} nombre=${command.name} error`, { error });
      logError('Command', new CommandExecutionError(ctx.command, error));
      await this.replySafely(ctx, 'Error al ejecutar el comando.');
    }
  }

  /**
   * Replies without letting a socket error escape into the command path.
   *
   * @param ctx Message context.
   * @param text Reply text.
   */
  private async replySafely(ctx: MessageContext, text: string): Promise<void> {
    await ctx.reply(text).catch((error: unknown) => logError('[MainMessagePipeline]', error));
  }
}
