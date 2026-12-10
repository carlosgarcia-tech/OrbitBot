/**
 * JidService.ts
 *
 * OrbitBot services module exposing `normalizeJid`, `getBotJid`, `getBotLid`, `getBotPhone`.
 *
 * @author **Carlos G**
 */

import type { WASocket } from 'baileys';

export function normalizeJid(jid: string): string {
  if (!jid) return jid;
  const [user, server] = jid.split('@');
  const phone = user.split(':')[0];
  return `${phone}@${server}`;
}

export function getBotJid(sock: WASocket): string {
  return normalizeJid(sock.user?.id ?? '');
}

export function getBotLid(sock: WASocket): string | null {
  const lid = (sock.user as { lid?: string } | undefined)?.lid;
  if (!lid) return null;
  return normalizeJid(lid);
}

export function getBotPhone(sock: WASocket): string {
  return (sock.user?.id ?? '').split(':')[0].split('@')[0];
}

export function isLidJid(jid: string): boolean {
  return jid.endsWith('@lid');
}

export function extractPhone(jid: string): string {
  return jid.split('@')[0].split(':')[0];
}

/** Phone digits with no domain, device suffix, `+`, spaces or punctuation. */
export function normalizePhone(phone: string): string {
  return extractPhone(phone).replace(/\D/g, '');
}

/**
 * Equivalent forms of a phone number.
 *
 * Mexican WhatsApp JIDs keep the legacy mobile prefix (`521…`) while people
 * usually write the number without it (`52…`). Both forms must compare equal so
 * an `OWNERS=52…` entry still matches the `521…@s.whatsapp.net` JID.
 */
export function phoneVariants(phone: string): string[] {
  const digits = normalizePhone(phone);
  if (!digits) return [];

  const variants = new Set([digits]);
  if (digits.startsWith('52')) {
    if (digits.length === 13 && digits[2] === '1') {
      variants.add(`52${digits.slice(3)}`);
    } else if (digits.length === 12) {
      variants.add(`521${digits.slice(2)}`);
    }
  }
  return [...variants];
}

/** True when both values denote the same phone in any of its valid forms. */
export function isSamePhone(first: string, second: string): boolean {
  const firstVariants = phoneVariants(first).filter(value => value.length >= 8);
  const secondVariants = phoneVariants(second).filter(value => value.length >= 8);
  return secondVariants.some(value => firstVariants.includes(value));
}
