/**
 * hooks.test.ts
 *
 * The `pre-commit` hook is the local half of the quality gate. These tests run
 * the real script inside a throwaway git repository with a stub `npx`, so they
 * assert behaviour (which files reach ESLint, and that a failure blocks the
 * commit) instead of grepping the script text.
 *
 * @author **Carlos G**
 */

import { execFileSync } from 'child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const HOOK = join(process.cwd(), '.husky', 'pre-commit');

describe('.husky/pre-commit', () => {
  let repo: string;
  let bin: string;
  let logFile: string;

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString();

  const stage = (path: string): void => {
    const full = join(repo, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, 'export const value = 1;\n');
    git('add', path);
  };

  // Husky runs the hook with `sh -e`, so the test does too: a failing command
  // inside the script must not abort it before the empty guard.
  const runHook = (extraEnv: NodeJS.ProcessEnv = {}): string =>
    execFileSync('sh', ['-e', HOOK], {
      cwd: repo,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extraEnv },
      stdio: 'pipe',
    }).toString();

  const npxCalls = (): string[] =>
    existsSync(logFile) ? readFileSync(logFile, 'utf-8').trim().split('\n') : [];

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'orbit-hook-'));
    bin = join(repo, '.bin');
    logFile = join(repo, 'npx.log');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'npx'),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${logFile}"\nexit \${NPX_EXIT:-0}\n`,
    );
    chmodSync(join(bin, 'npx'), 0o755);

    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    git('config', 'commit.gpgsign', 'false');
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('lints only the staged TypeScript under src', () => {
    stage('src/commands/Example.ts');
    stage('src/index.ts');
    stage('src/services/convert/scripts/bridge.py');
    stage('docs/notes.md');

    runHook();

    expect(npxCalls()).toEqual([
      '--no-install eslint --max-warnings 0 -- src/commands/Example.ts src/index.ts',
    ]);
  });

  it('does nothing when no TypeScript is staged', () => {
    stage('docs/notes.md');

    runHook();

    expect(npxCalls()).toEqual([]);
  });

  it('blocks the commit when ESLint fails', () => {
    stage('src/broken.ts');

    expect(() => runHook({ NPX_EXIT: '1' })).toThrow();
  });
});
