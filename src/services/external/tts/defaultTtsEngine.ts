/**
 * defaultTtsEngine.ts
 *
 * Picks the synthesis backend from `TTS_ENGINE`. `ts` is the default and the
 * kill switch; `rust` wraps the sidecar in a fallback so a missing binary or
 * a failed request never breaks `!tts`.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import { env } from '@/config/env.js';
import { logger } from '@/utils/logger.js';
import { EdgeTtsEngine } from './edgeTtsEngine.js';
import { FallbackTtsEngine } from './fallbackTtsEngine.js';
import { RustTtsEngine } from './rustTtsEngine.js';
import type { TtsMp3Engine } from './ttsEngine.js';

/**
 * Builds the engine requested by the environment.
 *
 * @returns The Edge engine, or a Rust engine with Edge as fallback.
 */
export function createDefaultTtsEngine(): TtsMp3Engine {
  const edge = new EdgeTtsEngine();
  if (env.TTS_ENGINE !== 'rust') {
    logger.info('[tts-engine] motor=ts');
    return edge;
  }
  logger.info('[tts-engine] motor=rust (fallback ts)');
  return new FallbackTtsEngine(new RustTtsEngine(), edge);
}
