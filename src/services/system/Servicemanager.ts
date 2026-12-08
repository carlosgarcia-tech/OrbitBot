/**
 * Servicemanager.ts
 *
 * Composition root for the service layer: owns every domain service instance
 * and wires their dependencies together at startup.
 *
 * Services are exposed as fields on a singleton so the rest of the codebase can
 * reach them without importing a dozen modules or managing lifetimes itself.
 *
 * Startup order matters and is enforced here: the database is connected first,
 * then services are constructed in dependency order (LevelService needs
 * UserService, PrimeService needs GroupService), then background timers start.
 * Shutdown reverses it.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

import type { Database } from '../database/Database.js';
import { MongoDatabase } from '../database/MongoDatabase.js';
import { SQLiteAdapter } from '../database/SQLiteAdapter.js';
import {
  isLegacyJsonRequested,
  migrateLegacyJsonToSqlite,
  type LegacyMigrationReport,
} from '../database/JsonToSqliteMigration.js';
import { UserService } from '../database/UserService.js';
import { GroupService } from '../database/GroupService.js';
import { LevelService } from '../database/LevelService.js';
import { ModerationService } from '../moderation/ModerationService.js';
import { ReportService } from './ReportService.js';
import { OrbitToggleService } from './OrbitToggleService.js';
import { NsfwToggleService } from './NsfwToggleService.js';
import { PrimeService } from './PrimeService.js';
import { licenseService } from './LicenseService.js';
import { config } from '@/config/index.js';
import { logger, logError } from '@/utils/logger.js';
import { cleanupService } from './CleanupService.js';
import { healthCheckService, AutoRestartService } from './HealthCheckService.js';
import { sessionBackupService } from './SessionBackupService.js';
import { databaseBackupService } from './DatabaseBackupService.js';
import { persistenceService } from './PersistenceService.js';
import { antiDeleteService } from './AntiDeleteService.js';
import { ensureDatabaseInitialized } from '@/repositories/Database.js';

export class ServiceManager {
  private static instance: ServiceManager;

  /** Storage backend selected by DB_TYPE; see initializeDatabase(). */
  public db!: Database;
  public userService!: UserService;
  public groupService!: GroupService;
  public levelService!: LevelService;
  public moderationService!: ModerationService;
  public reportService!: ReportService;
  public orbitToggleService!: OrbitToggleService;
  public nsfwToggleService!: NsfwToggleService;
  public primeService!: PrimeService;
  public licenseService = licenseService;
  public sessionBackupService = sessionBackupService;
  public databaseBackupService = databaseBackupService;
  public persistenceService = persistenceService;

  /**
   * HealthCheckService imports this module (it reads serviceManager.db), so
   * these are lazy getters instead of field initialisers: an eager
   * initialiser would evaluate AutoRestartService.getInstance() while that
   * module is still mid-import and crash with "Cannot read properties of
   * undefined".
   */
  public get healthCheckService(): typeof healthCheckService {
    return healthCheckService;
  }

  public get autoRestartService(): AutoRestartService {
    return AutoRestartService.getInstance();
  }

  private constructor() {}

  static getInstance(): ServiceManager {
    if (!ServiceManager.instance) {
      ServiceManager.instance = new ServiceManager();
    }
    return ServiceManager.instance;
  }

  /**
   * Boots every service in dependency order, then starts background timers.
   * @throws Propagates database/initialisation failures so startup can abort.
   */
  async initialize(): Promise<void> {
    try {
      logger.debug('🔧 Inicializando servicios...');

      await this.initializeDatabase();

      persistenceService.setDatabase(this.db);
      await persistenceService.initialize();

      this.userService = new UserService(this.db);
      this.groupService = new GroupService(this.db);
      this.levelService = new LevelService(this.db, this.userService);
      this.moderationService = new ModerationService(this.db);
      this.reportService = new ReportService(this.db);
      await this.reportService.initialize();
      this.orbitToggleService = new OrbitToggleService();
      this.orbitToggleService.setDatabase(this.db);
      this.nsfwToggleService = new NsfwToggleService();
      this.nsfwToggleService.setDatabase(this.db);
      this.primeService = PrimeService.getInstance();
      this.primeService.setGroupService(this.groupService);
      licenseService.setGroupService(this.groupService);

      cleanupService.start();

      this.autoRestartService.setOnRestartCallback(() => {
        logger.warn('⚠️ Auto-restart triggered but disabled - bot continues running');
      });
      this.autoRestartService.start();

      await this.sessionBackupService.start();
      await this.databaseBackupService.start();

      logger.debug('Servicios inicializados correctamente');
    } catch (error) {
      logError('ServiceManager.initialize', error);
      throw error;
    }
  }

  /**
   * Instantiates the storage backend selected by DB_TYPE.
   *
   * SQLite is the default and reuses the engine index.ts already opened, rather
   * than bootstrapping a second one. MongoDB is optional. The removed JSON
   * backend is detected only to import its file once before SQLite starts.
   */
  private async initializeDatabase(): Promise<void> {
    if (isLegacyJsonRequested()) {
      logger.warn('El backend JSON está retirado; se importará data/database.json a SQLite');
    }

    if (config.database.type === 'mongodb') {
      if (!config.database.uri) {
        throw new Error('MongoDB URI no configurada');
      }
      logger.debug('Usando base de datos MongoDB');
      this.db = new MongoDatabase(config.database.uri);
    } else {
      await this.initializeSqlite();
    }

    await this.db.connect();
  }

  /** Boots SQLite, imports any requested legacy JSON data, then wires the adapter. */
  private async initializeSqlite(): Promise<void> {
    // index.ts already bootstrapped the engine at startup; reuse it
    // (ensureDatabaseInitialized is a no-op when the engine is live).
    await ensureDatabaseInitialized();
    await this.importLegacyJson();
    this.db = new SQLiteAdapter();
  }

  /** Runs the one-shot JSON→SQLite import when the operator asked for it. */
  private async importLegacyJson(): Promise<void> {
    if (!isLegacyJsonRequested()) return;

    try {
      this.logMigrationReport(await migrateLegacyJsonToSqlite());
    } catch (error) {
      logError('ServiceManager.importLegacyJson', error);
      throw error;
    }
  }

  /** Surfaces the import result without making a no-op case look like a failure. */
  private logMigrationReport(report: LegacyMigrationReport): void {
    switch (report.status) {
      case 'migrated':
        logger.info(
          `Migración JSON→SQLite completada: ${report.records} registros en ${report.collections} colecciones (backup: ${report.backupPath})`,
        );
        if (report.skippedCollections.length > 0) {
          logger.warn(
            `Colecciones sin tabla SQLite, omitidas: ${report.skippedCollections.join(', ')}`,
          );
        }
        break;
      case 'already-applied':
        logger.debug('Migración JSON→SQLite ya aplicada');
        break;
      case 'missing':
        logger.debug('No hay data/database.json para migrar');
        break;
      case 'invalid':
        logger.error(
          `data/database.json no es un objeto JSON válido; copia de seguridad en ${report.backupPath}`,
        );
        break;
    }
  }

  /**
   * Stops background timers and closes the database.
   * Failures are logged rather than thrown so a shutdown problem cannot prevent
   * the remaining cleanup steps from running.
   */
  async shutdown(): Promise<void> {
    try {
      logger.info('Cerrando servicios...');
      cleanupService.stop();
      this.sessionBackupService.stop();
      this.databaseBackupService.stop();
      this.autoRestartService.stop();
      persistenceService.stop();
      antiDeleteService.stop();
      if (this.db) {
        await this.db.disconnect();
      }

      logger.info('Servicios cerrados correctamente');
    } catch (error) {
      logError('ServiceManager.shutdown', error);
    }
  }

  /** True once the database is connected. Used to guard best-effort counter updates. */
  isReady(): boolean {
    return this.db && this.db.isConnected();
  }
}

export const serviceManager = ServiceManager.getInstance();
