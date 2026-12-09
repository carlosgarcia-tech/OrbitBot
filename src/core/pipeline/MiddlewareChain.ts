/**
 * MiddlewareChain.ts
 *
 * Executes the ordered middleware chain for a resolved command.
 *
 * Consecutive `canRunParallel` middlewares are collected and awaited together
 * as one batch; the first non-parallel one runs alone and is handed `next`.
 * When the chain is exhausted the real handler runs. The parallel batch
 * receives a no-op `next` precisely because it is an observer that cannot
 * influence the rest of the chain.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { MessageContext } from '../MessageContext.js';
import type { IMiddleware } from '@/types/index.js';
import { logError } from '@/utils/logger.js';
import type { MiddlewareConfig } from './types.js';

export class MiddlewareChain {
  /**
   * @param middlewares Ordered chain; `canRunParallel` marks pure observers.
   */
  constructor(private readonly middlewares: MiddlewareConfig[]) {}

  /**
   * Runs the chain and then the real command handler.
   *
   * @param ctx Message context.
   * @param handler Real command work, run once the chain is exhausted.
   */
  async run(ctx: MessageContext, handler: () => Promise<void>): Promise<void> {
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
}
