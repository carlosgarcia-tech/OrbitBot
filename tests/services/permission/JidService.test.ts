/**
 * JidService.test.ts
 *
 * Phone matching is what lets an `OWNERS` entry written the way a person
 * writes their number (`52…`) match the JID WhatsApp actually sends
 * (`521…@s.whatsapp.net`). These tests pin that normalisation so a country
 * prefix change cannot silently lock the owner out again.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import {
  isSamePhone,
  normalizePhone,
  phoneVariants,
} from '../../../src/services/permission/JidService.js';

describe('JidService phone helpers', () => {
  it('strips domain, device suffix and punctuation', () => {
    expect(normalizePhone('5215512345678:12@s.whatsapp.net')).toBe('5215512345678');
    expect(normalizePhone('+52 155 1234 5678')).toBe('5215512345678');
  });

  it('treats a Mexican number with and without the mobile prefix as equal', () => {
    expect(isSamePhone('529516526675', '5219516526675')).toBe(true);
    expect(isSamePhone('+52 951 652 6675', '5219516526675')).toBe(true);
  });

  it('returns both forms of a Mexican number', () => {
    expect(phoneVariants('529516526675').sort()).toEqual(['5219516526675', '529516526675']);
    expect(phoneVariants('5219516526675').sort()).toEqual(['5219516526675', '529516526675']);
  });

  it('does not merge different numbers', () => {
    expect(isSamePhone('529516526675', '5219514639799')).toBe(false);
  });

  it('ignores numbers too short to be a phone', () => {
    expect(isSamePhone('123', '123')).toBe(false);
  });
});
