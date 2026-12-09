/**
 * deployScript.test.ts
 *
 * Regression guard for `deploy.sh`. The deploy host often has a slow link, so
 * the script must prefetch `alpine` and Redis in parallel while the OrbitBot
 * image is prepared, never pull `alpine` silently inside a redirected
 * `docker run`, and avoid fixed sleeps that make a healthy deploy feel stuck.
 * It must also keep the exact container-state checks and the save/load helpers.
 *
 * @author **Carlos G**
 */

import { execFileSync, spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const SCRIPT_PATH = join(process.cwd(), 'deploy.sh');
const script = readFileSync(SCRIPT_PATH, 'utf-8');

describe('deploy.sh', () => {
  it('parses without syntax errors', () => {
    expect(() => execFileSync('bash', ['-n', SCRIPT_PATH], { stdio: 'pipe' })).not.toThrow();
  });

  it('prefetches alpine and redis in parallel before the steps', () => {
    expect(script).toContain('prefetch_images()');
    expect(script).toContain('for img in alpine "$REDIS_IMAGE"; do');
    expect(script).toContain('pids+=("$!")');
    expect(script).toContain('sleep $(( i * 3 ))');

    const boot = script.indexOf('boot_screen\nensure_docker\nensure_env');
    const prefetch = script.indexOf('\nprefetch_images\n', boot);
    const steps = script.indexOf('if $UPDATE_MODE; then\n\n  step 1', prefetch);

    expect(boot).toBeGreaterThan(-1);
    expect(prefetch).toBeGreaterThan(boot);
    expect(steps).toBeGreaterThan(prefetch);
  });

  it('acquires the orbit image exactly once, inside the prefetch', () => {
    const calls = script.match(/^\s{2}acquire_image\s*$/gm) ?? [];

    expect(calls).toHaveLength(1);
  });

  it('builds the selected target with BuildKit and a persistent local cache', () => {
    expect(script).toContain('ORBIT_BUILD_CACHE="${ORBIT_BUILD_CACHE:-1}"');
    expect(script).toContain(
      'ORBIT_BUILD_CACHE_DIR="${ORBIT_BUILD_CACHE_DIR:-$PWD/data/.docker-cache}"',
    );
    expect(script).toContain('build_image || fail');
    expect(script).toContain('--cache-from "type=local,src=${ORBIT_BUILD_CACHE_DIR}"');
    expect(script).toContain('--cache-to "type=local,dest=${ORBIT_BUILD_CACHE_DIR},mode=max"');
    expect(script).toContain(
      'DOCKER_BUILDKIT=1 docker build --target "$DOCKER_TARGET" -t "$IMAGE" .',
    );
  });

  it('can opt out of the local cache and documents the variables', () => {
    expect(script).toContain('ORBIT_BUILD_CACHE=0');
    expect(script).toContain('ORBIT_BUILD_CACHE_DIR=/ruta');
  });

  it('defaults to the full variant and the runner target', () => {
    expect(script).toContain('ORBIT_VARIANT="${ORBIT_VARIANT:-full}"');
    expect(script).toContain('DEFAULT_DOCKER_TARGET="runner"');
    expect(script).toContain('DOCKER_TARGET="${DOCKER_TARGET:-$DEFAULT_DOCKER_TARGET}"');
    expect(script).toContain('IMAGE="ghcr.io/carlosgarcia-tech/orbitbot:${VERSION}"');
  });

  it('uses the core target and the core-version registry tag for the lean variant', () => {
    expect(script).toContain('[[ "$ORBIT_VARIANT" == "core" ]] && DEFAULT_DOCKER_TARGET="core"');
    expect(script).toContain('orbitbot:core-${VERSION}');
    expect(script).toContain('los comandos de documentos');
  });

  it('rejects an unknown ORBIT_VARIANT before touching Docker', () => {
    const result = spawnSync('/bin/bash', [SCRIPT_PATH], {
      encoding: 'utf-8',
      env: { ...process.env, ORBIT_VARIANT: 'wasm', PATH: '/nonexistent' },
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ORBIT_VARIANT debe ser 'full' o 'core'");
  });

  it('checks container state with docker inspect instead of grep', () => {
    expect(script).toContain("docker inspect -f '{{.State.Running}}' orbit 2>/dev/null");
    expect(script).toContain("docker inspect -f '{{.State.Running}}' orbit-redis 2>/dev/null");
    expect(script).not.toMatch(/docker ps --filter "name=\^orbit/);
  });

  it('waits for sessions or the database instead of a fixed sleep', () => {
    expect(script).not.toMatch(/^\s*sleep 6\s*$/m);
    expect(script).toContain('/app/orbitsession -mindepth 1 -maxdepth 1 -print -quit');
    expect(script).toContain('find /app/storage -name "*.db" -print -quit');
  });

  it('resolves save/load subcommands before validating the environment', () => {
    const save = script.indexOf('save-images)');
    const load = script.indexOf('load-images)');
    const validation = script.indexOf('case "${DEPLOY_ENV}" in');

    expect(save).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(-1);
    expect(validation).toBeGreaterThan(save);
    expect(validation).toBeGreaterThan(load);
  });

  it('documents the daemon download limit and the supported variables', () => {
    expect(script).toContain('max-concurrent-downloads');
    expect(script).toContain('REDIS_PULL_RETRIES');
    expect(script).toContain('PANEL_BIND');
  });
});
