/**
 * panelDefaults.test.ts
 *
 * The panel must stay internal unless the operator explicitly opts out:
 * bare-metal runs bind loopback and Docker publishes loopback only.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it } from 'vitest';
import { buildDefaultConfig } from '../../../src/services/webhook/PanelServer.js';

describe('panel binding defaults', () => {
  const originalHost = process.env.PANEL_HOST;

  afterEach(() => {
    if (originalHost === undefined) delete process.env.PANEL_HOST;
    else process.env.PANEL_HOST = originalHost;
  });

  it('binds loopback when PANEL_HOST is unset', () => {
    delete process.env.PANEL_HOST;
    expect(buildDefaultConfig().host).toBe('127.0.0.1');
  });

  it('honours an explicit PANEL_HOST', () => {
    process.env.PANEL_HOST = '0.0.0.0';
    expect(buildDefaultConfig().host).toBe('0.0.0.0');
  });
});
