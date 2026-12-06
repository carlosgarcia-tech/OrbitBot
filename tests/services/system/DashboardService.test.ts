/**
 * DashboardService.test.ts
 *
 * Starts the optional dashboard on an ephemeral port to cover the two bugs
 * that broke `!dashboard on` under Express 5: the SPA wildcard pattern and
 * the lack of a way to discover the bound port.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it } from 'vitest';
import { dashboardService } from '../../../src/services/system/DashboardService.js';

afterEach(async () => {
  dashboardService.setConfig({ enabled: false });
  await dashboardService.stop();
});

/** Starts the dashboard on port 0 and returns its base URL. */
async function startDashboard(): Promise<string> {
  dashboardService.setConfig({ enabled: true, port: 0 });
  await dashboardService.start();

  const port = dashboardService.getPort();
  if (!port) throw new Error('Dashboard did not expose its ephemeral port');
  return `http://127.0.0.1:${port}`;
}

describe('DashboardService', () => {
  it('reports the effective port after binding to an ephemeral one', async () => {
    const baseUrl = await startDashboard();

    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('serves the panel shell for unknown routes', async () => {
    const baseUrl = await startDashboard();

    const response = await fetch(`${baseUrl}/some/spa/route`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
  });

  it('exposes the sticker metrics endpoint without a token', async () => {
    const baseUrl = await startDashboard();

    const response = await fetch(`${baseUrl}/api/metrics/stickers`);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      engine: { requested: expect.any(String), active: expect.any(String) },
      sidecar: { available: expect.any(Boolean) },
      byEngine: { ts: expect.any(Object), rust: expect.any(Object) },
    });
  });
});
