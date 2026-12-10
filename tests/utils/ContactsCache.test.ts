/**
 * ContactsCache.test.ts
 *
 * The cache feeds `.menu` and `!profile` with the WhatsApp username and the
 * phone behind a LID. Contact sync events are partial, so a field missing from
 * one event must never erase what a previous event already stored.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import type { WASocket } from 'baileys';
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

  it('treats a LID `id` as the LID when no explicit lid field is present', () => {
    contactsCache.ingestContact({
      id: '88776655443322@lid',
      phoneNumber: '5215500000020@s.whatsapp.net',
      notify: 'Gaby',
      username: 'gaby',
    });

    expect(contactsCache.getPhone('88776655443322@lid')).toBe('5215500000020');
    expect(contactsCache.getUsername('88776655443322@lid')).toBe('gaby');
    expect(contactsCache.resolveUserJid('88776655443322@lid')).toBe('5215500000020@s.whatsapp.net');
  });

  it('never exposes a group or channel JID as a phone number', () => {
    expect(contactsCache.getPhone('120363000000000000@g.us')).toBeUndefined();
    expect(contactsCache.getPhone('120363000000000000@newsletter')).toBeUndefined();
  });
});

describe('ContactsCache message identity', () => {
  it('learns the username and phone from a LID participant key', () => {
    contactsCache.ingestMessageIdentity(
      {
        participant: '11223344556677@lid',
        participantAlt: '5215500000010@s.whatsapp.net',
        participantUsername: '@diana',
      },
      'Diana',
    );

    expect(contactsCache.get('11223344556677@lid')).toBe('Diana');
    expect(contactsCache.getPhone('11223344556677@lid')).toBe('5215500000010');
    expect(contactsCache.getUsername('11223344556677@lid')).toBe('diana');
    expect(contactsCache.getUsername('5215500000010@s.whatsapp.net')).toBe('diana');
    expect(contactsCache.resolveUserJid('11223344556677@lid')).toBe('5215500000010@s.whatsapp.net');
  });

  it('links a phone-number participant to its LID alternate form', () => {
    contactsCache.ingestMessageIdentity(
      {
        participant: '5215500000011@s.whatsapp.net',
        participantAlt: '22334455667788@lid',
        participantUsername: 'eduardo',
      },
      'Eduardo',
    );

    expect(contactsCache.getPhone('22334455667788@lid')).toBe('5215500000011');
    expect(contactsCache.getUsername('22334455667788@lid')).toBe('eduardo');
    expect(contactsCache.resolveUserJid('5215500000011@s.whatsapp.net')).toBe(
      '5215500000011@s.whatsapp.net',
    );
  });

  it('learns identity from a direct-message key without a participant', () => {
    contactsCache.ingestMessageIdentity(
      {
        remoteJid: '33445566778899@lid',
        remoteJidAlt: '5215500000012@s.whatsapp.net',
        remoteJidUsername: 'fran',
      },
      'Fran',
    );

    expect(contactsCache.getPhone('33445566778899@lid')).toBe('5215500000012');
    expect(contactsCache.getUsername('33445566778899@lid')).toBe('fran');
    expect(contactsCache.resolveUserJid('33445566778899@lid')).toBe('5215500000012@s.whatsapp.net');
  });

  it('keeps an unmapped LID as the user JID', () => {
    expect(contactsCache.resolveUserJid('55667788990011@lid')).toBe('55667788990011@lid');
  });
});

describe('ContactsCache LID hydration', () => {
  const makeSocket = (getPNForLID: (lid: string) => Promise<string | null>) =>
    ({ signalRepository: { lidMapping: { getPNForLID } } }) as unknown as WASocket;

  it('linkPhone maps a LID discovered outside contact sync', () => {
    contactsCache.linkPhone('44556677889901@lid', '5215500000030@s.whatsapp.net');

    expect(contactsCache.getPhone('44556677889901@lid')).toBe('5215500000030');
    expect(contactsCache.resolveUserJid('44556677889901@lid')).toBe('5215500000030@s.whatsapp.net');
  });

  it('fills a missing mapping from the Baileys LID store', async () => {
    const getPNForLID = vi.fn().mockResolvedValue('5215500000031@s.whatsapp.net');

    await contactsCache.hydrateLid(makeSocket(getPNForLID), '44556677889902@lid');

    expect(getPNForLID).toHaveBeenCalledWith('44556677889902@lid');
    expect(contactsCache.getPhone('44556677889902@lid')).toBe('5215500000031');
  });

  it('leaves the LID unmapped when the store has nothing', async () => {
    const getPNForLID = vi.fn().mockResolvedValue(null);

    await contactsCache.hydrateLid(makeSocket(getPNForLID), '44556677889903@lid');

    expect(contactsCache.getPhone('44556677889903@lid')).toBeUndefined();
  });

  it('does not hammer the store for a LID that keeps failing', async () => {
    const getPNForLID = vi.fn().mockResolvedValue(null);
    const sock = makeSocket(getPNForLID);

    await contactsCache.hydrateLid(sock, '44556677889904@lid');
    await contactsCache.hydrateLid(sock, '44556677889904@lid');

    expect(getPNForLID).toHaveBeenCalledTimes(1);
  });

  it('skips the store when the LID is not a LID or is already mapped', async () => {
    const getPNForLID = vi.fn();

    await contactsCache.hydrateLid(makeSocket(getPNForLID), '5215500000032@s.whatsapp.net');
    expect(getPNForLID).not.toHaveBeenCalled();
  });
});
