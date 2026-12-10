/**
 * RegistrationMiddleware.test.ts
 *
 * Registration must read the canonical phone record: when WhatsApp addresses a
 * participant by LID, checking the LID row would miss an account registered
 * under its phone number.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';

const { userService, contactCache, isOwnerAsync } = vi.hoisted(() => ({
  userService: { getUser: vi.fn() },
  contactCache: { resolveUserJid: vi.fn(), getPhone: vi.fn() },
  isOwnerAsync: vi.fn(),
}));

vi.mock('@/services/system/Servicemanager.js', () => ({
  serviceManager: { userService },
}));

vi.mock('@/utils/ContactsCache.js', () => ({ contactsCache: contactCache }));

vi.mock('@/services/PermissionService.js', () => ({
  PermissionService: { isOwnerAsync },
}));

import { RegistrationMiddleware } from '@/middlewares/RegistrationMiddleware.js';

const PHONE_JID = '5215512345678@s.whatsapp.net';
const LID = '99887766554433@lid';

const createContext = (): MessageContext =>
  ({
    sender: { jid: LID, pushName: 'Ana', isOwner: false, isAdmin: false },
    chat: { jid: 'group@g.us', isGroup: true, isBotAdmin: false },
    commandObj: { requiresRegistration: true },
    message: { key: { id: 'msg-1' }, message: {} },
    sock: {},
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
  }) as unknown as MessageContext;

describe('RegistrationMiddleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contactCache.resolveUserJid.mockReturnValue(PHONE_JID);
    contactCache.getPhone.mockReturnValue(undefined);
    isOwnerAsync.mockResolvedValue(false);
  });

  it('lets an owner through without a registration record', async () => {
    isOwnerAsync.mockResolvedValue(true);
    const ctx = createContext();
    const next = vi.fn().mockResolvedValue(undefined);

    await new RegistrationMiddleware().execute(ctx, next);

    expect(isOwnerAsync).toHaveBeenCalledWith(ctx.sock, LID);
    expect(userService.getUser).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it('lets a LID through when its phone record is registered', async () => {
    userService.getUser.mockResolvedValue({ name: 'Ana' });
    const ctx = createContext();
    const next = vi.fn().mockResolvedValue(undefined);

    await new RegistrationMiddleware().execute(ctx, next);

    expect(userService.getUser).toHaveBeenCalledWith(PHONE_JID);
    expect(next).toHaveBeenCalledTimes(1);
    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it('asks for registration when the phone record still has the placeholder name', async () => {
    userService.getUser.mockResolvedValue({ name: 'User' });
    const ctx = createContext();
    const next = vi.fn().mockResolvedValue(undefined);

    await new RegistrationMiddleware().execute(ctx, next);

    expect(next).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('REGISTRO REQUERIDO'));
  });
});
