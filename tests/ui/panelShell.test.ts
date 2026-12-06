/**
 * panelShell.test.ts
 *
 * Static contract for the standalone panel. The repo has no Playwright setup,
 * so this test guards the Dark Liquid Glass redesign against structural
 * regressions: design tokens, atmosphere layers, every element id the inline
 * script addresses, all tabs, and a parseable inline script.
 *
 * @author **Carlos G**
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext, Script } from 'node:vm';
import { describe, expect, it } from 'vitest';

const PANEL_PATH = fileURLToPath(new URL('../../panel/index.html', import.meta.url));
const html = readFileSync(PANEL_PATH, 'utf8');

const REQUIRED_IDS = [
  'tokenOverlay',
  'tokenForm',
  'tokenInput',
  'tokenError',
  'logoutBtn',
  'mainBotStatus',
  'mainBotText',
  'refreshLoading',
  'refreshText',
  'msgsPerMin',
  'avgMsgs',
  'cmdsPerMin',
  'totalCmds',
  'ramPercent',
  'ramUsed',
  'ramTotal',
  'ramProgress',
  'activeBots',
  'totalBots',
  'availableSlots',
  'totalGroups',
  'activeGroups',
  'errorsPerMin',
  'totalErrors',
  'activityChart',
  'memoryChart',
  'topCommands',
  'commandsBody',
  'stickerEngine',
  'stickerEngineSub',
  'stickerSidecar',
  'stickerSidecarSub',
  'stickerSamples',
  'stickerSamplesSub',
  'stickerFallback',
  'stickerFallbackSub',
  'stickerTableBody',
  'stickerShadow',
  'moderationBody',
  'bansList',
  'mutesList',
  'groupsList',
  'slotsGrid',
  'healthGrid',
  'cacheStats',
  'uptimeStats',
  'logsContainer',
];

const REQUIRED_TABS = [
  'overview',
  'commands',
  'stickers',
  'moderation',
  'groups',
  'subbots',
  'system',
  'logs',
];

type PanelHelpers = {
  escapeHtml(value: unknown): string;
  getSafeSlotStatus(value: unknown): string;
  getSafeLogLevel(value: unknown): string;
};

/** Extracts the panel's single inline script so it can be compiled in a test. */
function inlineScript(source: string): string {
  const match = source.match(/<script>([\s\S]*?)<\/script>/);
  if (!match) throw new Error('panel/index.html has no inline script');
  return match[1];
}

/**
 * Runs the panel script in a DOM-less sandbox. The script only registers a
 * DOMContentLoaded listener on load, so the helpers can be exercised directly.
 */
function loadPanelHelpers(): PanelHelpers {
  const sandbox = {
    document: {
      addEventListener: () => undefined,
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    window: {},
    console,
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
    fetch: () => Promise.reject(new Error('network disabled in test')),
    Chart: class ChartStub {},
    performance: { now: () => 0 },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => undefined,
    setInterval: () => 0,
    clearInterval: () => undefined,
    setTimeout: () => 0,
  };
  const context = createContext(sandbox);
  new Script(inlineScript(html)).runInContext(context);
  return context as unknown as PanelHelpers;
}

describe('panel shell (Dark Liquid Glass)', () => {
  it('declares the design tokens and atmosphere layers', () => {
    expect(html).toMatch(/--background:\s*#030305/i);
    expect(html).toMatch(/--glass-bg:\s*rgba\(20,\s*22,\s*28,\s*0\.4\)/i);
    expect(html).toMatch(/--ease-out-expo:\s*cubic-bezier\(0\.16,\s*1,\s*0\.3,\s*1\)/i);
    expect(html).toContain('class="liquid-bg"');
    expect(html).toContain('blob-1');
    expect(html).toContain('blob-2');
    expect(html).toContain('blob-3');
    expect(html).toContain('body::before');
    expect(html).toContain('prefers-reduced-motion');
    expect(html).toContain('prefers-reduced-transparency');
    expect(html).toContain('Inter');
    expect(html).toContain('IBM Plex Mono');
  });

  it('keeps the achromatic material classes in use', () => {
    expect(html).toContain('glass-nav');
    expect(html).toContain('glass-strong');
    expect(html).toContain('industrial-card');
    expect(html).toContain('headline-gradient');
  });

  it('keeps every element id the inline script addresses', () => {
    for (const id of REQUIRED_IDS) {
      expect(html, `missing id="${id}"`).toContain(`id="${id}"`);
    }
  });

  it('keeps tab buttons and panels in sync', () => {
    for (const tab of REQUIRED_TABS) {
      expect(html, `missing tab button "${tab}"`).toContain(`data-tab="${tab}"`);
      expect(html, `missing tab panel "${tab}"`).toContain(`id="tab-${tab}"`);
    }
  });

  it('compiles the inline script', () => {
    expect(() => new Script(inlineScript(html))).not.toThrow();
  });

  it('escapes API data before inserting it into the DOM', () => {
    const helpers = loadPanelHelpers();

    expect(helpers.escapeHtml('<img src=x onerror=alert(1)>')).toBe(
      '&lt;img src=x onerror=alert(1)&gt;',
    );
    expect(helpers.escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
  });

  it('rejects unknown status and log-level classes', () => {
    const helpers = loadPanelHelpers();

    expect(helpers.getSafeSlotStatus('free')).toBe('free');
    expect(helpers.getSafeSlotStatus('"><script>')).toBe('reserved');
    expect(helpers.getSafeLogLevel('error')).toBe('error');
    expect(helpers.getSafeLogLevel('"><script>')).toBe('info');
  });
});
