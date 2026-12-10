/**
 * HelpCommand.test.ts
 *
 * The full menu must show the sender's profile (name, WhatsApp username and a
 * tappable phone mention) while keeping the existing profile-picture image.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';

const {
  commandRegistry,
  pluginLoader,
  primeService,
  userService,
  levelService,
  imageHelper,
  contactCache,
} = vi.hoisted(() => ({
  commandRegistry: {
    getAll: vi.fn(),
    get: vi.fn(),
    register: vi.fn(),
  },
  pluginLoader: {
    getCommandCount: vi.fn(),
    getAllCommands: vi.fn(),
  },
  primeService: {
    isPrimeEnabled: vi.fn(),
    getGroupName: vi.fn(),
    getGroupPicUrl: vi.fn(),
  },
  userService: { getUser: vi.fn() },
  levelService: { getLevelProgress: vi.fn() },
  imageHelper: { safeProfilePicUrl: vi.fn() },
  contactCache: {
    getUsername: vi.fn(),
    getPhone: vi.fn(),
    get: vi.fn(),
    resolveUserJid: vi.fn(),
  },
}));

vi.mock('@/core/CommandRegistry.js', () => ({ commandRegistry }));
vi.mock('@/core/PluginLoader.js', () => ({ pluginLoader }));
vi.mock('@/services/system/PrimeService.js', () => ({ primeService }));
vi.mock('@/services/system/Servicemanager.js', () => ({
  serviceManager: { userService, levelService },
}));
vi.mock('@/utils/ImageHelper.js', () => ({ ImageHelper: imageHelper }));
vi.mock('@/utils/ContactsCache.js', () => ({ contactsCache: contactCache }));
vi.mock('@/utils/assetHelper.js', () => ({ findAssetFile: vi.fn().mockReturnValue(null) }));
vi.mock('axios', () => ({ default: { get: vi.fn() } }));

import axios from 'axios';
import { HelpCommand } from '@/commands/utility/system/HelpCommand.js';

const SENDER_JID = '5215512345678@s.whatsapp.net';

const createContext = (senderJid = SENDER_JID): MessageContext =>
  ({
    command: 'menu',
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
    loadSenderPermissions: vi.fn().mockResolvedValue(undefined),
    loadBotPermissions: vi.fn().mockResolvedValue(undefined),
  }) as unknown as MessageContext;

describe('HelpCommand full menu identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    commandRegistry.getAll.mockReturnValue([]);
    pluginLoader.getCommandCount.mockReturnValue({ total: 0 });
    primeService.isPrimeEnabled.mockResolvedValue(false);
    imageHelper.safeProfilePicUrl.mockResolvedValue(null);
    userService.getUser.mockResolvedValue({
      name: 'Ana',
      level: 7,
      money: 4_500,
      isOwner: false,
      isBanned: false,
    });
    levelService.getLevelProgress.mockResolvedValue({ currentXP: 50, requiredXP: 1_000 });
    contactCache.getUsername.mockReturnValue('ana.orbit');
    contactCache.getPhone.mockReturnValue('5215512345678');
    contactCache.get.mockReturnValue(undefined);
    contactCache.resolveUserJid.mockImplementation((jid: string) => jid);
  });

  it('adds name, username, phone mention, role and wallet to the text menu', async () => {
    const ctx = createContext();

    await new HelpCommand().execute(ctx);

    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    const text = (content as { text: string }).text;
    expect(text).toContain('Ana');
    expect(text).toContain('@ana.orbit');
    expect(text).toContain('@5215512345678');
    expect(text).toContain('novice');
    expect(text).toContain('$4,500');
    expect((content as { mentions: string[] }).mentions).toEqual([SENDER_JID]);
  });

  it('keeps the profile picture and mentions when an avatar exists', async () => {
    imageHelper.safeProfilePicUrl.mockResolvedValue('https://pps.whatsapp.net/avatar.jpg');
    vi.mocked(axios.get).mockResolvedValue({ data: Buffer.from('avatar') } as never);
    const ctx = createContext();

    await new HelpCommand().execute(ctx);

    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    expect(content).toMatchObject({
      image: Buffer.from('avatar'),
      mentions: [SENDER_JID],
    });
    expect((content as { caption: string }).caption).toContain('@ana.orbit');
  });

  it('omits the username line when WhatsApp does not expose one', async () => {
    contactCache.getUsername.mockReturnValue(undefined);
    const ctx = createContext();

    await new HelpCommand().execute(ctx);

    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    expect((content as { text: string }).text).not.toContain('ᴜꜱᴇʀɴᴀᴍᴇ');
  });

  it('reads a LID through its phone record and falls back to the live push name', async () => {
    const lid = '99887766554433@lid';
    contactCache.resolveUserJid.mockReturnValue(SENDER_JID);
    userService.getUser.mockResolvedValue({
      name: 'User',
      level: 7,
      money: 4_500,
      isOwner: false,
      isBanned: false,
    });
    const ctx = createContext(lid);

    await new HelpCommand().execute(ctx);

    expect(userService.getUser).toHaveBeenCalledWith(SENDER_JID);
    expect(levelService.getLevelProgress).toHaveBeenCalledWith(SENDER_JID);
    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    const text = (content as { text: string }).text;
    expect(text).toContain('Ana');
    expect(text).not.toContain('» User');
    expect((content as { mentions: string[] }).mentions).toEqual([SENDER_JID]);
  });

  it('omits the phone line when a LID has no mapped phone', async () => {
    const lid = '99887766554433@lid';
    contactCache.getPhone.mockReturnValue(undefined);
    contactCache.resolveUserJid.mockReturnValue(lid);
    const ctx = createContext(lid);

    await new HelpCommand().execute(ctx);

    const [, content] = vi.mocked(ctx.sock.sendMessage).mock.calls[0];
    expect((content as { text: string }).text).not.toContain('ᴛᴇʟÉꜰᴏɴᴏ');
  });
});
