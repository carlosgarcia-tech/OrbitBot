/**
 * helpers.ts
 *
 * Fixtures shared by the permission checker tests. The metadata and socket
 * shapes come from Baileys and are much larger than the fields the checkers
 * read, so the helpers cast once here instead of in every test.
 *
 * @author **Carlos G**
 */

import type { GroupParticipant, WASocket } from 'baileys';
import type { GroupMetadataCache } from '../../../src/services/permission/GroupMetadataCache.js';

export type GroupMetadataFixture = Awaited<ReturnType<typeof GroupMetadataCache.fetch>>;

export const makeParticipant = (
  id: string,
  admin: GroupParticipant['admin'] = null,
): GroupParticipant => ({ id, admin }) as unknown as GroupParticipant;

export const makeMetadata = (participants: GroupParticipant[]): GroupMetadataFixture =>
  ({ subject: 'Test group', participants }) as GroupMetadataFixture;

export const makeSocket = (overrides: Record<string, unknown> = {}): WASocket =>
  overrides as unknown as WASocket;
