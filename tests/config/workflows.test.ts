/**
 * workflows.test.ts
 *
 * Regression guard for the container publishing workflows. The Docker image is
 * the production target for amd64 servers and arm64 boards, and the native
 * media modules (@napi-rs/canvas, @resvg/resvg-js, node-webpmux) only work when
 * the matching optional binary is installed. A drift back to a single-platform
 * build would ship an image that crashes on arm64.
 *
 * @author **Carlos G**
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const readWorkflow = (file: string): string =>
  readFileSync(join(process.cwd(), '.github', 'workflows', file), 'utf-8');

const workflows = [
  ['ci.yml', readWorkflow('ci.yml')],
  ['release.yml', readWorkflow('release.yml')],
] as const;

describe.each(workflows)('%s', (_name, workflow) => {
  it('registers QEMU before Buildx so the arm64 build can run', () => {
    const qemu = workflow.indexOf('docker/setup-qemu-action');
    // Only the publishing job needs QEMU; the PR build job runs amd64 only, so
    // compare against the first Buildx *after* QEMU rather than the first one.
    const buildx = workflow.indexOf('docker/setup-buildx-action', qemu);

    expect(qemu).toBeGreaterThan(-1);
    expect(buildx).toBeGreaterThan(qemu);
  });

  it('publishes both amd64 and arm64', () => {
    expect(workflow).toContain('platforms: linux/amd64,linux/arm64');
  });

  it('lowercases the image reference for docker run', () => {
    expect(workflow).toMatch(/\$\{(IMAGE_NAME|GITHUB_REPOSITORY),,\}/);
  });

  it('smoke-tests the native media modules on arm64', () => {
    expect(workflow).toContain('--platform linux/arm64');
    expect(workflow).toContain('@napi-rs/canvas');
    expect(workflow).toContain('@resvg/resvg-js');
    expect(workflow).toContain('node-webpmux');
    expect(workflow).toContain('img2webp -version');
  });
});

describe('ci.yml pull-request image build', () => {
  const ci = readWorkflow('ci.yml');

  it('builds the core and full targets without pushing', () => {
    expect(ci).toContain("if: github.event_name == 'pull_request'");
    expect(ci).toContain('target: core');
    expect(ci).toContain('target: runner');
    expect(ci).toContain('push: false');
  });

  it('publishes the lean core image alongside the full one', () => {
    expect(ci).toContain('type=raw,value=core');
    expect(ci).toContain('type=raw,value=core-${{ steps.pkg.outputs.version }}');
  });
});

describe('release.yml publishing', () => {
  const release = readWorkflow('release.yml');

  it('creates the GitHub release idempotently', () => {
    // A release created manually (or by a previous run) must not fail the job.
    expect(release).not.toContain('actions/create-release');
    expect(release).toContain('gh release view "$TAG"');
    expect(release).toContain('gh release edit "$TAG"');
    expect(release).toContain('gh release create "$TAG"');
  });

  it('marks alpha and beta tags as prereleases', () => {
    expect(release).toMatch(/\*alpha\*\|\*beta\*\)\s*PRERELEASE="--prerelease"/);
  });
});

describe('ci.yml workflow hygiene', () => {
  const ci = readWorkflow('ci.yml');

  it('keeps the token read-only unless a job asks for more', () => {
    expect(ci).toMatch(/^permissions:\n {2}contents: read$/m);
    // The publishing job still needs to push images.
    expect(ci).toContain('packages: write');
  });

  it('cancels superseded pull-request runs but never main pushes', () => {
    expect(ci).toContain('concurrency:');
    expect(ci).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });

  it('blocks pull requests that add vulnerable dependencies', () => {
    expect(ci).toContain('actions/dependency-review-action');
    expect(ci).toContain('fail-on-severity: high');
    expect(ci).toContain('comment-summary-in-pr: on-failure');
  });
});

describe('release.yml verification gate', () => {
  const release = readWorkflow('release.yml');

  it('publishes only after the verification job passes', () => {
    expect(release).toMatch(/^ {2}release:\n {4}needs: verify$/m);
  });

  it('runs the same gates as CI, not just the Docker build', () => {
    expect(release).toContain('npm run commands:manifest:check');
    expect(release).toContain('npm run build');
    expect(release).toContain('npm run check');
    expect(release).toContain('npm run test:coverage');
  });

  it('refuses to publish when the tag and package.json disagree', () => {
    expect(release).toContain('does not match package.json version');
    expect(release).toContain('exit 1');
  });

  it('does not cancel a release that is already publishing', () => {
    expect(release).toContain('cancel-in-progress: false');
  });
});

describe('test type-checking', () => {
  const ci = readWorkflow('ci.yml');
  const packageJson = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf-8')) as {
    scripts: Record<string, string>;
  };
  const tsconfigTests = JSON.parse(
    readFileSync(join(process.cwd(), 'tsconfig.test.json'), 'utf-8'),
  ) as { include: string[] };

  it('runs the test type-check in the CI typecheck job', () => {
    expect(ci).toContain('npm run typecheck:tests');
  });

  it('includes the test type-check in the local check command', () => {
    expect(packageJson.scripts['typecheck:tests']).toBe('tsc -p tsconfig.test.json');
    expect(packageJson.scripts.check).toContain('npm run typecheck:tests');
  });

  it('points the test tsconfig at the tests directory', () => {
    expect(tsconfigTests.include).toContain('tests/**/*');
  });
});
