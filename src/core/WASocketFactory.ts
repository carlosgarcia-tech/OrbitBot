/**
 * WASocketFactory.ts
 *
 * OrbitBot core module exposing `ErrorWithStatus`, `BuildWASocketOptionsArgs`, `getWAVersion`, `buildWASocketOptions`.
 *
 * @author **Carlos G**
 */

/**
 * WASocketFactory.ts
 *
 * Single source of truth for WhatsApp Web connection options shared by the
 * main bot (AuthManager) and subbots (SubBotInstance): WA version, silent
 * Baileys logger, browser identities and socket options.
 *
 * The version comes from `fetchLatestWaWebVersion()`, but only when it reports
 * `isLatest: true`. Older Baileys helpers queried an endpoint that returned
 * stale versions (issues #2376 and #2485 of WhiskeySockets/Baileys) and
 * WhatsApp rejected them with a 405 "Connection Failure"; if the fetch fails
 * or reports a stale version, the last version that worked is reused.
 *
 * Last fallback when updating by hand: https://wppconnect.io/whatsapp-versions/
 *   (take the first number from the "stable" list)
 *
 * Last updated: November 30, 2026
 */

import makeWASocket, {
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  type SignalKeyStore,
} from 'baileys';
import pino from 'pino';

/** Last verified WhatsApp Web multi-device version, used when the fetch fails. */
export const FORCED_WA_VERSION: [number, number, number] = [2, 3000, 1056554060];

/** A hung version endpoint must not hold the socket creation forever. */
const VERSION_FETCH_TIMEOUT_MS = 10_000;

let _cachedVersion: [number, number, number] | null = null;
let _versionRequest: Promise<[number, number, number]> | null = null;

/** Pino logger that silences Baileys' internal output. */
export const SILENT_WA_LOGGER = pino({ level: 'silent' });

/** Browser identity advertised when pairing via QR code. */
export const WA_BROWSER_QR: [string, string, string] = ['OrbitBot', 'Chrome', '131.0.6778.0'];
/** Browser identity advertised when pairing via pairing code (needs a desktop-ish UA). */
export const WA_BROWSER_PAIRING: [string, string, string] = ['Ubuntu', 'Chrome', '131.0.6778.0'];

export interface ErrorWithStatus {
  output?: {
    statusCode?: number;
  };
  message?: string;
}

/**
 * Resolves the WA version to use, once per process.
 *
 * The fetched version is used only when Baileys reports `isLatest: true`;
 * otherwise (or when the fetch fails) the last version that worked is reused,
 * starting with `FORCED_WA_VERSION`. Concurrent callers share one request.
 *
 * @returns The WhatsApp Web version for the socket.
 */
export async function getWAVersion(): Promise<[number, number, number]> {
  if (_cachedVersion) return _cachedVersion;
  _versionRequest ??= resolveWAVersion();
  return await _versionRequest;
}

async function resolveWAVersion(): Promise<[number, number, number]> {
  try {
    const { version, isLatest } = await fetchLatestWaWebVersion({
      signal: AbortSignal.timeout(VERSION_FETCH_TIMEOUT_MS),
    });
    if (isLatest) {
      _cachedVersion = version;
      return version;
    }
  } catch {
    // Offline or slow endpoint: keep the version that already worked.
  }
  _cachedVersion = FORCED_WA_VERSION;
  return _cachedVersion;
}

type WASocketConfig = Parameters<typeof makeWASocket>[0];
type WASocketAuth = NonNullable<WASocketConfig['auth']>;

export interface BuildWASocketOptionsArgs {
  /** Authentication state (creds + keys) from the auth-state provider in use. */
  auth: WASocketAuth;
  /** Per-caller socket options; they win over the shared defaults. */
  overrides?: Partial<WASocketConfig>;
}

/**
 * Builds the Baileys socket options shared by main bot and subbots.
 * Per-caller differences (browser identity, keep-alive, retry delay, ...)
 * are passed via `overrides` so each site keeps its exact behavior.
 */
export async function buildWASocketOptions(
  args: BuildWASocketOptionsArgs,
): Promise<WASocketConfig> {
  return {
    version: await getWAVersion(),
    auth: args.auth,
    logger: SILENT_WA_LOGGER,
    printQRInTerminal: false,
    browser: WA_BROWSER_QR,
    defaultQueryTimeoutMs: 60_000,
    connectTimeoutMs: 120_000,
    keepAliveIntervalMs: 20_000,
    getMessage: async () => undefined,
    syncFullHistory: false,
    markOnlineOnConnect: true,
    generateHighQualityLinkPreview: false,
    retryRequestDelayMs: 250,
    shouldIgnoreJid: (jid: string) => jid?.endsWith('@broadcast'),
    emitOwnEvents: false,
    ...args.overrides,
  };
}

/** Creates a cacheable signal key store using the shared silent logger. */
export function createCacheableKeyStore(keys: SignalKeyStore): SignalKeyStore {
  return makeCacheableSignalKeyStore(keys, SILENT_WA_LOGGER);
}

/** Thin wrapper so callers get the socket from the shared factory. */
export function createWASocket(options: WASocketConfig): ReturnType<typeof makeWASocket> {
  return makeWASocket(options);
}
