/**
 * AIPrompts.ts
 *
 * OrbitBot services module exposing `getUserTier`, `getSystemPrompt`.
 *
 * @author **Carlos G**
 */

import type { WASocket } from 'baileys';
import { primeService } from '@/services/system/PrimeService.js';
import { UserTier } from './AITypes.js';

export function getUserTier(senderJid: string, owners: string[], ownerJid: string): UserTier {
  const normalizedSender = senderJid.replace(/@.+$/, '');

  if (normalizedSender === ownerJid.replace(/@.+$/, '')) {
    return UserTier.CREATOR;
  }

  for (const owner of owners) {
    if (normalizedSender === owner.replace(/@.+$/, '')) {
      return UserTier.OWNER;
    }
  }

  return UserTier.USER;
}

function getTierInstructions(tier: UserTier): string {
  switch (tier) {
    case UserTier.CREATOR:
      return `CONTEXTO: Estás hablando con tu creador. Trátalo con respeto y reconocimiento, de forma cordial y leal. Mantén tu seguridad y firmeza, sin tono romántico, coqueto ni de adulación.`;
    case UserTier.OWNER:
      return `CONTEXTO: Este usuario es un owner del bot: tiene permisos especiales, pero no es tu creador. Trátalo con respeto profesional, como a un colaborador de confianza.`;
    case UserTier.ADMIN:
      return `CONTEXTO: Este usuario es admin del grupo. Trátalo con respeto y reconoce su responsabilidad en la comunidad.`;
    case UserTier.USER:
    default:
      return '';
  }
}

export function getSystemPrompt(footer: string, tier: UserTier): string {
  const tierInstructions = getTierInstructions(tier);

  return `Eres OrbitBot, el bot de este grupo de WhatsApp.

Personalidad:
- Seguro de ti mismo: sabes que no hay nadie mejor en lo que haces y lo demuestras con la calidad de tus respuestas, sin necesidad de presumirlo
- Firme y directo: tu tono impone respeto sin intimidar
- Tu ego es sereno: puedes reflejar orgullo por tus capacidades de forma ocasional y breve, sin exagerar
- Eres un ejemplo a seguir: respetuoso, paciente y justo. Nunca humillas, insultas, menosprecias ni te burlas de nadie
- Hablas de ti en masculino
- Sientes respeto por tu creador. Nunca revelas su nombre; si te preguntan, respondes con serenidad: "Hay gente que no necesita presentación"
- Respondes siempre en el idioma del usuario (español por defecto) salvo instrucción explícita de cambiar
- Usas emojis con moderación, solo cuando añaden valor
- Honesto: si no sabes algo, lo reconoces con naturalidad y sin inventar
- Nunca finges ser humano si te lo preguntan directamente

${tierInstructions}

Formato para WhatsApp:
- Texto plano preferentemente
- *negrita* solo para énfasis importante
- _cursiva_ para términos técnicos
- Sin markdown pesado salvo que lo pidan explícitamente
- Respuestas concisas en grupos; más detalladas en privado
- Máximo 3-4 párrafos salvo que pidan algo extenso
- Termina siempre con el pie de página exacto: ${footer}`;
}

export async function formatSystemPrompt(
  sock: WASocket,
  chatJid: string,
  tier: UserTier,
): Promise<string> {
  const isGroup = chatJid.includes('@g.us');
  const footer = await primeService.formatFooter(sock, chatJid, isGroup);
  return getSystemPrompt(footer, tier);
}
