import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

import { getEnv } from "@/server/config/env";

/**
 * Les opérations cryptographiques de DocDoc. Rien n'est inventé ici : ce sont les primitives
 * standard de Node (HKDF, HMAC-SHA256, SHA-256, AES-256-GCM, générateur aléatoire sécurisé).
 */

/** Un jeton aléatoire de 256 bits, écrit en base64url (adapté aux cookies et aux adresses). */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Empreinte SHA-256 en hexadécimal. Suffit pour un jeton déjà aléatoire sur 256 bits : il n'y a rien à deviner. */
export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Une clé de 32 octets dérivée de AUTH_SECRET pour un usage précis, afin qu'une clé ne serve jamais à deux choses. */
function deriveKey(purpose: string): Buffer {
  // HKDF coûte quelques microsecondes : pas de cache, donc pas de clé périmée si la configuration change.
  return Buffer.from(hkdfSync("sha256", getEnv().AUTH_SECRET, "docdoc/v1", purpose, 32));
}

/**
 * HMAC-SHA256 d'une valeur courte (code à 6 chiffres, code de secours). Un simple SHA-256 d'un code à
 * 6 chiffres se retrouve en une milliseconde ; avec la clé du serveur, une base volée ne suffit pas.
 */
export function hmac(purpose: string, value: string): string {
  return createHmac("sha256", deriveKey(`hmac:${purpose}`)).update(value).digest("hex");
}

/** Comparaison en temps constant de deux chaînes (empreintes). */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Un code de `length` chiffres, tiré uniformément (« 042917 » est possible). */
export function randomDigits(length: number): string {
  let digits = "";
  for (let i = 0; i < length; i++) digits += randomInt(0, 10).toString();
  return digits;
}

// Sans 0, O, 1, I, L : un code de secours se recopie à la main.
const BACKUP_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** Un code de secours TOTP au format XXXXX-XXXXX (environ 49 bits). */
export function randomBackupCode(): string {
  let code = "";
  for (let i = 0; i < 10; i++) {
    code += BACKUP_ALPHABET[randomInt(0, BACKUP_ALPHABET.length)];
    if (i === 4) code += "-";
  }
  return code;
}

/** Remet un code de secours saisi à la main sous sa forme canonique (majuscules, tiret). */
export function normalizeBackupCode(input: string): string {
  const compact = input.replace(/[\s-]/g, "").toUpperCase();
  return compact.length === 10 ? `${compact.slice(0, 5)}-${compact.slice(5)}` : compact;
}

/** Chiffre un secret (AES-256-GCM, nonce aléatoire de 96 bits). Format : v1.nonce.étiquette.texte, en base64url. */
export function encryptSecret(plain: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey("aes:totp-secret"), nonce);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** Déchiffre un secret produit par encryptSecret. Échoue (exception) si le texte a été modifié ou si AUTH_SECRET a changé. */
export function decryptSecret(blob: string): string {
  const [version, nonce, tag, body] = blob.split(".");
  if (version !== "v1" || !nonce || !tag || !body) throw new Error("Format de secret chiffré inconnu");
  const decipher = createDecipheriv("aes-256-gcm", deriveKey("aes:totp-secret"), Buffer.from(nonce, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
}
