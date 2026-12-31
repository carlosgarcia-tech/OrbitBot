/**
 * installTermux.test.ts
 *
 * Regression guard for `install-termux.sh`. Baileys declares `sharp` as a peer
 * dependency, but sharp has no Android build and Termux cannot compile it, so
 * the installer must omit peers. It must also keep the lockfile (npm ci needs
 * it to pick the right canvas/resvg binary) and keep optional dependencies,
 * because those native binaries ship as optional packages.
 *
 * The interactive configuration is exercised through `--configure-only` in a
 * temporary copy of the script, so these tests never touch the repo `.env`.
 *
 * @author **Carlos G**
 */

import { spawnSync } from 'child_process';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT_PATH = join(process.cwd(), 'install-termux.sh');
const script = readFileSync(SCRIPT_PATH, 'utf-8');

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

const sandboxes: string[] = [];

function createSandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-termux-'));
  sandboxes.push(dir);
  copyFileSync(SCRIPT_PATH, join(dir, 'install-termux.sh'));
  writeFileSync(join(dir, 'package.json'), '{"version":"0.0.0-test"}\n');
  return dir;
}

function runInstaller(
  dir: string,
  args: string[],
  input = '',
  env: NodeJS.ProcessEnv = {},
): RunResult {
  const result = spawnSync('bash', [join(dir, 'install-termux.sh'), ...args], {
    cwd: dir,
    encoding: 'utf-8',
    env: { ...process.env, ...env },
    input,
    timeout: 30_000,
  });
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function writeAnswers(...answers: string[]): string {
  return `${answers.join('\n')}\n`;
}

function readEnv(dir: string): string {
  return readFileSync(join(dir, '.env'), 'utf-8');
}

afterEach(() => {
  for (const dir of sandboxes.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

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
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf-8')) as {
      devDependencies?: Record<string, string>;
    };

    expect(pkg.devDependencies?.vite).toBeTruthy();
  });

  it('applies the whatsapp-rust-bridge patch even with --ignore-scripts', () => {
    expect(script).toContain('npm run postinstall');
  });
});

describe('install-termux.sh interactive .env setup', () => {
  it('asks for required and optional values and writes a secure .env', () => {
    const dir = createSandbox();
    const result = runInstaller(
      dir,
      ['--configure-only'],
      writeAnswers(
        'abc', // invalid owner number, must ask again
        '+52 155 1234 5678',
        '5215511111111, 5215522222222@s.whatsapp.net',
        'y',
        '123', // invalid bot phone, must ask again
        '+52 155 9999 8888',
        '', // OWNER_JID defaults to the owner JID
        '', // BOT_NAME defaults to OrbitBot
        '!',
        'gsk_test_secret_123',
      ),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Invalid owner number');
    expect(result.stdout).toContain('Invalid phone number');

    const env = readEnv(dir);
    expect(env).toContain('BOT_NAME="OrbitBot"');
    expect(env).toContain('BOT_PREFIX="!"');
    expect(env).toMatch(/^OWNERS=5215512345678$/m);
    expect(env).toMatch(/^OWNER_JIDS=5215511111111,5215522222222@s\.whatsapp\.net$/m);
    expect(env).toMatch(/^OWNER_JID=5215512345678@s\.whatsapp\.net$/m);
    expect(env).toMatch(/^USE_PAIRING_CODE=true$/m);
    expect(env).toMatch(/^PHONE_NUMBER=\+5215599998888$/m);
    expect(env).toMatch(/^GROQ_API_KEY=gsk_test_secret_123$/m);
    expect(env).toMatch(/^SESSION_ENCRYPTION_KEY=[0-9a-f]{128}$/m);
    expect(env).toMatch(/^PANEL_WEBHOOK_TOKEN=[0-9a-f]{64}$/m);

    expect(env).toContain('# ===================== REQUIRED =====================');
    expect(env).toContain('# ===================== OPTIONAL =====================');
    expect(env).toContain('https://console.groq.com/keys');
    expect(env).toContain('https://developers.giphy.com/dashboard/');
    expect(env).toContain('https://api.imgur.com/oauth2/addclient');
    expect(env).toContain('https://www.themoviedb.org/settings/api');
    expect(env).toContain('https://newsdata.io');
    expect(env).toContain('https://pixabay.com/api/docs');
    expect(env).toContain('https://www.pexels.com/api/');

    const sessionKey = /^SESSION_ENCRYPTION_KEY=(.+)$/m.exec(env)?.[1] ?? '';
    const panelToken = /^PANEL_WEBHOOK_TOKEN=(.+)$/m.exec(env)?.[1] ?? '';
    expect(sessionKey).not.toBe('');
    expect(panelToken).not.toBe('');

    const log = readFileSync(join(dir, 'install-termux.log'), 'utf-8');
    const visible = `${result.stdout}\n${result.stderr}\n${log}`;
    for (const secret of ['gsk_test_secret_123', sessionKey, panelToken]) {
      expect(visible).not.toContain(secret);
    }

    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
  });

  it('accepts QR mode without a bot phone number and keeps optional keys empty', () => {
    const dir = createSandbox();
    const result = runInstaller(
      dir,
      ['--configure-only'],
      writeAnswers('5215512345678', '', 'n', '', '', '', '', ''),
    );

    expect(result.status).toBe(0);
    const env = readEnv(dir);
    expect(env).toMatch(/^OWNERS=5215512345678$/m);
    expect(env).toMatch(/^OWNER_JIDS=$/m);
    expect(env).toMatch(/^USE_PAIRING_CODE=false$/m);
    expect(env).toMatch(/^PHONE_NUMBER=$/m);
    expect(env).toMatch(/^OWNER_JID=5215512345678@s\.whatsapp\.net$/m);
    expect(env).toMatch(/^BOT_NAME="OrbitBot"$/m);
    expect(env).toMatch(/^BOT_PREFIX="\."$/m);
    expect(env).toMatch(/^GROQ_API_KEY=$/m);
  });

  it('sanitizes optional values and falls back to safe defaults', () => {
    const dir = createSandbox();
    const result = runInstaller(
      dir,
      ['--configure-only'],
      writeAnswers(
        '5215512345678',
        '',
        'n',
        '',
        'not a jid',
        'Bot "Name"',
        'a b',
        'gsk secret_with space',
      ),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Invalid report JID');
    expect(result.stdout).toContain('Invalid command prefix');

    const env = readEnv(dir);
    expect(env).toMatch(/^OWNER_JID=5215512345678@s\.whatsapp\.net$/m);
    expect(env).toMatch(/^BOT_NAME="Bot Name"$/m);
    expect(env).toMatch(/^BOT_PREFIX="\."$/m);
    expect(env).toMatch(/^GROQ_API_KEY=gsksecret_withspace$/m);
  });

  it('writes a documented template without prompting with --no-input', () => {
    const dir = createSandbox();
    const result = runInstaller(dir, ['--configure-only', '--no-input']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('OWNERS: empty (REQUIRED)');
    expect(result.stdout).toContain('PHONE_NUMBER: empty (REQUIRED for pairing code)');

    const env = readEnv(dir);
    expect(env).toMatch(/^OWNERS=$/m);
    expect(env).toMatch(/^PHONE_NUMBER=$/m);
    expect(env).toMatch(/^GROQ_API_KEY=$/m);
    expect(env).toMatch(/^SESSION_ENCRYPTION_KEY=[0-9a-f]{128}$/m);
    expect(env).toMatch(/^PANEL_WEBHOOK_TOKEN=[0-9a-f]{64}$/m);
    expect(env).toContain('# ===================== REQUIRED =====================');
    expect(env).toContain('# ===================== OPTIONAL =====================');
    expect(env).toContain('https://console.groq.com/keys');
    expect(statSync(join(dir, '.env')).mode & 0o777).toBe(0o600);
  });

  it('preserves an existing .env and keeps a backup when --reconfigure is used', () => {
    const dir = createSandbox();
    const first = runInstaller(dir, ['--configure-only', '--no-input']);
    expect(first.status).toBe(0);
    const oldEnv = readEnv(dir);

    const second = runInstaller(
      dir,
      ['--configure-only', '--reconfigure'],
      writeAnswers('5215512345678', '', 'n', '', '', '', '', ''),
    );
    expect(second.status).toBe(0);
    const newEnv = readEnv(dir);
    expect(newEnv).toMatch(/^OWNERS=5215512345678$/m);
    expect(newEnv).not.toBe(oldEnv);

    const backups = readdirSync(dir).filter(name => name.startsWith('.env.bak.'));
    expect(backups).toHaveLength(1);
    expect(readFileSync(join(dir, backups[0]), 'utf-8')).toBe(oldEnv);
    expect(statSync(join(dir, backups[0])).mode & 0o777).toBe(0o600);

    const third = runInstaller(dir, ['--configure-only', '--no-input']);
    expect(third.status).toBe(0);
    expect(readEnv(dir)).toBe(newEnv);
  });

  it('documents configuration flags in --help', () => {
    const dir = createSandbox();
    const result = runInstaller(dir, ['--help']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('--configure-only');
    expect(result.stdout).toContain('--reconfigure');
    expect(result.stdout).toContain('--no-input');
    expect(result.stdout).toContain('--no-anim');
    expect(result.stdout).toContain('OWNERS');
    expect(result.stdout).toContain('https://console.groq.com/keys');
  });

  it('prints the static Milky Way banner and accepts --no-anim', () => {
    const dir = createSandbox();
    const result = runInstaller(dir, ['--configure-only', '--no-input', '--no-anim']);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('𝓞𝓡𝓑𝓘𝓣 𝓑𝓞𝓣   v0.0.0-test');
    expect(result.stdout).toContain('Owner & Developer');
    expect(result.stdout).toContain('@carlosgarcia-tech');
    expect(result.stdout).toContain('✹');
    expect(result.stdout).toContain('✶');
    expect(result.stdout).not.toContain('\u001b[');
  });

  it('adapts the developer name art to the terminal width', () => {
    const wideDir = createSandbox();
    const wide = runInstaller(
      wideDir,
      ['--configure-only', '--no-input', '--no-anim'],
      '',
      { COLUMNS: '56', TERM: 'xterm' },
    );
    expect(wide.status).toBe(0);
    expect(wide.stdout).toContain(
      '   _______       ______ __________________      _____ ',
    );
    expect(wide.stdout).toContain(
      '   __  __ \\_________  /____(_)_  /___  __ )_______  /_ ',
    );

    const narrowDir = createSandbox();
    const narrow = runInstaller(
      narrowDir,
      ['--configure-only', '--no-input', '--no-anim'],
      '',
      { COLUMNS: '30', TERM: 'xterm' },
    );
    expect(narrow.status).toBe(0);
    expect(narrow.stdout).toContain('CARLOS GARCIA');
  });
});
