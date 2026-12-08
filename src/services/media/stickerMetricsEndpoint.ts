/**
 * stickerMetricsEndpoint.ts
 *
 * HTTP payload for `GET /api/metrics/stickers`.
 *
 * Kept separate from the panel routers so the response can be tested without
 * starting the whole panel, and reused by the benchmark if it ever needs the
 * same shape.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import type { Request, Response } from 'express';
import { getStickerEngineStatus, type StickerEngineStatus } from './stickerEngine.js';
import { stickerMetrics, type StickerMetricsSnapshot } from './stickerMetrics.js';
import { stickerShadow, type ShadowSnapshot } from './stickerShadow.js';
import { stickerSidecar } from './stickerSidecarClient.js';
import { parseHistoryHours, stickerMetricsHistory } from './stickerMetricsHistory.js';

/** JSON body returned by the endpoint. */
export interface StickerMetricsPayload extends StickerMetricsSnapshot {
  engine: StickerEngineStatus;
  sidecar: ReturnType<typeof stickerSidecar.status>;
  shadow: ShadowSnapshot;
  uptimeMs: number;
}

/** Current payload; the panel and tests share this builder. */
export function stickerMetricsPayload(): StickerMetricsPayload {
  return {
    ...stickerMetrics.snapshot(),
    engine: getStickerEngineStatus(),
    sidecar: stickerSidecar.status(),
    shadow: stickerShadow.snapshot(),
    uptimeMs: stickerMetrics.uptimeMs(),
  };
}

/** Express handler for the sticker metrics endpoint. */
export function stickerMetricsHandler(_req: Request, res: Response): void {
  res.json(stickerMetricsPayload());
}

/**
 * Express handler for the persisted canary history.
 *
 * `?hours` is validated and clamped; the response is oldest-first so the panel
 * can plot it without reversing the array.
 */
export function stickerMetricsHistoryHandler(req: Request, res: Response): void {
  const hours = parseHistoryHours(req.query.hours);
  res.json({ hours, snapshots: stickerMetricsHistory.list(hours) });
}
