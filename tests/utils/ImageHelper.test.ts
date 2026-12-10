/**
 * ImageHelper.test.ts
 *
 * safeProfilePicUrl must NEVER hang: WhatsApp's server sometimes never answers
 * a picture query (no privacy token for that user), and Baileys'
 * profilePictureUrl has no default timeout — callers died waiting forever.
 *
 * It also has to cope with users addressed by LID: the picture query can fail
 * for the LID while succeeding for the paired phone number, so the helper tries
 * both forms within one bounded budget and caches the outcome.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, it, expect, vi, afterEach } from 'vitest';
import type { MessageContext } from '@/types/index.js';

const { getPhone, resolveLid } = vi.hoisted(() => ({
  getPhone: vi.fn(),
  resolveLid: vi.fn(),
}));

vi.mock('@/utils/ContactsCache.js', () => ({ contactsCache: { getPhone } }));
vi.mock('@/services/permission/LidResolver.js', () => ({
  LidResolver: { resolve: resolveLid },
}));

import { ImageHelper } from '@/utils/ImageHelper.js';

beforeEach(() => {
  vi.clearAllMocks();
  getPhone.mockReturnValue(undefined);
  resolveLid.mockResolvedValue(null);
  ImageHelper.clearPictureCache();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ImageHelper.safeProfilePicUrl', () => {
  it('returns the url when WhatsApp answers', async () => {
    const sock = { profilePictureUrl: vi.fn().mockResolvedValue('http://pic/1') };

    await expect(ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net')).resolves.toBe(
      'http://pic/1',
    );
    expect(sock.profilePictureUrl).toHaveBeenCalledWith('user@s.whatsapp.net', 'image', 4000);
  });

  it('queries the LID and its phone form, keeping whichever answers', async () => {
    const lid = '81355488682088@lid';
    getPhone.mockReturnValue('5219516526675');
    const sock = {
      profilePictureUrl: vi.fn().mockImplementation((jid: string) =>
        jid === '5219516526675@s.whatsapp.net'
          ? Promise.resolve('http://pic/phone')
          : Promise.reject(new Error('not-authorized')),
      ),
    };

    await expect(ImageHelper.safeProfilePicUrl(sock as never, lid)).resolves.toBe(
      'http://pic/phone',
    );

    expect(sock.profilePictureUrl).toHaveBeenCalledWith(
      '5219516526675@s.whatsapp.net',
      'image',
      4000,
    );
    expect(sock.profilePictureUrl).toHaveBeenCalledWith(lid, 'image', 4000);
  });

  it('caches the phone form too, so a retry by phone hits the cache', async () => {
    const lid = '81355488682088@lid';
    getPhone.mockReturnValue('5219516526675');
    const sock = { profilePictureUrl: vi.fn().mockResolvedValue('http://pic/both') };

    await ImageHelper.safeProfilePicUrl(sock as never, lid);
    await ImageHelper.safeProfilePicUrl(sock as never, '5219516526675@s.whatsapp.net');

    // One query per candidate on the first lookup; the phone retry is cached.
    expect(sock.profilePictureUrl).toHaveBeenCalledTimes(2);
  });

  it('resolves the LID through Baileys when the contact cache has no phone', async () => {
    const lid = '99887766554433@lid';
    resolveLid.mockResolvedValue('5215512345678');
    const sock = { profilePictureUrl: vi.fn().mockResolvedValue('http://pic/lid') };

    await expect(ImageHelper.safeProfilePicUrl(sock as never, lid)).resolves.toBe('http://pic/lid');

    expect(resolveLid).toHaveBeenCalledWith(sock, lid);
    expect(sock.profilePictureUrl).toHaveBeenCalledWith(
      '5215512345678@s.whatsapp.net',
      'image',
      4000,
    );
  });

  it('returns null when WhatsApp throws (no picture / privacy)', async () => {
    const sock = { profilePictureUrl: vi.fn().mockRejectedValue(new Error('item-not-found')) };

    await expect(
      ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net'),
    ).resolves.toBeNull();
  });

  it('gives up after the attempt timeout instead of hanging forever', async () => {
    vi.useFakeTimers();
    const sock = {
      // Server never answers — exactly what happens without a privacy token.
      profilePictureUrl: vi.fn().mockImplementation(() => new Promise<string>(() => {})),
    };

    const pending = ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net');
    await vi.advanceTimersByTimeAsync(4000);

    await expect(pending).resolves.toBeNull();
  });

  it('caches a hit so the next render does not query again', async () => {
    const sock = { profilePictureUrl: vi.fn().mockResolvedValue('http://pic/cached') };

    await ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net');
    await ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net');

    expect(sock.profilePictureUrl).toHaveBeenCalledTimes(1);
  });

  it('remembers a miss briefly instead of retrying on every command', async () => {
    const sock = { profilePictureUrl: vi.fn().mockRejectedValue(new Error('not-authorized')) };

    await ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net');
    await ImageHelper.safeProfilePicUrl(sock as never, 'user@s.whatsapp.net');

    expect(sock.profilePictureUrl).toHaveBeenCalledTimes(1);
  });
});

describe('ImageHelper.getProfileImage', () => {
  it('returns the real picture URL when one exists', async () => {
    const ctx = {
      sock: { profilePictureUrl: vi.fn().mockResolvedValue('http://pic/real') },
      mentionedJid: undefined,
      sender: { jid: 'user@s.whatsapp.net' },
    } as unknown as MessageContext;

    await expect(ImageHelper.getProfileImage(ctx)).resolves.toBe('http://pic/real');
  });

  it('falls back to the packaged default avatar when the user has none', async () => {
    const ctx = {
      sock: { profilePictureUrl: vi.fn().mockRejectedValue(new Error('item-not-found')) },
      mentionedJid: undefined,
      sender: { jid: 'user@s.whatsapp.net' },
    } as unknown as MessageContext;

    const url = await ImageHelper.getProfileImage(ctx);
    expect(url).toMatch(/^data:image\/jpeg;base64,/);
  });
});
