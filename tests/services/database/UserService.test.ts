/**
 * UserService.test.ts
 *
 * WhatsApp can address the same person by LID or by phone number. The user
 * record must live under one canonical key, otherwise a user who registered
 * before the LID migration would see an empty `User` row after it.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDatabase } from '@/services/database/Database.js';
import type { User } from '@/services/database/UserService.js';

const { resolveUserJid } = vi.hoisted(() => ({ resolveUserJid: vi.fn() }));

vi.mock('@/utils/ContactsCache.js', () => ({
  contactsCache: { resolveUserJid },
}));

import { UserService } from '@/services/database/UserService.js';

const LID = '99887766554433@lid';
const PHONE_JID = '5215512345678@s.whatsapp.net';

function createUser(overrides: Partial<User> = {}): User {
  return {
    jid: PHONE_JID,
    name: 'Ana',
    isOwner: false,
    isBanned: false,
    level: 7,
    xp: 500,
    money: 4_500,
    bank: 0,
    totalCommands: 0,
    warnings: 0,
    inventory: [],
    achievements: [],
    createdAt: 1,
    updatedAt: 1,
    stats: {
      hp: 100,
      maxHp: 100,
      energy: 100,
      maxEnergy: 100,
      stamina: 100,
      maxStamina: 100,
      atk: 10,
      def: 5,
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
    ...overrides,
  };
}

function createDatabase() {
  const rows = new Map<string, User>();
  const db = {
    rows,
    get: vi.fn(async (collection: string, key: string) => rows.get(key) ?? null),
    set: vi.fn(async (_collection: string, key: string, value: User) => {
      rows.set(key, value);
    }),
    update: vi.fn(async (_collection: string, key: string, updates: Partial<User>) => {
      const current = rows.get(key);
      if (current) rows.set(key, { ...current, ...updates });
    }),
  };
  return db;
}

describe('UserService canonical identity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveUserJid.mockReturnValue(PHONE_JID);
  });

  it('reads a LID sender through its phone-number record', async () => {
    const db = createDatabase();
    db.rows.set(PHONE_JID, createUser({ name: 'Ana' }));
    const service = new UserService(db as unknown as IDatabase);

    const user = await service.getUser(LID);

    expect(resolveUserJid).toHaveBeenCalledWith(LID);
    expect(db.get).toHaveBeenCalledWith('users', PHONE_JID);
    expect(user.name).toBe('Ana');
  });

  it('writes a LID update to the phone-number record', async () => {
    const db = createDatabase();
    db.rows.set(PHONE_JID, createUser());
    const service = new UserService(db as unknown as IDatabase);

    await service.updateUser(LID, { name: 'Ana María' });

    expect(db.update).toHaveBeenCalledWith(
      'users',
      PHONE_JID,
      expect.objectContaining({ name: 'Ana María' }),
    );
    expect(db.rows.get(PHONE_JID)?.name).toBe('Ana María');
  });

  it('keeps a phone-number JID untouched when no mapping is needed', async () => {
    resolveUserJid.mockImplementation((jid: string) => jid);
    const db = createDatabase();
    db.rows.set(PHONE_JID, createUser());
    const service = new UserService(db as unknown as IDatabase);

    await service.getUser(PHONE_JID);

    expect(db.get).toHaveBeenCalledWith('users', PHONE_JID);
  });
});
