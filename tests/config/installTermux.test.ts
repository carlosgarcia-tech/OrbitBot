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
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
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

const FUNCTIONS_SCRIPT = 'install-termux-functions.sh';
const BASE_TERMUX_PACKAGES = [
  'git',
  'nodejs',
  'python',
  'python-pip',
  'binutils',
  'ffmpeg',
  'libwebp',
  'imagemagick',
  'bc',
  'jq',
  'curl',
  'wget',
  'tar',
  'zip',
  'unzip',
];
const BUILD_TERMUX_PACKAGES = [
  'clang',
  'make',
  'pkg-config',
  'libjpeg-turbo',
  'libpng',
  'zlib',
];

function createFunctionsSandbox(): string {
  const dir = createSandbox();
  const withoutMain = script.replace(/\nmain "\$@"\s*$/, '\n');
  if (withoutMain === script) {
    throw new Error('Could not strip main() from install-termux.sh');
  }
  writeFileSync(join(dir, FUNCTIONS_SCRIPT), withoutMain);
  return dir;
}

function writeFakeCommand(bin: string, name: string, body: string): void {
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/bash\n${body}\n`);
  chmodSync(file, 0o755);
}

function createFakeBin(dir: string): string {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const hostTools = [
    'awk',
    'cut',
    'date',
    'dirname',
    'find',
    'head',
    'ls',
    'sed',
    'stat',
    'stty',
    'tail',
    'tr',
    'tput',
  ];
  for (const tool of hostTools) {
    const lookup = spawnSync('/bin/bash', ['-c', `command -v ${tool}`], {
      encoding: 'utf-8',
    });
    const target = lookup.stdout.trim();
    if (target) {
      symlinkSync(target, join(bin, tool));
    }
  }
  return bin;
}

interface FakeLogs {
  pkg: string;
  pip: string;
  npm: string;
}

function setupFakeCommands(dir: string): { bin: string; logs: FakeLogs } {
  const bin = createFakeBin(dir);
  const logs: FakeLogs = {
    pkg: join(dir, 'pkg.log'),
    pip: join(dir, 'pip.log'),
    npm: join(dir, 'npm.log'),
  };

  writeFakeCommand(
    bin,
    'dpkg-query',
    `package_name="\${@: -1}"
for installed in $INSTALLED_PACKAGES; do
    if [ "$installed" = "$package_name" ]; then
        printf 'install ok installed'
        exit 0
    fi
done
exit 1`,
  );
  writeFakeCommand(
    bin,
    'pkg',
    `printf '%s\\n' "$*" >> "$FAKE_PKG_LOG"
if [ "$1" = "list-installed" ]; then
    for package_name in $INSTALLED_PACKAGES; do
        printf '%s/stable\\n' "$package_name"
    done
fi
exit 0`,
  );
  writeFakeCommand(
    bin,
    'pip',
    `printf '%s\\n' "$*" >> "$FAKE_PIP_LOG"
exit 0`,
  );
  writeFakeCommand(
    bin,
    'npm',
    `printf '%s\\n' "$*" >> "$FAKE_NPM_LOG"
if [ "$1" = "--version" ]; then
    echo "11.0.0"
    exit 0
fi
exit 0`,
  );
  writeFakeCommand(
    bin,
    'node',
    `if [ "$1" = "-p" ] && [ "$2" = 'process.versions.node.split(".")[0]' ]; then
    echo 24
    exit 0
fi
exec ${JSON.stringify(process.execPath)} "$@"`,
  );
  writeFakeCommand(
    bin,
    'python3',
    `if [ "$1" = "--version" ]; then
    echo "Python 3.12.0"
    exit 0
fi
if [ "$1" = "-c" ] && [[ "$2" == *find_spec* ]]; then
    module="\${@: -1}"
    for installed in $INSTALLED_MODULES; do
        if [ "$installed" = "$module" ]; then
            exit 0
        fi
    done
    exit 1
fi
exit 1`,
  );
  writeFakeCommand(
    bin,
    'git',
    `if [ "$1" = "--version" ]; then
    echo "git version 2.45.0"
    exit 0
fi
exit 0`,
  );
  writeFakeCommand(
    bin,
    'ffmpeg',
    `if [ "$1" = "-version" ]; then
    echo "ffmpeg version 7.0"
    exit 0
fi
exit 0`,
  );
  writeFakeCommand(
    bin,
    'img2webp',
    `if [ "$1" = "-version" ]; then
    echo "img2webp version 1.0"
    exit 0
fi
exit 0`,
  );

  return { bin, logs };
}

function runFunctions(
  dir: string,
  bin: string,
  command: string,
  env: NodeJS.ProcessEnv = {},
): RunResult {
  const result = spawnSync(
    '/bin/bash',
    [
      '-c',
      `set -euo pipefail\nsource ${JSON.stringify(join(dir, FUNCTIONS_SCRIPT))}\n${command}`,
    ],
    {
      cwd: dir,
      encoding: 'utf-8',
      env: {
        ...process.env,
        PATH: bin,
        FAKE_PKG_LOG: join(dir, 'pkg.log'),
        FAKE_PIP_LOG: join(dir, 'pip.log'),
        FAKE_NPM_LOG: join(dir, 'npm.log'),
        ...env,
      },
      timeout: 30_000,
    },
  );
  if (result.error) {
    throw result.error;
  }
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function readLog(path: string): string[] {
  if (!existsSync(path)) {
    return [];
  }
  return readFileSync(path, 'utf-8')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

function writeNodeFixture(dir: string, installedPackages: string[]): void {
  writeFileSync(
    join(dir, 'package-lock.json'),
    JSON.stringify(
      {
        name: 'orbit',
        version: '0.0.0-test',
        lockfileVersion: 3,
        packages: {
          '': {
            name: 'orbit',
            version: '0.0.0-test',
            dependencies: { 'left-pad': '1.0.0' },
          },
          'node_modules/left-pad': { version: '1.0.0' },
          'node_modules/right-pad': { version: '1.0.0' },
        },
      },
      null,
      2,
    ),
  );
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  writeFileSync(
    join(dir, 'node_modules', '.package-lock.json'),
    '{"lockfileVersion":3,"packages":{}}\n',
  );
  for (const packageName of installedPackages) {
    const packageDir = join(dir, 'node_modules', packageName);
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(join(packageDir, 'package.json'), '{"name":"test"}\n');
  }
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

describe('install-termux.sh idempotency', () => {
  it('skips pkg update and install when all base packages are installed', () => {
    const dir = createFunctionsSandbox();
    const { bin, logs } = setupFakeCommands(dir);
    const result = runFunctions(dir, bin, 'INSTALL_MODE=minimal; install_system_deps', {
      INSTALLED_PACKAGES: BASE_TERMUX_PACKAGES.join(' '),
      INSTALLED_MODULES: 'yt_dlp',
    });

    expect(result.status).toBe(0);
    expect(readLog(logs.pkg)).toEqual([]);
    expect(result.stdout).toContain('base packages: all packages already installed');
    expect(result.stdout).toContain('yt-dlp already installed - skipping');
  });

  it('installs only the missing Termux packages', () => {
    const dir = createFunctionsSandbox();
    const { bin, logs } = setupFakeCommands(dir);
    const installed = BASE_TERMUX_PACKAGES.filter(
      (packageName) => packageName !== 'ffmpeg' && packageName !== 'jq',
    );
    const result = runFunctions(dir, bin, 'INSTALL_MODE=minimal; install_system_deps', {
      INSTALLED_PACKAGES: installed.join(' '),
      INSTALLED_MODULES: 'yt_dlp',
    });

    expect(result.status).toBe(0);
    expect(readLog(logs.pkg)).toEqual(['update -y', 'install -y ffmpeg jq']);
    expect(result.stdout).toContain('Missing base packages: ffmpeg jq');
  });

  it('installs only missing Python tools and skips installed ones', () => {
    const dir = createFunctionsSandbox();
    const { bin, logs } = setupFakeCommands(dir);
    const result = runFunctions(dir, bin, 'INSTALL_MODE=full; install_extra_tools', {
      INSTALLED_PACKAGES: BUILD_TERMUX_PACKAGES.join(' '),
      INSTALLED_MODULES: 'fitz pptx',
    });

    expect(result.status).toBe(0);
    expect(readLog(logs.pip)).toEqual([
      'install --disable-pip-version-check yt-dlp',
      'install --disable-pip-version-check pdf2docx',
    ]);
    expect(readLog(logs.pkg)).toEqual([]);
    expect(result.stdout).toContain('PyMuPDF already installed - skipping');
    expect(result.stdout).toContain('python-pptx already installed - skipping');
    expect(result.stdout).toContain('yt-dlp installed');
    expect(result.stdout).toContain('pdf2docx installed (pdf -> docx)');
  });

  it('skips yt-dlp pip install when it is already available', () => {
    const dir = createFunctionsSandbox();
    const { bin, logs } = setupFakeCommands(dir);
    const result = runFunctions(dir, bin, 'INSTALL_MODE=minimal; install_extra_tools', {
      INSTALLED_PACKAGES: '',
      INSTALLED_MODULES: 'yt_dlp',
    });

    expect(result.status).toBe(0);
    expect(readLog(logs.pip)).toEqual([]);
    expect(result.stdout).toContain('yt-dlp already installed - skipping');
  });

  it('skips npm install and rebuild when node_modules is complete', () => {
    const dir = createFunctionsSandbox();
    const { bin, logs } = setupFakeCommands(dir);
    writeNodeFixture(dir, ['left-pad', 'right-pad']);
    const result = runFunctions(dir, bin, 'INSTALL_MODE=full; install_nodejs_deps', {
      INSTALLED_PACKAGES: '',
      INSTALLED_MODULES: '',
    });

    expect(result.status).toBe(0);
    expect(readLog(logs.npm)).toEqual(['ls --depth=0 --omit=peer']);
    expect(result.stdout).toContain('npm dependencies already installed - skipping download');
  });

  it('repairs an incomplete node_modules in place without deleting it', () => {
    const dir = createFunctionsSandbox();
    const { bin, logs } = setupFakeCommands(dir);
    writeNodeFixture(dir, ['right-pad']);
    writeFileSync(join(dir, 'node_modules', 'keep-me.txt'), 'existing\n');
    const result = runFunctions(dir, bin, 'INSTALL_MODE=full; install_nodejs_deps', {
      INSTALLED_PACKAGES: '',
      INSTALLED_MODULES: '',
    });

    expect(result.status).toBe(0);
    expect(readLog(logs.npm)).toEqual(['install --omit=peer --prefer-offline']);
    expect(existsSync(join(dir, 'node_modules', 'keep-me.txt'))).toBe(true);
    expect(result.stdout).toContain('node_modules is incomplete');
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
