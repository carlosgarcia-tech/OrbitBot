/**
 * PluginLoader.ts
 *
 * Dynamically loads command plugins from the commands directory.
 * Supports both instantiated command objects and command classes.
 * Implements lazy loading for improved performance.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { existsSync } from 'fs';
import { readdir, stat } from 'fs/promises';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import type { ICommand } from '@/types/index.js';
import { logger, logError } from '@/utils/logger.js';
import { PluginLoadError } from '@/utils/errors.js';
import { createCache, type LruMemoryCache } from '@/services/system/MemoryCacheService.js';
import {
  COMMAND_MANIFEST,
  type CommandManifestEntry,
} from '../commands/commandManifest.generated.js';
import { extractCommandsFromModule } from './commandModule.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

export class PluginLoader {
  private static instance: PluginLoader;
  /** Commands whose module has already been imported and instantiated. */
  private loadedCommands: Map<string, ICommand> = new Map();
  /** Deferred commands: command name -> file that would provide it. */
  private commandFiles: Map<string, string> = new Map();
  /** Alias -> canonical command name, from the build-time manifest. */
  private aliasToName: Map<string, string> = new Map();
  private lazyCache: LruMemoryCache<ICommand>;
  /** Imports in progress, so concurrent lookups share one module load. */
  private inflightLoads: Map<string, Promise<ICommand[]>> = new Map();
  /** Categories imported eagerly at startup; everything else loads on demand. */
  private preloadCategories: Set<string> = new Set();

  private constructor() {
    this.lazyCache = createCache<ICommand>({
      maxSize: 100,
      ttl: 3600,
      cleanupInterval: 300000,
    });
  }

  static getInstance(): PluginLoader {
    if (!PluginLoader.instance) {
      PluginLoader.instance = new PluginLoader();
    }
    return PluginLoader.instance;
  }

  /**
   * Reads the build-time manifest, eagerly imports the requested categories
   * and defers the rest as name -> file entries.
   *
   * @param preload Categories to import now; defaults to admin/owner/utility/creative.
   */
  async loadCommands(preload: string[] = []): Promise<ICommand[]> {
    const commands: ICommand[] = [];
    const commandsPath = join(__dirname, '../commands');

    logger.debug(`Buscando comandos en: ${commandsPath}`);

    for (const category of preload) {
      this.preloadCategories.add(category);
    }

    if (preload.length === 0) {
      this.preloadCategories.add('admin');
      this.preloadCategories.add('owner');
      this.preloadCategories.add('utility');
      this.preloadCategories.add('creative');
    }

    try {
      if (COMMAND_MANIFEST.length === 0) {
        // A checkout without the generated file still boots, at the old cost.
        logger.warn('[loader] manifest vacío; descubriendo comandos por importación');
        await this.loadFromDirectory(commandsPath, commands);
        for (const cmd of commands) {
          this.loadedCommands.set(cmd.name, cmd);
        }
      } else {
        await this.loadFromManifest(commandsPath, commands);
      }

      if (commands.length > 0) {
        logger.info(` Comandos cargados: ${commands.length} (${this.commandFiles.size} diferidos)`);
        logger.debug(`Categorías pre-cargadas: ${[...this.preloadCategories].join(', ')}`);
      }
    } catch (error) {
      logError('PluginLoader.loadCommands', error);
    }

    return commands;
  }

  /**
   * Populates the deferred index from the manifest and imports only the
   * categories requested for eager loading.
   *
   * @param commandsPath Absolute path to the commands directory.
   * @param commands Output array receiving the eagerly loaded commands.
   */
  private async loadFromManifest(commandsPath: string, commands: ICommand[]): Promise<void> {
    const filesToPreload = new Map<string, string>();

    for (const entry of COMMAND_MANIFEST) {
      const filePath = this.resolveManifestFile(commandsPath, entry);

      for (const alias of entry.aliases) {
        this.aliasToName.set(alias, entry.name);
      }

      if (this.preloadCategories.has(entry.category)) {
        filesToPreload.set(entry.file, filePath);
      } else {
        this.commandFiles.set(entry.name, filePath);
      }
    }

    const batches = await Promise.all(
      [...filesToPreload.values()].map(filePath => this.loadCommandFile(filePath)),
    );
    for (const batch of batches) {
      commands.push(...batch);
    }
    for (const command of commands) {
      this.loadedCommands.set(command.name, command);
    }
  }

  /**
   * Resolves a manifest entry to the file that exists in this runtime. The
   * manifest records source `.ts` paths; the compiled image ships `.js`.
   *
   * @param commandsPath Absolute path to the commands directory.
   * @param entry Manifest entry to resolve.
   * @returns Absolute path to the importable module.
   */
  private resolveManifestFile(commandsPath: string, entry: CommandManifestEntry): string {
    const sourcePath = join(commandsPath, entry.file);
    return existsSync(sourcePath) ? sourcePath : sourcePath.replace(/\.ts$/, '.js');
  }

  private async loadFromDirectory(
    dir: string,
    commands: ICommand[],
    parentCategory?: string,
  ): Promise<void> {
    const files = await readdir(dir);

    await Promise.all(
      files.map(async file => {
        const filePath = join(dir, file);
        const fileStat = await stat(filePath);

        if (fileStat.isDirectory()) {
          const currentCategory = parentCategory || file;
          await this.loadFromDirectory(filePath, commands, currentCategory);
        } else if (file.endsWith('Command.ts') || file.endsWith('Command.js')) {
          const relativePath = filePath.replace(join(__dirname, '../commands') + '/', '');
          const category = relativePath.split('/')[0];

          if (
            this.preloadCategories.has(category) ||
            this.preloadCategories.has(parentCategory || category)
          ) {
            try {
              const loaded = await this.loadCommandFile(filePath);
              commands.push(...loaded);
            } catch (error) {
              logError('PluginLoader.loadFromDirectory', error);
            }
          } else {
            try {
              const loaded = await this.loadCommandFile(filePath);
              for (const cmd of loaded) {
                this.commandFiles.set(cmd.name, filePath);
                cmd.aliases?.forEach(alias => {
                  this.commandFiles.set(alias, filePath);
                });
              }
            } catch {
              const fileName = file.replace(/\.(ts|js)$/, '');
              this.commandFiles.set(fileName, filePath);
            }
          }
        }
      }),
    );
  }

  /**
   * Resolves a command by name or alias, importing its module on first use.
   *
   * Lookup order: already-loaded canonical name, LRU lazy cache, deferred file
   * entry, then a linear alias scan for modules loaded before the manifest.
   * Once a deferred file is imported its entries are dropped, so a name never
   * triggers a second import.
   */
  async getCommand(name: string): Promise<ICommand | null> {
    const canonical = this.aliasToName.get(name) ?? name;

    if (this.loadedCommands.has(canonical)) {
      return this.loadedCommands.get(canonical) ?? null;
    }

    const cached = this.lazyCache.get(canonical) ?? this.lazyCache.get(name);
    if (cached) {
      return cached;
    }

    const filePath = this.commandFiles.get(canonical);
    if (filePath) {
      try {
        const loaded = await this.loadCommandFile(filePath);

        for (const cmd of loaded) {
          this.loadedCommands.set(cmd.name, cmd);
          this.lazyCache.set(cmd.name, cmd);
          cmd.aliases?.forEach(alias => {
            this.lazyCache.set(alias, cmd);
            this.aliasToName.set(alias, cmd.name);
          });
        }

        for (const [key, path] of this.commandFiles) {
          if (path === filePath) {
            this.commandFiles.delete(key);
          }
        }

        return (
          this.loadedCommands.get(canonical) ??
          this.lazyCache.get(canonical) ??
          this.lazyCache.get(name) ??
          null
        );
      } catch (error) {
        logError(`PluginLoader.getCommand(${name})`, error);
      }
    }

    for (const cmd of this.loadedCommands.values()) {
      if (cmd.aliases?.includes(name)) {
        return cmd;
      }
    }

    return null;
  }

  private async loadCommandFile(filePath: string): Promise<ICommand[]> {
    // Two messages for the same lazy command arriving together would import
    // and instantiate it twice; the second instance overwrites the first in
    // the registry, so a constructor with side effects runs twice.
    const inFlight = this.inflightLoads.get(filePath);
    if (inFlight) return inFlight;

    const load = this.importCommandFile(filePath).finally(() => {
      this.inflightLoads.delete(filePath);
    });
    this.inflightLoads.set(filePath, load);
    return load;
  }

  private async importCommandFile(filePath: string): Promise<ICommand[]> {
    const results: ICommand[] = [];

    try {
      const fileUrl = `file://${filePath.replace(/\\/g, '/')}`;
      const module: Record<string, unknown> = await import(fileUrl);
      const extracted = extractCommandsFromModule(module, filePath);
      if (extracted.length === 0) {
        // A new command with a missing `name`/`execute` would otherwise be
        // indexed nowhere and only surface as "command not found" at runtime.
        logger.warn(`[loader] ${filePath} no exporta un comando válido (name + execute)`);
      }

      results.push(...extracted);
    } catch (error) {
      const pluginError = new PluginLoadError(filePath, error);
      logError('PluginLoader.loadCommandFile', pluginError);
    }

    return results;
  }

  hasCommand(name: string): boolean {
    const canonical = this.aliasToName.get(name) ?? name;
    return (
      this.loadedCommands.has(canonical) ||
      this.commandFiles.has(canonical) ||
      this.lazyCache.has(name) ||
      this.lazyCache.has(canonical)
    );
  }

  getLoadedCommands(): ICommand[] {
    return Array.from(this.loadedCommands.values());
  }

  /** Forces every deferred command to load, defeating lazy loading. */
  async getAllCommands(): Promise<ICommand[]> {
    if (this.commandFiles.size > 0) {
      const filePaths = [...new Set(this.commandFiles.values())];
      await Promise.all(
        filePaths.map(async filePath => {
          try {
            const loaded = await this.loadCommandFile(filePath);
            for (const cmd of loaded) {
              if (!this.loadedCommands.has(cmd.name)) {
                this.loadedCommands.set(cmd.name, cmd);
              }
            }
          } catch (error) {
            logError('[PluginLoader] getAllCommands', error);
          }
        }),
      );
      this.commandFiles.clear();
    }
    return Array.from(this.loadedCommands.values());
  }

  getCommandCount(): { loaded: number; lazy: number; total: number } {
    const totalNames = new Set(COMMAND_MANIFEST.map(entry => entry.name));

    if (totalNames.size === 0) {
      return {
        loaded: this.loadedCommands.size,
        lazy: this.commandFiles.size,
        total: this.loadedCommands.size + this.commandFiles.size,
      };
    }

    const loaded = [...totalNames].filter(name => this.loadedCommands.has(name)).length;
    return { loaded, lazy: totalNames.size - loaded, total: totalNames.size };
  }
}

export const pluginLoader = PluginLoader.getInstance();
