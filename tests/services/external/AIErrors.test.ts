import { describe, expect, it } from 'vitest';
import { friendlyGroqError } from '@/services/external/AIErrors.js';

describe('friendlyGroqError', () => {
  it.each([
    [{ status: 401 }, 'API key inválida. Revisa GROQ_API_KEY en .env'],
    [{ message: 'rate_limit_exceeded' }, 'Límite de uso alcanzado. Intenta en unos segundos.'],
    [{ status: 503 }, 'Groq no disponible temporalmente. Intenta de nuevo.'],
    [{ status: 404, message: '404 model_not_found' }, 'Modelo no disponible.'],
    [{ status: 400, message: '400 model_decommissioned' }, 'Modelo no disponible.'],
    [{}, 'Error desconocido'],
  ])('translates %o', (error, expected) => {
    expect(friendlyGroqError(error)).toBe(expected);
  });

  it('keeps unrelated errors that merely mention a model', () => {
    const message = '400 property reasoning_effort is not supported by this model';
    expect(friendlyGroqError({ status: 400, message })).toBe(message);
  });
});
