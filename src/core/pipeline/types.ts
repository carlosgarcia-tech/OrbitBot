/**
 * pipeline/types.ts
 *
 * Shared contracts for the stages of the inbound message pipeline.
 *
 * Keeping them in one place avoids the pipeline, its extracted stages and the
 * client drifting apart while still sharing the same stats object by reference.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { IMiddleware } from '@/types/index.js';
import type { MessageLane } from '../RealTimeMessageProcessor.js';

/** Entry in the middleware chain; see Client.ts for the field semantics. */
export interface MiddlewareConfig {
  middleware: IMiddleware;
  priority: number;
  canRunParallel: boolean;
}

/**
 * Counters shared by reference with WhatsAppClient, so both the client and the
 * pipeline observe the same mutable stats object rather than copies.
 */
export interface PipelineStats {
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

/** Per-command aggregate exposed to the panel. */
export interface CommandMetric {
  count: number;
  totalTime: number;
  errors: number;
}

/** Outcome of the per-message guard checks that can short-circuit processing. */
export enum GuardResult {
  Continue,
  Stop,
}

/** Where a message goes before any lane slot is taken. */
export type DispatchPlan = { kind: 'command'; lane: MessageLane } | { kind: 'guard' };
