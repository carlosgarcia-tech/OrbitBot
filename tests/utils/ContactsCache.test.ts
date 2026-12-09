/**
 * ContactsCache.test.ts
 *
 * The cache feeds `.menu` and `!profile` with the WhatsApp username and the
 * phone behind a LID. Contact sync events are partial, so a field missing from
 * one event must never erase what a previous event already stored.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { contactsCache, normalizeContactKey } from '@/utils/ContactsCache.js';

describe('ContactsCache contact sync', () => {
  it('normalises device suffixes, domains and formatting', () => {
    expect(normalizeContactKey('5215512345678:12@s.whatsapp.net')).toBe('5215512345678');
    expect(normalizeContactKey('+52 155 1234 5678')).toBe('5215512345678');
    expect(normalizeContactKey('123456789@lid')).toBe('123456789');
  });

  it('stores a username and phone from a phone-number contact', () => {
    contactsCache.ingestContact({
      id: '5215500000001@s.whatsapp.net',
      phoneNumber: '5215500000001',
      username: '@ana.orbit',
      notify: 'Ana',
    });

    expect(contactsCache.getUsername('5215500000001@s.whatsapp.net')).toBe('ana.orbit');
    expect(contactsCache.getPhone('5215500000001@s.whatsapp.net')).toBe('5215500000001');
    expect(contactsCache.get('5215500000001@s.whatsapp.net')).toBe('Ana');
  });

  it('maps a LID to its phone so the username resolves from either form', () => {
    contactsCache.ingestContact({
      id: '99887766554433@lid',
      lid: '99887766554433',
      phoneNumber: '5215500000002',
      username: 'bruno',
    });

    expect(contactsCache.getPhone('99887766554433@lid')).toBe('5215500000002');
    expect(contactsCache.getUsername('99887766554433@lid')).toBe('bruno');
    expect(contactsCache.getUsername('5215500000002@s.whatsapp.net')).toBe('bruno');
  });

  it('does not invent a phone for an unmapped LID', () => {
    expect(contactsCache.getPhone('44556677889900@lid')).toBeUndefined();
  });

  it('keeps an earlier name and username when a later event omits them', () => {
    contactsCache.ingestContact({
      id: '5215500000003@s.whatsapp.net',
      notify: 'Carla',
      username: 'carla',
    });
    contactsCache.ingestContact({ id: '5215500000003@s.whatsapp.net' });

    expect(contactsCache.get('5215500000003@s.whatsapp.net')).toBe('Carla');
    expect(contactsCache.getUsername('5215500000003@s.whatsapp.net')).toBe('carla');
  });
});
