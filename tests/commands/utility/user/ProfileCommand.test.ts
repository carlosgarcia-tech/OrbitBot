/**
 * ProfileCommand.test.ts
 *
 * `!profile` renders the phone card, enriches it with the WhatsApp username
 * and phone from the contact cache, and still answers in text when the canvas
 * fails.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';
import type { User } from '@/services/database/UserService.js';

const { generate, userService, levelService, contactCache, resolveLid } = vi.hoisted(() => ({
  generate: vi.fn(),
  resolveLid: vi.fn(),
  userService: {
    getUser: vi.fn(),
    canClaimDaily: vi.fn(),
    canClaimWeekly: vi.fn(),
    canClaimMonthly: vi.fn(),
    getDailyTimeRemaining: vi.fn(),
  },
  levelService: {
    getLevelProgress: vi.fn(),
  },
  contactCache: {
    getUsername: vi.fn(),
    getPhone: vi.fn(),
    get: vi.fn(),
    resolveUserJid: vi.fn(),
    getContactName: vi.fn(),
  },
}));

vi.mock('@services/canvas/ProfileCardService.js', () => ({
  ProfileCardService: { generate },
}));

vi.mock('@/services/system/Servicemanager.js', () => ({
  serviceManager: { userService, levelService },
}));

vi.mock('@/utils/ImageHelper.js', () => ({
  ImageHelper: { safeProfilePicUrl: vi.fn().mockResolvedValue(null) },
}));

vi.mock('@/utils/assetHelper.js', () => ({ findAssetFile: vi.fn().mockReturnValue(null) }));

vi.mock('@/utils/ContactsCache.js', () => ({ contactsCache: contactCache }));

vi.mock('@/services/permission/LidResolver.js', () => ({
  LidResolver: { resolve: resolveLid },
}));

import { ProfileCommand } from '@/commands/utility/user/ProfileCommand.js';

const createUser = (overrides: Partial<User> = {}): User => ({
  jid: '5215512345678@s.whatsapp.net',
  name: 'Ana',
  isOwner: false,
  isBanned: false,
  level: 7,
  xp: 500,
  money: 4_500,
  bank: 0,
  totalCommands: 42,
  warnings: 0,
  inventory: [],
  achievements: [],
  stats: {
    hp: 100,
    maxHp: 100,
    energy: 100,
    maxEnergy: 100,
    stamina: 100,
    maxStamina: 100,
    atk: 10,
    def: 10,
    str: 10,
    int: 10,
    agi: 10,
    vit: 10,
    luck: 5,
    critChance: 5,
    dodgeChance: 5,
  },
  pets: [],
  activeQuests: [],
  completedQuests: [],
  activeBuffs: [],
  createdAt: Date.now() - 86_400_000,
  updatedAt: Date.now(),
  ...overrides,
});

const createContext = (senderJid = '5215512345678@s.whatsapp.net'): MessageContext =>
  ({
    command: 'profile',
    args: [],
    text: '',
    message: {
      key: { id: 'msg-1', remoteJid: 'group@g.us', fromMe: false, participant: senderJid },
      message: {},
    },
    sock: {
      user: { id: 'bot@s.whatsapp.net' },
      sendMessage: vi.fn().mockResolvedValue(undefined),
    },
    chat: { jid: 'group@g.us', isGroup: true, isBotAdmin: false },
    sender: {
      jid: senderJid,
      pushName: 'Ana',
      isOwner: false,
      isAdmin: false,
    },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(undefined),
    loadSenderPermissions: vi.fn().mockResolvedValue(undefined),
    loadBotPermissions: vi.fn().mockResolvedValue(undefined),
  }) as unknown as MessageContext;

describe('ProfileCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    generate.mockResolvedValue(Buffer.from('png'));
    userService.getUser.mockResolvedValue(createUser());
    userService.canClaimDaily.mockReturnValue(true);
    userService.canClaimWeekly.mockReturnValue(true);
    userService.canClaimMonthly.mockReturnValue(true);
    userService.getDailyTimeRemaining.mockReturnValue(0);
    levelService.getLevelProgress.mockResolvedValue({
      currentXP: 50,
      requiredXP: 1_000,
      percentage: 5,
    });
    vi.mocked(contactCache.getUsername).mockReturnValue('ana.orbit');
    vi.mocked(contactCache.getPhone).mockReturnValue('5215512345678');
    vi.mocked(contactCache.get).mockReturnValue(undefined);
    vi.mocked(contactCache.resolveUserJid).mockImplementation(jid => jid);
    vi.mocked(contactCache.getContactName).mockResolvedValue('Usuario');
    resolveLid.mockResolvedValue(null);
  });

  it('renders the phone card with username, phone and role', async () => {
    const ctx = createContext();

    await new ProfileCommand().execute(ctx);

    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: '5215512345678@s.whatsapp.net',
        username: 'Ana',
        handle: 'ana.orbit',
        phone: '5215512345678',
        level: 7,
        role: 'novice',
        requiredXp: 1_000,
        levelProgress: 5,
      }),
    );

    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    const caption = (content as { caption: string }).caption;
    expect(caption).toContain('@ana.orbit');
    expect(caption).toContain('+5215512345678');
    expect(caption).toContain('novice');
  });

  it('falls back to a text reply when the card cannot be generated', async () => {
    generate.mockRejectedValue(new Error('canvas unavailable'));
    const ctx = createContext();

    await new ProfileCommand().execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('@ana.orbit'));
    expect(ctx.sock.sendMessage).not.toHaveBeenCalled();
  });

  it('works when WhatsApp exposes no username', async () => {
    vi.mocked(contactCache.getUsername).mockReturnValue(undefined);
    const ctx = createContext();

    await new ProfileCommand().execute(ctx);

    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    const caption = (content as { caption: string }).caption;
    expect(caption).not.toContain('🆔');
    expect(caption).toContain('+5215512345678');
  });

  it('shows the live push name instead of the stored User placeholder', async () => {
    userService.getUser.mockResolvedValue(createUser({ name: 'User' }));
    const ctx = createContext();

    await new ProfileCommand().execute(ctx);

    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ username: 'Ana' }));
    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    expect((content as { caption: string }).caption).toContain('*Ana*');
  });

  it('reads a LID participant through its phone-number record', async () => {
    const lid = '99887766554433@lid';
    const phoneJid = '5215512345678@s.whatsapp.net';
    vi.mocked(contactCache.resolveUserJid).mockReturnValue(phoneJid);
    const ctx = createContext(lid);

    await new ProfileCommand().execute(ctx);

    expect(userService.getUser).toHaveBeenCalledWith(phoneJid);
    expect(levelService.getLevelProgress).toHaveBeenCalledWith(phoneJid);
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ userId: phoneJid, phone: '5215512345678' }),
    );
  });

  it('resolves the phone of a LID the contact cache does not know', async () => {
    const lid = '50588888888@lid';
    vi.mocked(contactCache.getPhone).mockReturnValue(undefined);
    vi.mocked(contactCache.resolveUserJid).mockReturnValue(lid);
    resolveLid.mockResolvedValue('50588888888');
    const ctx = createContext(lid);

    await new ProfileCommand().execute(ctx);

    expect(resolveLid).toHaveBeenCalledWith(ctx.sock, lid);
    // The country comes from the phone: a +505 sender must not fall back to Hawaii.
    expect(generate).toHaveBeenCalledWith(
      expect.objectContaining({ phone: '50588888888' }),
    );
    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    expect((content as { caption: string }).caption).toContain('+50588888888');
  });
});
