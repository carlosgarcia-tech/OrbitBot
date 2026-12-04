/**
 * corsPolicy.ts
 *
 * Pure CORS allow-list helpers for the web panel. Keeping the decision logic
 * out of Express lets the policy be unit-tested without booting a server.
 *
 * @author **Carlos G**
 */

/**
 * Parses a comma-separated `PANEL_ALLOWED_ORIGINS` value.
 *
 * An empty result means "same-origin only": the panel still works on its own
 * host, but cross-origin pages receive no CORS grant. The `*` entry is kept so
 * operators can opt into any-origin access explicitly.
 *
 * @param raw - Raw environment value, e.g. `"https://a.example, https://b.example"`.
 * @returns Trimmed, de-duplicated origins; empty when nothing is configured.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  const origins = raw
    .split(',')
    .map(origin => origin.trim())
    .filter(origin => origin.length > 0);
  return [...new Set(origins)];
}

/**
 * Decides whether a request origin may receive CORS headers.
 *
 * Requests without an `Origin` header (curl, server-to-server calls, plain
 * navigations) are allowed: CORS only constrains browser cross-origin reads.
 *
 * @param origin - Value of the request's `Origin` header, if any.
 * @param allowedOrigins - Result of {@link parseAllowedOrigins}.
 * @returns `true` when the request may proceed with CORS headers.
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (!origin) return true;
  return allowedOrigins.includes('*') || allowedOrigins.includes(origin);
}
