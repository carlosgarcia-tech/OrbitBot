/**
 * dockerCompose.test.ts
 *
 * Regression guard for the Compose stack. It must mount the same volumes the
 * app and `deploy.sh` use: the SQLite database lives in `/app/storage`, subbot
 * sessions in `/app/subbot-sessions` and temp files in `/app/temp`. A drift
 * here silently makes the database ephemeral.
 *
 * @author **Carlos G**
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const COMPOSE_PATH = join(process.cwd(), 'docker-compose.yml');
const compose = readFileSync(COMPOSE_PATH, 'utf-8');

describe('docker-compose stack', () => {
  it('persists the SQLite database through the storage volume', () => {
    expect(compose).toContain('orbit_storage:/app/storage');
  });

  it('mounts subbot sessions where the app reads them', () => {
    expect(compose).toContain('orbit_subbot_sessions:/app/subbot-sessions');
    expect(compose).toContain('SUBBOT_SESSIONS_PATH=/app/subbot-sessions');
  });

  it('mounts temp files at the path the app uses', () => {
    expect(compose).toContain('orbit_temp:/app/temp');
  });

  it('keeps the legacy subbot volume out of the stack', () => {
    expect(compose).not.toContain('orbit_subbots:');
    expect(compose).not.toContain('/app/data/subbot-sessions');
  });

  it('points assets at the path baked into the image', () => {
    expect(compose).toContain('ASSETS_DIR=/app/static/assets');
  });

  it('uses the same network name as deploy.sh', () => {
    expect(compose).toContain('name: orbit-network');
  });

  it('probes health with curl, which the runner image installs', () => {
    expect(compose).toContain("['CMD', 'curl', '-f', 'http://localhost:3000/api/health']");
    expect(compose).not.toContain('wget');
  });

  it('publishes the panel on loopback only by default', () => {
    expect(compose).toContain("'${PANEL_BIND:-127.0.0.1}:${PANEL_PORT:-3000}:3000'");
    expect(compose).not.toMatch(/^\s*-\s*["']?3000:3000/m);
  });

  it('lets the container listen on every interface behind the loopback mapping', () => {
    expect(compose).toContain('PANEL_HOST=0.0.0.0');
  });
});
