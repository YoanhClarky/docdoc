import { Secret, TOTP } from "otpauth";

import { decryptSecret, encryptSecret, hmac, normalizeBackupCode, randomBackupCode } from "@/server/lib/crypto";

/**
 * Double authentification par application (TOTP, RFC 6238), avec la bibliothèque `otpauth` : on
 * n'écrit aucun calcul de code ici. Ce fichier ne fait que paramétrer, chiffrer le secret et empêcher le rejeu.
 *
 * Paramètres standard, compris par toutes les applications (Google Authenticator, Authy, 1Password...) :
 * SHA-1, 6 chiffres, 30 secondes. On accepte un pas avant et un après, pour l'horloge du téléphone.
 */
export const TOTP_ISSUER = "DocDoc";
const PERIOD = 30;
const DIGITS = 6;
const WINDOW = 1;
export const BACKUP_CODE_COUNT = 10;

function totpFor(secretBase32: string, label: string): TOTP {
  return new TOTP({ issuer: TOTP_ISSUER, label, algorithm: "SHA1", digits: DIGITS, period: PERIOD, secret: Secret.fromBase32(secretBase32) });
}

/** Un nouveau secret : sa forme texte (à saisir à la main), l'adresse otpauth:// (pour le code QR) et sa forme chiffrée pour la base. */
export function generateTotpSecret(accountEmail: string): { secret: string; otpauthUri: string; encrypted: string } {
  const secret = new Secret({ size: 20 });
  return { secret: secret.base32, otpauthUri: totpFor(secret.base32, accountEmail).toString(), encrypted: encryptSecret(secret.base32) };
}

/**
 * Vérifie un code TOTP. Renvoie son numéro de pas de temps s'il est bon, null sinon. Un code dont le
 * pas est inférieur ou égal à `lastAcceptedStep` est refusé : un même code ne sert qu'une fois.
 */
export function verifyTotpCode(encryptedSecret: string, code: string, options: { lastAcceptedStep?: number | null; now?: number } = {}): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  let secret: string;
  try {
    secret = decryptSecret(encryptedSecret);
  } catch {
    return null; // secret illisible (AUTH_SECRET changé, donnée altérée) : aucun code n'est accepté
  }
  const now = options.now ?? Date.now();
  const delta = totpFor(secret, "docdoc").validate({ token: code, timestamp: now, window: WINDOW });
  if (delta === null) return null;
  const step = Math.floor(now / 1000 / PERIOD) + delta;
  return options.lastAcceptedStep != null && step <= options.lastAcceptedStep ? null : step;
}

// ------------------------------------------------------------------ codes de secours

const backupHash = (userId: string, code: string) => hmac(`backup:${userId}`, normalizeBackupCode(code));

/** Génère les codes de secours : leur texte (montré UNE fois à l'utilisateur) et leur empreinte (stockée). */
export function generateBackupCodes(userId: string): { plain: string[]; hashes: string[] } {
  const plain = Array.from({ length: BACKUP_CODE_COUNT }, () => randomBackupCode());
  return { plain, hashes: plain.map((code) => backupHash(userId, code)) };
}

export function hashBackupCode(userId: string, code: string): string {
  return backupHash(userId, code);
}

/** Un code saisi a-t-il la forme d'un code de secours ? (sinon on le traite comme un code TOTP) */
export function looksLikeBackupCode(input: string): boolean {
  // Tiret, espace ou rien entre les deux moitiés, majuscules ou minuscules : un code se recopie à la main.
  return /^[A-Za-z0-9]{5}[\s-]?[A-Za-z0-9]{5}$/.test(input.trim()) && !/^\d{6}$/.test(input.trim());
}
