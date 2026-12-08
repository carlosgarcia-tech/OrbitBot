/**
 * OwnerNotifier.ts
 *
 * Single delivery path for owner-facing reports.
 *
 * `!report`, `!bugreport` and `!feedback` each carried a copy of this logic and
 * fell back to the original author's LID when `OWNER_JID` was unset, so reports
 * from every install were delivered to a stranger. The target is now explicit:
 * `OWNER_JID`, then the first configured owner, and nothing else.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { env } from '@/config/env.js';
import type { MessageContext } from '@/types/index.js';
import { logger, logError } from '@/utils/logger.js';
import { serviceManager } from './Servicemanager.js';
import type { Report } from './ReportService.js';

/** Just the socket surface needed to deliver a report. */
type Sender = MessageContext['sock'];

/**
 * Chooses where an owner-facing report is delivered.
 *
 * `OWNER_JID` is explicit and wins; otherwise the first entry of `OWNERS` is
 * used. There is deliberately no hardcoded fallback.
 *
 * @param explicitJid Value of `OWNER_JID`, if set.
 * @param owners Configured owner JIDs, in order.
 * @returns The target JID, or null when no owner is configured.
 */
export function resolveOwnerTarget(
  explicitJid: string | undefined,
  owners: readonly string[],
): string | null {
  const explicit = explicitJid?.trim();
  if (explicit) return explicit;
  return owners.map(jid => jid.trim()).find(Boolean) ?? null;
}

/**
 * Sends the already-formatted report text and mentions the author.
 *
 * @param params Socket, destination, message text and sender JID.
 * @throws Propagates socket errors so the caller can log them.
 */
export async function sendReportMessage(params: {
  sock: Sender;
  target: string;
  text: string;
  senderJid: string;
}): Promise<void> {
  await params.sock.sendMessage(params.target, {
    text: params.text,
    mentions: [params.senderJid],
  });
}

/**
 * Formats and delivers a report to the bot owner.
 *
 * @param ctx Message context of the command that created the report.
 * @param report Persisted report.
 * @param resolve Target resolver, injectable for tests.
 * @returns True when the message was sent, false when no owner exists or the
 *   socket rejected it.
 */
export async function notifyOwnerOfReport(
  ctx: MessageContext,
  report: Report,
  resolve: () => string | null = () => resolveOwnerTarget(env.OWNER_JID, env.OWNERS),
): Promise<boolean> {
  const target = resolve();
  if (!target) {
    logger.warn('[OwnerNotifier] No owner configured; report saved but not delivered');
    return false;
  }

  try {
    const text = serviceManager.reportService.formatReportForOwner(report);
    await sendReportMessage({
      sock: ctx.sock,
      target,
      text,
      senderJid: ctx.sender.jid,
    });
    return true;
  } catch (error) {
    logError('[OwnerNotifier] Error notifying owner', error);
    return false;
  }
}
