/**
 * AIErrors.ts
 *
 * Translates Groq API failures into user-facing messages.
 *
 * @author **Carlos G**
 */

import type { GroqError } from './AITypes.js';

const UNAVAILABLE_MODEL_CODES = ['model_not_found', 'model_decommissioned'];

const ERROR_RULES = [
  { status: 401, marker: '401', text: 'API key inválida. Revisa GROQ_API_KEY en .env' },
  { status: 429, marker: 'rate_limit', text: 'Límite de uso alcanzado. Intenta en unos segundos.' },
  { status: 503, marker: '503', text: 'Groq no disponible temporalmente. Intenta de nuevo.' },
] as const;

/**
 * Builds the message shown to the user for a failed Groq request.
 *
 * @param error - Error thrown by the Groq SDK.
 * @returns A friendly message, or the original one when the failure is unknown.
 */
export function friendlyGroqError(error: GroqError): string {
  const message = error?.message ?? '';
  const rule = ERROR_RULES.find(r => error?.status === r.status || message.includes(r.marker));
  if (rule) return rule.text;
  if (UNAVAILABLE_MODEL_CODES.some(code => message.includes(code))) {
    return 'Modelo no disponible.';
  }
  return message || 'Error desconocido';
}
