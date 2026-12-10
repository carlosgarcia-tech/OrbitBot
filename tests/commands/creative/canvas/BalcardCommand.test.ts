/**
 * BalcardCommand.test.ts
 *
 * `!balcard` reads the user through the canonical phone JID and uses the live
 * WhatsApp push name when the stored row is still the `User` placeholder.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';
import type { User } from '@/services/database/UserService.js';

const { generate, userService, levelService, imageHelper, contactCache } = vi.hoisted(() => ({
  generate: vi.fn(),
  userService: { getUser: vi.fn() },
  levelService: { getLevelProgress: vi.fn() },
  imageHelper: { getProfileImage: vi.fn() },
  contactCache: {
    getUsername: vi.fn(),
    getPhone: vi.fn(),
    resolveUserJid: vi.fn(),
  },
}));

vi.mock('@services/canvas/BalanceCardService.js', () => ({
  BalanceCardService: { generate },
}));

vi.mock('@/services/system/Servicemanager.js', () => ({
  serviceManager: { userService, levelService },
}));

vi.mock('@/utils/ImageHelper.js', () => ({ ImageHelper: imageHelper }));

vi.mock('@/utils/ContactsCache.js', () => ({ contactsCache: contactCache }));

import { BalcardCommand } from '@/commands/creative/canvas/BalcardCommand.js';

const PHONE_JID = '5215512345678@s.whatsapp.net';
const LID = '99887766554433@lid';

const createUser = (overrides: Partial<User> = {}): User =>
  ({
    jid: PHONE_JID,
    name: 'User',
    isOwner: false,
    isBanned: false,
    level: 7,
    xp: 500,
    money: 4_500,
    ...overrides,
  }) as User;

const createContext = (senderJid = LID): MessageContext =>
  ({
    command: 'balcard',
    args: [],
    text: '',
    message: {
      key: { id: 'msg-1', remoteJid: 'group@g.us', fromMe: false, participant: senderJid },
      message: {},
    },
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    chat: { jid: 'group@g.us', isGroup: true, isBotAdmin: false },
    sender: { jid: senderJid, pushName: 'Ana', isOwner: false, isAdmin: false },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(undefined),
  }) as unknown as MessageContext;

describe('BalcardCommand identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generate.mockResolvedValue(Buffer.from('png'));
    userService.getUser.mockResolvedValue(createUser());
    levelService.getLevelProgress.mockResolvedValue({
      currentXP: 50,
      requiredXP: 1_000,
      percentage: 5,
    });
    imageHelper.getProfileImage.mockResolvedValue(null);
    contactCache.getUsername.mockReturnValue('ana.orbit');
    contactCache.getPhone.mockReturnValue('5215512345678');
    contactCache.resolveUserJid.mockReturnValue(PHONE_JID);
  });

  it('reads a LID through its phone record and uses the live push name', async () => {
    const ctx = createContext();

    await new BalcardCommand().execute(ctx);

    expect(userService.getUser).toHaveBeenCalledWith(PHONE_JID);
    expect(levelService.getLevelProgress).toHaveBeenCalledWith(PHONE_JID);
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        username: 'Ana',
        handle: 'ana.orbit',
        phone: '5215512345678',
        discriminator: '5678',
      }),
    );
  });
});
