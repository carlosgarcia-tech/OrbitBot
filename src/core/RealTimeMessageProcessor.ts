/**
 * RealTimeMessageProcessor.ts
 *
 * Concurrency controller for inbound message handling.
 *
 * Three queues are kept because inbound traffic has three distinct concurrency
 * requirements:
 *
 * - **Sequential**: commands that mutate shared state (economy, levels,
 *   moderation, group settings) run strictly one at a time, in FIFO order.
 * - **Parallel** (the default for commands that share no state): read-only
 *   lookups and light I/O run with a small fixed cap so a burst cannot
 *   saturate the event loop or trip WhatsApp's rate limits.
 * - **Heavy** (`heavy`): downloads and ffmpeg get a smaller cap of their own,
 *   so two long jobs cannot occupy every parallel slot and starve `!ping`.
 * - **Guard** (`guard`): work for messages that are not commands runs on a
 *   separate bounded lane, so group chatter never occupies a command slot.
 *
 * It also acts as a deduplicator: a message ID already queued or running is
 * rejected outright, so a reconnect that re-delivers the same message cannot
 * execute its command (or its guards) twice.
 *
 * Emits: `processed` (id) after each success, `error` (id, error) on failure.
 * Listeners are attached in WhatsAppClient to update statistics.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { EventEmitter } from 'events';
import { logger } from '@/utils/logger.js';

/** Concurrency class of a command. */
export type MessageLane = 'sequential' | 'parallel' | 'heavy';
/** Every queue the processor can run work on. */
export type WorkLane = MessageLane | 'guard';

/** Read-only work: 5 keeps a burst from saturating a small VPS/Termux. */
const PARALLEL_MAX = 5;
/** Downloads and ffmpeg: two at a time is the most a basic VPS handles well. */
const HEAVY_MAX = 2;
/** Guard work touches the DB and the socket: keep it small and off the command lanes. */
const GUARD_MAX = 3;
/** Sliding window used to report non-command traffic per minute. */
const GUARD_RATE_WINDOW_MS = 60_000;
/** Cap on retained arrival samples so a flood cannot grow the window forever. */
const GUARD_RATE_MAX_SAMPLES = 5_000;

/** One unit of work waiting to run. */
interface QueuedMessage {
  id: string;
  handler: () => Promise<void>;
  lane: WorkLane;
  /** When the message was enqueued; the start log reports how long it waited. */
  enqueuedAt: number;
}

/** Capped FIFO lane shared by the parallel and heavy classes. */
interface CappedLane {
  queue: QueuedMessage[];
  active: number;
  max: number;
}

export class RealTimeMessageProcessor extends EventEmitter {
  /** IDs currently executing, used by the stats snapshot. */
  private processing = new Set<string>();
  /** IDs queued or executing, used to reject duplicate submissions. */
  private pending = new Set<string>();
  private sequentialQueue: QueuedMessage[] = [];
  private readonly parallelLane: CappedLane = { queue: [], active: 0, max: PARALLEL_MAX };
  private readonly heavyLane: CappedLane = { queue: [], active: 0, max: HEAVY_MAX };
  private readonly guardLane: CappedLane = { queue: [], active: 0, max: GUARD_MAX };
  /** Arrival timestamps for the rolling per-minute non-command count. */
  private guardArrivals: number[] = [];
  /** Guards that exceeded their deadline, surfaced to the panel and logs. */
  private guardTimeouts = 0;
  /** Guard flag preventing a second sequential drain loop from starting. */
  private isProcessingSequential = false;
  /** Message the sequential lane is running right now, for the queue log. */
  private activeSequentialId: string | null = null;

  /**
   * Enqueues a message handler on the queue matching its concurrency class.
   *
   * @param messageId Dedup key; a second submission while queued or running is ignored.
   * @param handler Work to run once a slot is available.
   * @param lane Concurrency class; defaults to the strict sequential lane.
   * @returns False when the message ID is already pending, true otherwise.
   */
  async process(
    messageId: string,
    handler: () => Promise<void>,
    lane: MessageLane = 'sequential',
  ): Promise<boolean> {
    if (this.pending.has(messageId)) {
      logger.info(`[lane] id=${messageId} ignorado: ya está en cola o ejecutándose`);
      return false;
    }
    this.pending.add(messageId);

    const item: QueuedMessage = { id: messageId, handler, lane, enqueuedAt: Date.now() };

    if (lane === 'sequential') {
      this.sequentialQueue.push(item);
      logger.info(
        `[lane] encolado lane=sequential id=${messageId} cola=${this.sequentialQueue.length} ` +
          `ejecutando=${this.activeSequentialId ?? 'nada'}`,
      );
      setImmediate(() => void this.processSequentialQueue());
    } else {
      const target = lane === 'heavy' ? this.heavyLane : this.parallelLane;
      target.queue.push(item);
      logger.info(
        `[lane] encolado lane=${lane} id=${messageId} cola=${target.queue.length} ` +
          `activos=${target.active}/${target.max}`,
      );
      setImmediate(() => void this.drainLane(target));
    }
    return true;
  }

  /**
   * Enqueues non-command guard work on its own bounded lane.
   *
   * Guards for messages without a command used to share the sequential lane
   * with commands, so a busy group could delay every state-mutating command
   * behind guard I/O. The shared `pending` set keeps deduplication intact: a
   * message is handled once whether it is a command or not.
   *
   * @param messageId Dedup key; a second submission while queued or running is ignored.
   * @param handler Guard work to run once a guard slot is available.
   * @returns False when the message ID is already pending, true otherwise.
   */
  async processGuard(messageId: string, handler: () => Promise<void>): Promise<boolean> {
    if (this.pending.has(messageId)) {
      logger.info(`[guard] id=${messageId} ignorado: ya está en cola o ejecutándose`);
      return false;
    }
    this.pending.add(messageId);
    this.recordGuardArrival();

    const item: QueuedMessage = { id: messageId, handler, lane: 'guard', enqueuedAt: Date.now() };
    this.guardLane.queue.push(item);
    logger.info(
      `[guard] encolado id=${messageId} cola=${this.guardLane.queue.length} ` +
        `activos=${this.guardLane.active}/${this.guardLane.max}`,
    );
    setImmediate(() => void this.drainLane(this.guardLane));
    return true;
  }

  /**
   * Counts a guard that exceeded its deadline so the panel and the periodic
   * log can report it without diffing raw logs.
   */
  recordGuardTimeout(): void {
    this.guardTimeouts++;
  }

  /** Records one non-command arrival, keeping the one-minute window bounded. */
  private recordGuardArrival(): void {
    const now = Date.now();
    this.guardArrivals.push(now);

    const cutoff = now - GUARD_RATE_WINDOW_MS;
    let expired = 0;
    while (expired < this.guardArrivals.length && this.guardArrivals[expired] < cutoff) {
      expired++;
    }
    if (expired > 0) this.guardArrivals.splice(0, expired);
    if (this.guardArrivals.length > GUARD_RATE_MAX_SAMPLES) {
      this.guardArrivals.splice(0, this.guardArrivals.length - GUARD_RATE_MAX_SAMPLES);
    }
  }

  /**
   * Runs one queued item and reports its outcome through the emitter.
   *
   * Never rejects on a handler failure: the error is emitted instead, so the
   * lane that owns the item can keep draining.
   */
  private async runItem(item: QueuedMessage): Promise<void> {
    const startedAt = Date.now();
    const tag = item.lane === 'guard' ? '[guard]' : '[lane]';
    logger.info(
      `${tag} inicio lane=${item.lane} id=${item.id} espera=${startedAt - item.enqueuedAt}ms`,
    );
    this.processing.add(item.id);
    try {
      await item.handler();
      logger.info(
        `${tag} fin lane=${item.lane} id=${item.id} duracion=${Date.now() - startedAt}ms`,
      );
      this.emit('processed', item.id);
    } catch (error) {
      logger.error(
        `${tag} error lane=${item.lane} id=${item.id} duracion=${Date.now() - startedAt}ms`,
        { error },
      );
      this.emit('error', item.id, error);
    } finally {
      this.processing.delete(item.id);
      this.pending.delete(item.id);
    }
  }

  /**
   * Drains one capped lane, one item per call.
   *
   * The reschedule at the end runs only after the slot is released, so the cap
   * can never be exceeded even when several items finish at once.
   */
  private async drainLane(lane: CappedLane): Promise<void> {
    if (lane.active >= lane.max || lane.queue.length === 0) return;
    const item = lane.queue.shift();
    if (!item) return;

    lane.active++;
    try {
      await this.runItem(item);
    } finally {
      lane.active--;
      if (lane.queue.length > 0) {
        setImmediate(() => void this.drainLane(lane));
      }
    }
  }

  /**
   * Drains the sequential queue in strict FIFO order, one item at a time.
   *
   * The `isProcessingSequential` guard makes re-entrancy harmless: if a second
   * drain is requested while one is awaiting a handler, it returns immediately
   * and the in-flight loop will pick up any newly queued items itself.
   */
  private async processSequentialQueue(): Promise<void> {
    if (this.isProcessingSequential) return;
    if (this.sequentialQueue.length === 0) return;
    this.isProcessingSequential = true;
    try {
      while (this.sequentialQueue.length > 0) {
        const item = this.sequentialQueue.shift();
        if (!item) break;
        this.activeSequentialId = item.id;
        try {
          await this.runItem(item);
        } finally {
          this.activeSequentialId = null;
        }
      }
    } finally {
      this.isProcessingSequential = false;
    }
  }

  /** Queue snapshot used by the client's periodic maintenance log and the panel. */
  getStats() {
    return {
      processing: this.processing.size,
      sequentialQueued: this.sequentialQueue.length,
      parallelQueued: this.parallelLane.queue.length,
      heavyQueued: this.heavyLane.queue.length,
      guardQueued: this.guardLane.queue.length,
      activeParallel: this.parallelLane.active,
      activeHeavy: this.heavyLane.active,
      activeGuard: this.guardLane.active,
      pending: this.pending.size,
      /** Non-command messages seen in the last 60 seconds. */
      nonCommandsPerMinute: this.guardArrivals.length,
      /** Guards that hit their deadline since startup. */
      guardTimeouts: this.guardTimeouts,
    };
  }
}
