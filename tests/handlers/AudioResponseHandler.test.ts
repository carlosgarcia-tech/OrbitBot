/**
 * AudioResponseHandler.test.ts
 *
 * The audio trigger is tested in memory before any group settings read, so
 * ordinary group chatter must never pay for `groupService.getGroup()`. These
 * tests lock that order in while keeping the opt-in and dedupe behaviour.
 *
 * @author **Carlos G** ⭐
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { WASocket } from 'baileys';
import { getAudioResponseStats, handleAudioResponse } from '@/handlers/AudioResponseHandler.js';

const mockGetGroup = vi.fn();

vi.mock('@/services/system/Servicemanager.js', () => ({
  serviceManager: {
    groupService: {
      getGroup: (...args: unknown[]) => mockGetGroup(...args),
    },
  },
}));

const GROUP_JID = '120363012345678888@g.us';
const PRIVATE_JID = '15550001111@s.whatsapp.net';

const makeSock = () =>
  ({
    sendPresenceUpdate: vi.fn().mockResolvedValue(undefined),
    sendMessage: vi.fn().mockResolvedValue(undefined),
  }) as unknown as WASocket;

const makeMessage = (id: string, text: string, chat = GROUP_JID) =>
  ({
    key: { id, remoteJid: chat, fromMe: false },
    message: { conversation: text },
  }) as never;

describe('AudioResponseHandler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGroup.mockResolvedValue({ audios: false });
  });

  it('does not read group settings when the text matches no trigger', async () => {
    const sock = makeSock();
    const before = getAudioResponseStats().settingsSkipped;

    await handleAudioResponse(sock, makeMessage('no-trigger', 'reunión a las cinco'));

    expect(mockGetGroup).not.toHaveBeenCalled();
    expect(sock.sendMessage).not.toHaveBeenCalled();
    expect(getAudioResponseStats().settingsSkipped).toBe(before + 1);
  });

  it('reads settings only after a trigger matches', async () => {
    const sock = makeSock();
    const before = getAudioResponseStats().settingsSkipped;

    await handleAudioResponse(sock, makeMessage('trigger-off', 'hola a todos'));

    expect(mockGetGroup).toHaveBeenCalledWith(GROUP_JID);
    expect(getAudioResponseStats().settingsSkipped).toBe(before);
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it('sends the clip when the group has audios enabled', async () => {
    mockGetGroup.mockResolvedValue({ audios: true });
    const sock = makeSock();

    await handleAudioResponse(sock, makeMessage('trigger-on', 'hola a todos'));

    expect(sock.sendPresenceUpdate).toHaveBeenCalledWith('recording', GROUP_JID);
    expect(sock.sendMessage).toHaveBeenCalledWith(
      GROUP_JID,
      expect.objectContaining({ mimetype: 'audio/mp4', ptt: true }),
    );
  });

  it('ignores private chats even when the text matches a trigger', async () => {
    const sock = makeSock();

    await handleAudioResponse(sock, makeMessage('private', 'hola', PRIVATE_JID));

    expect(mockGetGroup).not.toHaveBeenCalled();
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });

  it('answers a duplicate id only once', async () => {
    mockGetGroup.mockResolvedValue({ audios: true });
    const sock = makeSock();
    const message = makeMessage('duplicate-id', 'buenos días');

    await handleAudioResponse(sock, message);
    await handleAudioResponse(sock, message);

    expect(sock.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when the settings read fails', async () => {
    mockGetGroup.mockRejectedValue(new Error('db down'));
    const sock = makeSock();

    await expect(
      handleAudioResponse(sock, makeMessage('settings-fail', 'hola')),
    ).resolves.toBeUndefined();

    expect(sock.sendMessage).not.toHaveBeenCalled();
  });
});
