import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackupAssessment } from '@/services/system/DatabaseBackupService.js';

describe('HealthCheckService - Module Structure', () => {
  it('should export HealthCheckService class', async () => {
    const module = await import('@/services/system/HealthCheckService.js');
    expect(module.HealthCheckService).toBeDefined();
  });

  it('should export AutoRestartService class', async () => {
    const module = await import('@/services/system/HealthCheckService.js');
    expect(module.AutoRestartService).toBeDefined();
  });

  it('ServiceManager exposes the health check and auto-restart without an import cycle', async () => {
    const { serviceManager } = await import('@/services/system/Servicemanager.js');
    expect(serviceManager.healthCheckService).toBeDefined();
    expect(serviceManager.autoRestartService).toBeDefined();
  });
});

describe('HealthCheckService - Type Definitions', () => {
  it('should have valid HealthCheckResult structure', () => {
    const mockResult: any = {
      healthy: true,
      status: 'healthy' as const,
      timestamp: new Date().toISOString(),
      uptime: 1000,
      checks: [],
      summary: { total: 0, passed: 0, failed: 0, warnings: 0 },
      alerts: [],
    };

    expect(mockResult.healthy).toBe(true);
    expect(['healthy', 'degraded', 'unhealthy']).toContain(mockResult.status);
    expect(typeof mockResult.timestamp).toBe('string');
    expect(Array.isArray(mockResult.checks)).toBe(true);
    expect(Array.isArray(mockResult.alerts)).toBe(true);
  });

  it('should have valid HealthCheck structure', () => {
    const mockCheck: any = {
      name: 'test',
      status: 'pass' as const,
      message: 'OK',
      latency: 10,
    };

    expect(['pass', 'warn', 'fail']).toContain(mockCheck.status);
    expect(typeof mockCheck.latency).toBe('number');
  });

  it('should have valid SystemMetrics structure', () => {
    const mockMetrics: any = {
      memory: {
        used: 100,
        total: 1000,
        percentage: 10,
        rss: 50000000,
        systemTotal: 4000000000,
        systemPercentage: 1.25,
      },
      cpu: { usage: 5 },
      process: {
        uptime: 100,
        pid: 1234,
        platform: 'linux',
        nodeVersion: 'v20.0.0',
      },
    };

    expect(mockMetrics.memory).toHaveProperty('rss');
    expect(mockMetrics.memory).toHaveProperty('systemTotal');
    expect(mockMetrics.memory).toHaveProperty('systemPercentage');
    expect(mockMetrics.cpu).toHaveProperty('usage');
    expect(mockMetrics.process).toHaveProperty('pid');
  });
});

describe('HealthCheckService - Constants', () => {
  it('MEM_WARN_PCT vale 40', async () => {
    const { MEM_WARN_PCT } = await import('@/services/system/HealthCheckService.js');
    expect(MEM_WARN_PCT).toBe(40);
  });

  it('MEM_CRITICAL_PCT vale 60', async () => {
    const { MEM_CRITICAL_PCT } = await import('@/services/system/HealthCheckService.js');
    expect(MEM_CRITICAL_PCT).toBe(60);
  });
});

describe('AutoRestartService - Configuration', () => {
  it('exposes the real default configuration', async () => {
    const { DEFAULT_RESTART_CONFIG } = await import('@/services/system/HealthCheckService.js');

    expect(DEFAULT_RESTART_CONFIG.enabled).toBe(true);
    expect(DEFAULT_RESTART_CONFIG.checkIntervalMs).toBe(60000);
    expect(DEFAULT_RESTART_CONFIG.restartThreshold.consecutiveFailures).toBe(5);
    expect(DEFAULT_RESTART_CONFIG.restartThreshold.memoryPercentage).toBe(70);
    expect(DEFAULT_RESTART_CONFIG.restartThreshold.errorRate).toBe(20);
  });

  it('getInstance always returns the same instance', async () => {
    const { AutoRestartService } = await import('@/services/system/HealthCheckService.js');

    expect(AutoRestartService.getInstance()).toBe(AutoRestartService.getInstance());
  });
});

describe('HealthCheckService - Database backup probe', () => {
  const HOUR_MS = 60 * 60 * 1000;
  const staleAfterMs = 12 * HOUR_MS;

  afterEach(() => vi.restoreAllMocks());

  /**
   * Runs the real aggregate with a stubbed backup verdict.
   *
   * @param assessment Verdict the backup service should report.
   * @returns The `database_backup` probe, if the aggregate ran it.
   */
  async function runWith(assessment: BackupAssessment) {
    const { databaseBackupService } = await import('@/services/system/DatabaseBackupService.js');
    const { healthCheckService } = await import('@/services/system/HealthCheckService.js');
    vi.spyOn(databaseBackupService, 'assessFreshness').mockReturnValue(assessment);
    const result = await healthCheckService.performHealthCheck();
    return result.checks.find(check => check.name === 'database_backup');
  }

  it('runs the probe inside the aggregate', async () => {
    const check = await runWith({ state: 'current', ageMs: HOUR_MS, staleAfterMs });

    expect(check).toBeDefined();
  });

  it('passes when the newest snapshot is fresh', async () => {
    const check = await runWith({ state: 'current', ageMs: HOUR_MS, staleAfterMs });

    expect(check?.status).toBe('pass');
    expect(check?.message).toContain('1h');
  });

  it('warns when the snapshot is older than the threshold', async () => {
    const check = await runWith({ state: 'stale', ageMs: 13 * HOUR_MS, staleAfterMs });

    expect(check?.status).toBe('warn');
    expect(check?.message).toContain('13h');
  });

  it('warns before the first snapshot exists', async () => {
    const check = await runWith({ state: 'missing', ageMs: null, staleAfterMs });

    expect(check?.status).toBe('warn');
    expect(check?.message).toBe('No database snapshot yet');
  });

  it('passes when backups are disabled on purpose', async () => {
    const check = await runWith({ state: 'disabled', ageMs: null, staleAfterMs });

    expect(check?.status).toBe('pass');
  });
});
