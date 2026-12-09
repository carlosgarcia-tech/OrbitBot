/**
 * serverHarness.ts
 *
 * Boots an Express router on an ephemeral loopback port and exposes its base
 * URL. Router tests talk HTTP through `fetch` instead of calling handlers
 * directly, so the auth middleware, parsing and response shape are exercised
 * exactly as the panel uses them.
 *
 * @author **Carlos G**
 */

import express from 'express';
import type { Router } from 'express';
import type { Server } from 'http';

export interface TestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

export async function startTestServer(mountPath: string, router: Router): Promise<TestServer> {
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);

  const server = await new Promise<Server>(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Test server did not expose a TCP port');
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      }),
  };
}
