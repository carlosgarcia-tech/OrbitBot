/**
 * CleanupService.retention.test.ts
 *
 * The manual sweep must also apply table retention, and a retention failure
 * must not abort the user cleanup.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getAllUsers, deleteUser, disableExpiredLicenses } = vi.hoisted(() => ({
  getAllUsers: vi.fn(),
  deleteUser: vi.fn(),
  disableExpiredLicenses: vi.fn(),
}));

vi.mock('../../src/services/system/Servicemanager.js', () => ({
  serviceManager: {
    userService: { getAllUsers },
    db: { delete: deleteUser },
    licenseService: { disableExpiredLicenses },
  },
}));

import { CleanupService } from '../../src/services/system/CleanupService.js';
import { retentionRepository } from '../../src/repositories/RetentionRepository.js';

describe('CleanupService retention', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    getAllUsers.mockResolvedValue([]);
    deleteUser.mockResolvedValue(undefined);
    disableExpiredLicenses.mockResolvedValue(0);
  });

  it('prunes expired rows during a manual sweep', async () => {
    const purge = vi
      .spyOn(retentionRepository, 'purge')
      .mockReturnValue({ processedMessages: 4, moderationLogs: 2 });

    const removed = await new CleanupService().cleanupNow();

    expect(removed).toBe(0);
    expect(purge).toHaveBeenCalledTimes(1);
  });

  it('keeps working when retention fails', async () => {
    vi.spyOn(retentionRepository, 'purge').mockImplementation(() => {
      throw new Error('database is locked');
    });

    await expect(new CleanupService().cleanupNow()).resolves.toBe(0);
  });
});
