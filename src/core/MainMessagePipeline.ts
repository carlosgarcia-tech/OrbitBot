/**
 * MainMessagePipeline.ts
 *
 * Orchestrates the inbound message hot path: listener registration and
 * dispatch to the cheapest stage that can handle each message.
 *
 * Processing is split into three stages, cheapest first:
 *
 * 1. Synchronous filters and lateral side effects in
 *    `pipeline/InboundMessageGate` (self-messages, missing payload,
 *    already-processed IDs, pre-startup offline echoes).
 * 2. Guards that may short-circuit the whole message (mute, orbit toggle,
 *    antilink, quiz answers, AI mentions, PIN confirmation), in
 *    `pipeline/MessageGuards`.
 * 3. The middleware chain plus command execution, run through
 *    RealTimeMessageProcessor so concurrency is bounded per message, in
 *    `pipeline/CommandExecutor`.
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
import { MessageContext } from './MessageContext.js';
import { logger, logError } from '@/utils/logger.js';
import { cacheManager } from '@/core/CacheManager.js';
import type { AntiSpamService } from '@/services/system/AntiSpamService.js';
import { persistenceService } from '@/services/system/PersistenceService.js';
import { runtimeStateRepository } from '@/repositories/RuntimeStateRepository.js';
import type { RealTimeMessageProcessor } from './RealTimeMessageProcessor.js';
import { MessageClassifier } from './pipeline/MessageClassifier.js';
import { MessageGuards } from './pipeline/MessageGuards.js';
import { CommandExecutor } from './pipeline/CommandExecutor.js';
import { InboundMessageGate } from './pipeline/InboundMessageGate.js';
import { PipelineMetrics } from './pipeline/PipelineMetrics.js';
import type { CommandMetric, MiddlewareConfig, PipelineStats } from './pipeline/types.js';

/** Construction options for the pipeline orchestrator. */
export interface MainMessagePipelineOptions {
  sock: WASocket;
  middlewares: MiddlewareConfig[];
  antiSpam: AntiSpamService;
  messageProcessor: RealTimeMessageProcessor;
  stats: PipelineStats;
  commandMetrics: Map<string, CommandMetric>;
  mainBotId: string | null;
  logStats: () => void;
}

export class MainMessagePipeline {
  private readonly sock: WASocket;
  private readonly messageProcessor: RealTimeMessageProcessor;
  private readonly stats: PipelineStats;
  private readonly classifier: MessageClassifier;
  private readonly guards: MessageGuards;
  private readonly executor: CommandExecutor;
  private readonly gate: InboundMessageGate;
  private readonly metrics: PipelineMetrics;
  private mainBotId: string | null;

  /**
   * @param options Socket, middleware chain, services, shared counters,
   *   optional bot JID and the client's stats-log callback.
   */
  constructor(options: MainMessagePipelineOptions) {
    this.sock = options.sock;
    this.messageProcessor = options.messageProcessor;
    this.stats = options.stats;
    this.mainBotId = options.mainBotId;
    this.metrics = new PipelineMetrics(options.stats, options.commandMetrics, options.logStats);
    this.gate = new InboundMessageGate({
      sock: options.sock,
      stats: options.stats,
      getMainBotId: () => this.mainBotId,
    });
    this.guards = new MessageGuards(options.sock, options.messageProcessor);
    this.classifier = new MessageClassifier();
    this.executor = new CommandExecutor({
      sock: options.sock,
      middlewares: options.middlewares,
      antiSpam: options.antiSpam,
      stats: options.stats,
      guards: this.guards,
      metrics: this.metrics,
    });
  }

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
        if (!this.gate.shouldProcess(msg)) continue;
        if (!this.gate.runSideEffects(msg)) continue;

        // A LID sender has no phone in its JID. Resolve it in the background:
        // the command path resolves ownership (and the canonical user record)
        // in its middlewares, so this only warms the guards without adding
        // latency to high-volume group chatter.
        void this.gate.hydrateIdentity(msg);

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
   * Entry point for every message that already passed the inbound gate. The
   * command/non-command decision starts here and the work is dispatched through
   * the message processor (dedupe + sequential/parallel/guard scheduling)
   * inside a microtask.
   *
   * @param message Inbound message.
   */
  private handleMessage(message: WAMessage): void {
    const messageId = message.key.id as string;
    const summary =
      `[msg] recibido id=${messageId} chat=${message.key.remoteJid ?? '?'} ` +
      `de=${message.key.participant ?? message.key.remoteJid ?? '?'} ` +
      `texto="${this.gate.preview(message)}"`;
    logger.info(summary);

    // Starts the command/non-command decision now (lazy commands need an
    // import); the microtask below awaits it before scheduling.
    const dispatch = this.classifier.classify(message);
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
            () => this.executor.execute(message, messageId),
            plan.lane,
            // Sequential commands are serialized per chat, so one slow group
            // cannot hold up every other conversation.
            message.key.remoteJid ?? undefined,
          );
        }
        this.metrics.maybeLog();
      })();
    });
  }

  /**
   * Runs the guard chain for a message without a command on the guard lane.
   *
   * Expensive guards carry their own deadline there, so a stuck DB read or
   * socket call cannot hold a guard slot and delay the messages behind it.
   *
   * @param message Inbound non-command message.
   * @param messageId Dedup key.
   */
  private async processNonCommand(message: WAMessage, messageId: string): Promise<void> {
    try {
      const ctx = new MessageContext(this.sock, message, 'main');
      await this.guards.run(ctx, messageId, true);
    } catch (error) {
      logError('handleNonCommand', error);
    }
  }

  /**
   * Snapshot of the per-command aggregates for the panel.
   *
   * @returns One entry per command, with the average time rounded.
   */
  getCommandMetrics() {
    return this.metrics.getCommandMetrics();
  }
}
