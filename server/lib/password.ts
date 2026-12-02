import { hash, parseOptions, verify } from "@node-rs/argon2";

import { AppError } from "./errors";

/**
 * Mots de passe : Argon2id, paramètres recommandés par l'OWASP (19 Mio de mémoire, 2 passes, 1 voie).
 * L'algorithme par défaut de `@node-rs/argon2` est Argon2id ; un test le vérifie.
 */
const ARGON2 = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    // Une empreinte illisible ne doit pas faire planter la connexion : le mot de passe n'est simplement pas accepté.
    return false;
  }
}

/** Vrai si l'empreinte a été faite avec des paramètres plus faibles que ceux d'aujourd'hui : on la refait à la prochaine connexion. */
export function needsRehash(passwordHash: string): boolean {
  try {
    const current = parseOptions(passwordHash);
    return current.memoryCost < ARGON2.memoryCost || current.timeCost < ARGON2.timeCost;
  } catch {
    return true;
  }
}

// Une empreinte quelconque, faite une fois, pour que « adresse inconnue » prenne autant de temps que « mauvais mot de passe ».
let dummyHash: Promise<string> | undefined;

/** À appeler quand l'adresse n'existe pas : dépense le même temps qu'une vraie vérification, pour ne pas révéler qu'elle n'existe pas. */
export async function spendVerificationTime(password: string): Promise<void> {
  dummyHash ??= hashPassword("docdoc-timing-equalizer");
  await verifyPassword(await dummyHash, password);
}

// ------------------------------------------------------------------ règles de choix du mot de passe

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;

// Les mots de passe les plus courants qui passeraient la règle de longueur. Une liste courte, pas une liste de fuites :
// la longueur minimale fait l'essentiel du travail (recommandation du NIST).
const COMMON_PASSWORDS = new Set(
  [
    "1234567890", "12345678901", "123456789012", "0123456789", "0987654321", "1q2w3e4r5t", "qwertyuiop", "qwerty1234",
    "azertyuiop", "azerty1234", "azerty12345", "password12", "password123", "password1234", "motdepasse", "motdepasse1",
    "motdepasse123", "iloveyou12", "administrator", "welcome123", "letmein123", "changeme123", "11111111111", "aaaaaaaaaa",
    "abcdefghij", "abcd123456", "docdoc12345", "docdoc123456", "passw0rd123", "p@ssw0rd123",
  ].map((value) => value.toLowerCase()),
);

/**
 * Vérifie qu'un nouveau mot de passe est acceptable. Lève une AppError WEAK_PASSWORD sinon.
 * `context` : ce que l'utilisateur ne doit pas reprendre tel quel (son adresse e-mail, son nom).
 */
export function assertAcceptablePassword(password: string, context: { email?: string; name?: string } = {}): void {
  const lower = password.toLowerCase();
  const localPart = context.email?.split("@")[0]?.toLowerCase();

  let reason: string | null = null;
  if (password.length < PASSWORD_MIN_LENGTH) reason = `Le mot de passe doit faire au moins ${PASSWORD_MIN_LENGTH} caractères.`;
  else if (password.length > PASSWORD_MAX_LENGTH) reason = `Le mot de passe ne peut pas dépasser ${PASSWORD_MAX_LENGTH} caractères.`;
  else if (COMMON_PASSWORDS.has(lower)) reason = "Ce mot de passe est trop courant.";
  else if (/^(.)\1+$/.test(password)) reason = "Ce mot de passe répète le même caractère.";
  else if (context.email && lower === context.email.toLowerCase()) reason = "Le mot de passe ne peut pas être votre adresse e-mail.";
  else if (localPart && localPart.length >= 6 && lower === localPart) reason = "Le mot de passe ne peut pas être le début de votre adresse e-mail.";
  else if (context.name && context.name.length >= 6 && lower === context.name.toLowerCase()) reason = "Le mot de passe ne peut pas être votre nom.";

  if (reason) throw new AppError("WEAK_PASSWORD", reason, 422);
}
