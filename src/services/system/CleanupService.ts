/**
 * CleanupService.ts
 *
 * Periodic housekeeping: removes long-inactive user records, disables expired
 * licences and applies table retention (dedup ledger and moderation history).
 *
 * Both timers are unref'd so they never hold the process open, and the first
 * run is delayed five minutes to keep it off the startup path. Owners are never
 * removed regardless of activity.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

import { serviceManager } from './Servicemanager.js';
import { retentionRepository } from '@/repositories/RetentionRepository.js';
import {
  STICKER_SNAPSHOT_RETENTION_MS,
  stickerMetricsRepository,
} from '@/repositories/StickerMetricsRepository.js';
import { stickerMetricsHistory } from '@/services/media/stickerMetricsHistory.js';
import { logger, logError } from '@/utils/logger.js';

export class CleanupService {
  private cleanupInterval: NodeJS.Timeout | null = null;
  private initialCleanupTimer: NodeJS.Timeout | null = null;
  /** Hourly sweep. */
  private readonly CLEANUP_INTERVAL = 60 * 60 * 1000;
  /** Users untouched for longer than this are considered inactive. */
  private readonly INACTIVITY_THRESHOLD = 7 * 24 * 60 * 60 * 1000;

  /**
   * Starts the sweep timers. Idempotent: a second call is logged and ignored so
   * a double `start()` cannot leave two overlapping intervals running.
   */
  start(): void {
    if (this.cleanupInterval) {
      logger.warn('CleanupService ya está corriendo');
      return;
    }

    logger.debug('🧹 Servicio de limpieza iniciado');

    this.initialCleanupTimer = setTimeout(
      () => {
        void this.cleanup().catch(error => {
          logError('[CleanupService] Initial cleanup error', error);
        });
      },
      5 * 60 * 1000,
    );
    this.initialCleanupTimer.unref();

    this.cleanupInterval = setInterval(() => {
      void this.cleanup().catch(error => {
        logError('[CleanupService] Scheduled cleanup error', error);
      });
    }, this.CLEANUP_INTERVAL);
    this.cleanupInterval.unref();
  }

  /** Clears both timers. */
  stop(): void {
    if (this.initialCleanupTimer) {
      clearTimeout(this.initialCleanupTimer);
      this.initialCleanupTimer = null;
    }
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
      logger.info('🧹 Servicio de limpieza detenido');
    }
  }

  /**
   * Scheduled sweep.
   *
   * Licence expiry runs in its own try/catch so a licensing failure cannot abort
   * the user cleanup that already succeeded.
   */
  private async cleanup(): Promise<void> {
    try {
      logger.info('🧹 Ejecutando limpieza...');

      const now = Date.now();
      const users = await serviceManager.userService.getAllUsers();
      let removedCount = 0;

      const inactiveUsers = users.filter(
        user => !user.isOwner && now - user.updatedAt > this.INACTIVITY_THRESHOLD,
      );
      await Promise.all(
        inactiveUsers.map(user =>
          serviceManager.db.delete('users', user.jid).then(() => {
            removedCount++;
            logger.debug(`🗑️ Usuario inactivo eliminado: ${user.name}`);
          }),
        ),
      );

      try {
        const licensesDisabled = await serviceManager.licenseService.disableExpiredLicenses();
        if (licensesDisabled > 0) {
          logger.info(`[Cleanup] ${licensesDisabled} licencia(s) vencida(s) deshabilitada(s)`);
        }
      } catch (licenseError) {
        logError('[CleanupService] Error verificando licencias:', licenseError);
      }

      this.runRetention();
      this.persistStickerMetrics();

      if (removedCount > 0) {
        logger.info(`🧹 Limpieza completada: ${removedCount} usuario(s) eliminado(s)`);
      } else {
        logger.info('🧹 Limpieza completada: Sin usuarios para eliminar');
      }
    } catch (error) {
      logError('Error en limpieza:', error);
    }
  }

  /**
   * Prunes the tables whose rows expire.
   *
   * Runs in its own try/catch: retention is housekeeping, so a SQLite error must
   * not abort the user and licence cleanup that already succeeded.
   */
  private runRetention(): void {
    try {
      const result = retentionRepository.purge();
      if (result.processedMessages > 0 || result.moderationLogs > 0) {
        logger.info(
          `[Cleanup] retención: ${result.processedMessages} mensaje(s) procesado(s) ` +
            `y ${result.moderationLogs} registro(s) de moderación eliminados`,
        );
      }
    } catch (error) {
      logError('[CleanupService] Error aplicando retención:', error);
    }
  }

  /**
   * Stores one sticker-metrics snapshot and drops expired ones.
   *
   * Runs in its own try/catch: a missing analytics row must not abort the user
   * and licence cleanup. An empty window records nothing.
   */
  private persistStickerMetrics(): void {
    try {
      const inserted = stickerMetricsHistory.capture();
      const removed = stickerMetricsRepository.purge(Date.now() - STICKER_SNAPSHOT_RETENTION_MS);
      if (inserted !== null || removed > 0) {
        logger.debug(`[Cleanup] sticker metrics: snapshot=${inserted ?? 'none'} purged=${removed}`);
      }
    } catch (error) {
      logError('[CleanupService] Error persistiendo métricas de stickers:', error);
    }
  }

  /**
   * Runs the sweep immediately on demand (owner command / panel action).
   * @returns Number of users removed.
   */
  async cleanupNow(): Promise<number> {
    logger.info('🧹 Ejecutando limpieza manual...');
    const now = Date.now();
    const users = await serviceManager.userService.getAllUsers();
    let removedCount = 0;

    const inactiveUsers = users.filter(
      user => !user.isOwner && now - user.updatedAt > this.INACTIVITY_THRESHOLD,
    );
    await Promise.all(
      inactiveUsers.map(user =>
        serviceManager.db.delete('users', user.jid).then(() => {
          removedCount++;
        }),
      ),
    );

    logger.info(`🧹 Limpieza manual completada: ${removedCount} usuario(s) eliminado(s)`);
    this.runRetention();
    this.persistStickerMetrics();
    return removedCount;
  }

  /**
   * Deletes a single user.
   * Owners are protected: the call returns false rather than deleting them.
   */
  async removeUser(jid: string): Promise<boolean> {
    try {
      const user = await serviceManager.userService.getUser(jid);
      if (user.isOwner) {
        logger.warn('No se puede eliminar a un owner');
        return false;
      }
      await serviceManager.db.delete('users', jid);
      logger.info(`🗑️  Usuario eliminado: ${jid}`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * User counts split by owner / active / inactive.
   * Owners are counted separately and never fall into the inactive bucket.
   */
  async getStats(): Promise<{ total: number; active: number; inactive: number; owners: number }> {
    const users = await serviceManager.userService.getAllUsers();
    const now = Date.now();
    let activeCount = 0;
    let inactiveCount = 0;
    let ownerCount = 0;

    for (const user of users) {
      if (user.isOwner) {
        ownerCount++;
        continue;
      }
      const inactiveTime = now - user.updatedAt;
      if (inactiveTime > this.INACTIVITY_THRESHOLD) inactiveCount++;
      else activeCount++;
    }

    return {
      total: users.length,
      active: activeCount,
      inactive: inactiveCount,
      owners: ownerCount,
    };
  }
}

export const cleanupService = new CleanupService();
