/**
 * trustProxy.ts
 *
 * Parses `PANEL_TRUST_PROXY` into the value Express expects for
 * `app.set('trust proxy', ...)`.
 *
 * The panel rate limit keys on `req.ip`. Behind a reverse proxy every request
 * arrives from the proxy address, so without this setting one noisy client
 * would exhaust the shared bucket (or, with `true`, any client could spoof
 * `X-Forwarded-For` and dodge the limit). The default is therefore `false`.
 *
 * @author **Carlos G**
 */

/** Value accepted by Express for the `trust proxy` setting. */
export type TrustProxySetting = false | number | string;

/** Express presets accepted verbatim. */
const PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * Parses `PANEL_TRUST_PROXY`.
 *
 * - unset, `false` or `0` → `false` (direct connections, the safe default).
 * - `true` → `1`, never Express's "trust everything" mode: trusting every hop
 *   lets a client forge `X-Forwarded-For`.
 * - a number → that many proxy hops.
 * - a preset or comma-separated subnet list → passed through to Express.
 *
 * @param raw Raw environment value.
 * @returns Express-compatible setting.
 */
export function parseTrustProxy(raw: string | undefined): TrustProxySetting {
  const value = raw?.trim().toLowerCase();
  if (!value || value === 'false' || value === '0') return false;
  if (value === 'true') return 1;
  if (/^\d+$/.test(value)) return Number.parseInt(value, 10);
  if (PROXY_PRESETS.has(value)) return value;

  const list = value
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0);
  return list.length > 0 ? list.join(',') : false;
}
