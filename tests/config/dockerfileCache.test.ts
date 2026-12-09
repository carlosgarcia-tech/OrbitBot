/**
 * dockerfileCache.test.ts
 *
 * The deploy host has a slow link, so the image build must never re-download
 * npm, apt, pip or cargo artifacts that a previous build already fetched.
 * These tests pin the BuildKit cache mounts and the offline-friendly flags.
 *
 * @author **Carlos G**
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf-8');
const dockerignore = readFileSync(join(root, '.dockerignore'), 'utf-8');
const gitignore = readFileSync(join(root, '.gitignore'), 'utf-8');

describe('Dockerfile build caches', () => {
  it('reuses npm tarballs and avoids registry round-trips', () => {
    expect(dockerfile).toContain('--mount=type=cache,target=/root/.npm,sharing=locked');
    expect(dockerfile).toContain('npm ci --prefer-offline --no-audit --no-fund');
  });

  it('reuses apt package lists and archives in both Debian stages', () => {
    const aptLists = dockerfile.match(/--mount=type=cache,target=\/var\/lib\/apt\/lists/g) ?? [];
    expect(aptLists).toHaveLength(2);
    expect(dockerfile).toContain('--mount=type=cache,target=/var/cache/apt,sharing=locked');
  });

  it('reuses pip wheels instead of disabling the cache', () => {
    expect(dockerfile).not.toContain('--no-cache-dir');
    expect(dockerfile.match(/--mount=type=cache,target=\/root\/\.cache\/pip/g)).toHaveLength(2);
  });

  it('reuses cargo registry and git checkouts', () => {
    expect(dockerfile).toContain(
      '--mount=type=cache,target=/usr/local/cargo/registry,sharing=locked',
    );
    expect(dockerfile).toContain('--mount=type=cache,target=/usr/local/cargo/git,sharing=locked');
  });

  it('keeps the local BuildKit cache out of the build context and git', () => {
    expect(dockerignore).toContain('data/.docker-cache/');
    expect(gitignore).toContain('data/.docker-cache/');
  });
});
