/**
 * GroupRouter.ts
 *
 * OrbitBot services module exposing `createGroupRouter`.
 *
 * @author **Carlos G**
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import { serviceManager } from '@/services/system/Servicemanager.js';
import { logError } from '@/utils/logger.js';
import { requireApiToken } from './auth.js';

/** Resolves a group's real subject; null when WhatsApp cannot answer. */
export type GroupNameResolver = (jid: string) => Promise<string | null>;

/** Placeholders the bot writes before it ever sees the real subject. */
const PLACEHOLDER_NAMES = new Set(['', 'group', 'grupo']);
/** Attempts per listing before giving up; a flaky lookup must not block the panel. */
const RESOLVE_TIMEOUT_MS = 3000;

function needsRealName(name: string | undefined, jid: string): boolean {
  const normalized = (name ?? '').trim();
  return !normalized || PLACEHOLDER_NAMES.has(normalized.toLowerCase()) || normalized === jid;
}

/**
 * Resolves and persists a generic group name.
 *
 * The database starts every group as "Group"; the panel is the first place
 * that needs the real subject, so it asks WhatsApp once and stores it for the
 * following reads. Lookups are bounded and failing ones keep the old name.
 *
 * @param resolver WhatsApp-backed subject lookup.
 * @param jid Group JID.
 * @param currentName Name already stored.
 * @returns The resolved subject, or the current name when it is not generic.
 */
async function resolveGroupName(
  resolver: GroupNameResolver | undefined,
  jid: string,
  currentName: string | undefined,
): Promise<string | undefined> {
  if (!resolver || !needsRealName(currentName, jid)) return currentName;

  try {
    const resolved = await Promise.race([
      resolver(jid),
      new Promise<null>(resolve => setTimeout(() => resolve(null), RESOLVE_TIMEOUT_MS)),
    ]);
    const subject = resolved?.trim();
    if (!subject || PLACEHOLDER_NAMES.has(subject.toLowerCase())) return currentName;

    await serviceManager.groupService?.updateGroup(jid, { name: subject });
    return subject;
  } catch (error) {
    logError('[GroupRouter] group name lookup', error);
    return currentName;
  }
}

export function createGroupRouter(webhookToken: string, nameResolver?: GroupNameResolver): Router {
  const router = Router();

  // Groups expose JIDs, member counts and configuration; the dashboard must
  // send the token in the `x-api-token` header.
  router.use(requireApiToken(webhookToken));

  router.get('/', async (_req: Request, res: Response) => {
    try {
      if (!serviceManager.groupService) {
        res.status(501).json({ error: 'Service not available' });
        return;
      }
      const groups = await serviceManager.groupService.getAllGroups();
      const groupsWithStats = await Promise.all(
        groups.map(async g => ({
          jid: g.jid,
          name: await resolveGroupName(nameResolver, g.jid, g.name),
          isActive: g.isActive,
          onlyAdmin: g.onlyAdmin,
          welcome: g.welcome.enabled,
          goodbye: g.goodbye.enabled,
          antiLink: g.antiLink.enabled,
          antiSpam: g.antiSpam.enabled,
          stats: g.stats,
        })),
      );
      res.json({
        total: groups.length,
        active: groups.filter(g => g.isActive).length,
        groups: groupsWithStats,
      });
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  router.get('/:jid', async (req: Request, res: Response) => {
    try {
      if (!serviceManager.groupService) {
        res.status(501).json({ error: 'Service not available' });
        return;
      }
      const jid = String(req.params.jid);
      const group = await serviceManager.groupService.getGroup(jid);
      if (!group) {
        res.status(404).json({ error: 'Group not found' });
        return;
      }
      res.json(group);
    } catch (error) {
      res.status(500).json({ error: String(error) });
    }
  });

  return router;
}
