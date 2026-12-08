/**
 * generate-command-manifest.ts
 *
 * Build-time generator for `src/commands/commandManifest.generated.ts`.
 *
 * Discovering commands by importing every module at startup costs 284 dynamic
 * imports and their side effects. This script imports them once during the
 * build, records name/aliases/file/category, and lets the runtime loader defer
 * only the imports it actually needs.
 *
 * Usage:
 *   npm run commands:manifest          # rewrite the manifest
 *   npm run commands:manifest:check    # fail when the manifest is stale
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { readdir, readFile, writeFile } from 'fs/promises';
import { join, relative } from 'path';
import { pathToFileURL } from 'url';
import { extractCommandsFromModule } from '../src/core/commandModule.js';

const COMMANDS_DIR = join(process.cwd(), 'src/commands');
const OUTPUT_FILE = join(COMMANDS_DIR, 'commandManifest.generated.ts');
const CHECK_ONLY = process.argv.includes('--check');

interface ManifestEntry {
  name: string;
  aliases: string[];
  file: string;
  category: string;
}

/** Recursively lists every command module, skipping build artefacts. */
async function listCommandFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listCommandFiles(fullPath)));
    } else if (entry.name.endsWith('Command.ts')) {
      files.push(fullPath);
    }
  }

  return files;
}

/** Extracts one manifest entry per command exported by the file. */
async function readFileEntries(filePath: string): Promise<ManifestEntry[]> {
  const module = (await import(pathToFileURL(filePath).href)) as Record<string, unknown>;
  const commands = extractCommandsFromModule(module, filePath);
  const file = relative(COMMANDS_DIR, filePath).split('\\').join('/');
  const category = file.split('/')[0] ?? 'unknown';

  return commands.map(command => ({
    name: command.name,
    aliases: [...(command.aliases ?? [])],
    file,
    category,
  }));
}

/** Serializes entries deterministically so `--check` is stable. */
function renderManifest(entries: ManifestEntry[]): string {
  const sorted = [...entries].sort(
    (a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name),
  );
  const quote = (value: string): string =>
    `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const aliasList = (aliases: string[]): string => {
    const inline = `[${aliases.map(alias => quote(alias)).join(', ')}]`;
    if ('    aliases: '.length + inline.length + 1 <= 100) return inline;
    return `[\n${aliases.map(alias => `      ${quote(alias)},`).join('\n')}\n    ]`;
  };
  const lines = sorted.map(
    entry =>
      `  {\n` +
      `    name: ${quote(entry.name)},\n` +
      `    aliases: ${aliasList(entry.aliases)},\n` +
      `    file: ${quote(entry.file)},\n` +
      `    category: ${quote(entry.category)},\n` +
      `  },`,
  );

  return `/**
 * commandManifest.generated.ts
 *
 * AUTO-GENERATED. Do not edit by hand; run \`npm run commands:manifest\`.
 * It lists every command module so the loader can defer imports without
 * importing all 284 files at startup.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

/** One command exported by a module under \`src/commands\`. */
export interface CommandManifestEntry {
  /** Canonical command name used by the registry. */
  readonly name: string;
  /** Extra names that resolve to this command. */
  readonly aliases: readonly string[];
  /** Path relative to \`src/commands\`, using forward slashes. */
  readonly file: string;
  /** First path segment, matching the loader's preload categories. */
  readonly category: string;
}

/** Every command discovered at build time. */
export const COMMAND_MANIFEST: readonly CommandManifestEntry[] = [
${lines.join('\n')}
];
`;
}

async function main(): Promise<void> {
  const files = await listCommandFiles(COMMANDS_DIR);
  const entries = (await Promise.all(files.map(readFileEntries))).flat();

  if (entries.length === 0) {
    throw new Error('No commands found; refusing to write an empty manifest.');
  }

  const duplicates = entries.filter(
    (entry, index) => entries.findIndex(other => other.name === entry.name) !== index,
  );
  if (duplicates.length > 0) {
    console.warn(
      `[manifest] nombres duplicados (el registro resolverá el último): ${[
        ...new Set(duplicates.map(entry => entry.name)),
      ].join(', ')}`,
    );
  }

  const output = renderManifest(entries);

  if (CHECK_ONLY) {
    const current = await readFile(OUTPUT_FILE, 'utf8').catch(() => '');
    if (current !== output) {
      console.error(
        '[manifest] commandManifest.generated.ts está desactualizado. Ejecuta `npm run commands:manifest`.',
      );
      process.exit(1);
    }
    console.log(`[manifest] ${entries.length} comandos, sin cambios.`);
    process.exit(0);
  }

  await writeFile(OUTPUT_FILE, output, 'utf8');
  console.log(
    `[manifest] ${entries.length} comandos escritos en ${relative(process.cwd(), OUTPUT_FILE)}`,
  );
  process.exit(0);
}

main().catch(error => {
  console.error('[manifest] failed:', error);
  process.exit(1);
});
