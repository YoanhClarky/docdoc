import type { Db, Tx } from "@/server/db/client";
import { hmac, randomDigits, safeEqual } from "@/server/lib/crypto";
import type { OneTimeCodePurpose } from "@/server/generated/prisma/client";

/**
 * Codes à usage unique envoyés par e-mail (vérification d'adresse, mot de passe oublié).
 *
 * Un code à 6 chiffres n'a que 1 million de valeurs : ce qui le protège, ce n'est pas son hasard
 * mais ses limites. 10 minutes de validité, 5 essais au total (comptés en base, avant même la
 * comparaison, pour que des essais simultanés ne contournent pas la limite), usage unique, un seul
 * code actif par personne et par motif, et au plus 5 codes envoyés par heure. Le code est stocké en
 * HMAC avec la clé du serveur : une base volée ne permet pas de le retrouver.
 */
export const OTP_LENGTH = 6;
export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_SENDS_PER_HOUR = 5;

const codeHash = (userId: string, purpose: OneTimeCodePurpose, code: string) => hmac(`otp:${purpose}:${userId}`, code);

export type IssueResult = { issued: true; code: string } | { issued: false; reason: "cooldown" | "hourly_limit" };

/**
 * Crée un nouveau code et invalide les précédents. Refuse (sans erreur) si le dernier code est trop
 * récent ou si trop de codes ont déjà été envoyés : l'appelant répond la même chose dans tous les cas.
 */
export async function issueCode(db: Db | Tx, userId: string, purpose: OneTimeCodePurpose, now = new Date()): Promise<IssueResult> {
  const last = await db.oneTimeCode.findFirst({ where: { userId, purpose }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (last && now.getTime() - last.createdAt.getTime() < OTP_RESEND_COOLDOWN_SECONDS * 1000) return { issued: false, reason: "cooldown" };

  const sentLastHour = await db.oneTimeCode.count({ where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - 3_600_000) } } });
  if (sentLastHour >= OTP_MAX_SENDS_PER_HOUR) return { issued: false, reason: "hourly_limit" };

  await db.oneTimeCode.updateMany({ where: { userId, purpose, consumedAt: null }, data: { consumedAt: now } });
  const code = randomDigits(OTP_LENGTH);
  await db.oneTimeCode.create({
    data: { userId, purpose, codeHash: codeHash(userId, purpose, code), expiresAt: new Date(now.getTime() + OTP_TTL_MINUTES * 60_000) },
  });
  return { issued: true, code };
}

/**
 * Vérifie un code et le consomme s'il est bon. Faux dans tous les autres cas (aucun code, expiré,
 * trop d'essais, mauvais code), sans dire lequel.
 */
export async function verifyAndConsumeCode(db: Db | Tx, userId: string, purpose: OneTimeCodePurpose, code: string, now = new Date()): Promise<boolean> {
  const active = await db.oneTimeCode.findFirst({
    where: { userId, purpose, consumedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: "desc" },
  });
  if (!active) return false;

  // L'essai est compté AVANT la comparaison, par une écriture conditionnelle : deux requêtes simultanées ne peuvent pas dépasser la limite.
  const counted = await db.oneTimeCode.updateMany({
    where: { id: active.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) return false;

  if (!safeEqual(active.codeHash, codeHash(userId, purpose, code))) return false;

  // Usage unique : seule la première requête qui arrive ici consomme le code.
  const consumed = await db.oneTimeCode.updateMany({ where: { id: active.id, consumedAt: null }, data: { consumedAt: now } });
  return consumed.count === 1;
}

/** Pour une adresse inconnue : dépense un temps comparable à une vraie vérification, sans toucher à la base. */
export function spendCodeCheckTime(purpose: OneTimeCodePurpose, code: string): void {
  safeEqual(codeHash("00000000-0000-0000-0000-000000000000", purpose, "000000"), codeHash("00000000-0000-0000-0000-000000000000", purpose, code));
}
