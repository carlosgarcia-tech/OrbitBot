/**
 * installTermux.test.ts
 *
 * Regression guard for `install-termux.sh`. Baileys declares `sharp` as a peer
 * dependency, but sharp has no Android build and Termux cannot compile it, so
 * the installer must omit peers. It must also keep the lockfile (npm ci needs
 * it to pick the right canvas/resvg binary) and keep optional dependencies,
 * because those native binaries ship as optional packages.
 *
 * @author **Carlos G**
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const SCRIPT_PATH = join(process.cwd(), 'install-termux.sh');
const script = readFileSync(SCRIPT_PATH, 'utf-8');

describe('install-termux.sh', () => {
  it('keeps package-lock.json so npm ci can resolve platform binaries', () => {
    expect(script).not.toMatch(/rm\s+-rf\s+node_modules\s+package-lock\.json/);
    expect(script).toContain('npm ci');
  });

  it('omits peer dependencies so npm never tries to build sharp', () => {
    expect(script).toContain('--omit=peer');
  });

  it('keeps optional dependencies because canvas and resvg ship binaries there', () => {
    expect(script).not.toMatch(/npm\s+(ci|install)[^\n]*--no-optional/);
  });

  it('falls back to a minimal install that still omits peers', () => {
    expect(script).toMatch(/npm install --omit=peer --ignore-scripts/);
  });

  it('declares vite so --omit=peer still leaves the test runner usable', () => {
    const pkg = JSON.parse(
      readFileSync(join(process.cwd(), 'package.json'), 'utf-8'),
    ) as { devDependencies?: Record<string, string> };

    expect(pkg.devDependencies?.vite).toBeTruthy();
  });

  it('applies the whatsapp-rust-bridge patch even with --ignore-scripts', () => {
    expect(script).toContain('npm run postinstall');
  });
});
