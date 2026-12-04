/**
 * runtimeEntry.test.ts
 *
 * Unit tests for the supervisor entrypoint selection: compiled dist in
 * production, tsx over sources in development, and a clear failure when the
 * dist build is requested but missing.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import { resolveBotEntry } from '../../src/utils/runtimeEntry.js';

describe('resolveBotEntry', () => {
  it('runs the TypeScript sources with tsx by default', () => {
    expect(resolveBotEntry({ runtime: undefined })).toEqual({
      command: 'node_modules/.bin/tsx',
      args: ['src/index.ts'],
    });
  });

  it('runs the compiled entry with the current Node binary when runtime is dist', () => {
    const exists = vi.fn().mockReturnValue(true);

    expect(
      resolveBotEntry({
        runtime: 'dist',
        cwd: '/app',
        nodeExecPath: '/usr/bin/node',
        exists,
      }),
    ).toEqual({ command: '/usr/bin/node', args: ['/app/dist/index.js'] });
    expect(exists).toHaveBeenCalledWith('/app/dist/index.js');
  });

  it('fails with an actionable error when dist is missing', () => {
    expect(() => resolveBotEntry({ runtime: 'dist', cwd: '/app', exists: () => false })).toThrow(
      /npm run build/,
    );
  });

  it('falls back to tsx for any runtime other than dist', () => {
    expect(resolveBotEntry({ runtime: 'tsx', exists: () => false }).command).toBe(
      'node_modules/.bin/tsx',
    );
  });
});
