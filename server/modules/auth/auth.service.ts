import { getDb, type Db, type Tx } from "@/server/db/client";
import { randomToken, sha256 } from "@/server/lib/crypto";
import { AppError, errors } from "@/server/lib/errors";
import { assertAcceptablePassword, hashPassword, needsRehash, spendVerificationTime, verifyPassword } from "@/server/lib/password";
import { getFailureTracker, lockDurationSeconds } from "@/server/lib/rate-limit";
import { recordActivity } from "@/server/modules/audit/activity.service";
import { emailService } from "@/server/modules/email/email.service";

import { issueCode, OTP_TTL_MINUTES, spendCodeCheckTime, verifyAndConsumeCode } from "./otp.service";
import {
  authenticateToken,
  createSession,
  listActiveSessions,
  revokeAllSessions,
  revokeSession,
  type AuthContext,
  type AuthSession,
  type SessionClient,
  type SessionSummary,
} from "./session.service";
import { generateBackupCodes, generateTotpSecret, hashBackupCode, looksLikeBackupCode, verifyTotpCode } from "./totp.service";

/**
 * Les règles de l'authentification. Ce fichier ne sait rien de HTTP : il reçoit des données déjà
 * validées et un « client » (adresse IP, navigateur), il renvoie des données ou lève une AppError.
 *
 * Deux principes reviennent partout :
 *  - ne jamais révéler si une adresse e-mail a un compte (mêmes réponses, même temps de calcul) ;
 *  - rien de ce qui ouvre un accès (code, jeton) ne vit longtemps ni ne sert deux fois.
 */

export interface ClientInfo extends SessionClient {
  /** Le cookie de session que la requête portait déjà : il est révoqué à la connexion (rotation). */
  previousSessionToken?: string;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  platformRole: "USER" | "SUPER_ADMIN";
}

type UserRow = {
  id: string;
  email: string;
  name: string;
  emailVerifiedAt: Date | null;
  twoFactorEnabled: boolean;
  platformRole: "USER" | "SUPER_ADMIN";
};

const toPublicUser = (user: UserRow): PublicUser => ({
  id: user.id,
  email: user.email,
  name: user.name,
  emailVerified: user.emailVerifiedAt !== null,
  twoFactorEnabled: user.twoFactorEnabled,
  platformRole: user.platformRole,
});

const TWO_FACTOR_CHALLENGE_MINUTES = 5;
const TWO_FACTOR_MAX_ATTEMPTS = 5;

/** Les e-mails partent sans qu'on attende le serveur SMTP : sa lenteur ne doit pas révéler quelles adresses ont un compte. */
function queueEmail(sending: Promise<unknown>): void {
  void sending.catch(() => undefined); // emailService ne rejette jamais ; ceinture et bretelles
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}

const secondsUntil = (date: Date, now: Date) => Math.max(1, Math.ceil((date.getTime() - now.getTime()) / 1000));

// ================================================================== inscription et vérification

/**
 * Crée un compte, ou ne fait rien de visible si l'adresse en a déjà un. Dans tous les cas l'appelant
 * répond la même chose : « si cette adresse peut être utilisée, un code vient d'être envoyé ».
 */
export async function register(input: { email: string; password: string; name: string }, client: ClientInfo): Promise<void> {
  void client;
  // La solidité du mot de passe ne dépend que de ce qui est envoyé, jamais de l'existence du compte : elle peut être dite.
  assertAcceptablePassword(input.password, { email: input.email, name: input.name });

  const db = getDb();
  // On hache dans tous les cas : sans cela, une adresse déjà inscrite répondrait plus vite qu'une nouvelle.
  const passwordHash = await hashPassword(input.password);
  const existing = await db.user.findUnique({ where: { email: input.email } });

  if (existing) {
    if (existing.emailVerifiedAt) queueEmail(emailService.sendAccountAlreadyExists(existing.email, existing.name));
    else await sendVerificationCode(db, existing);
    return;
  }

  let user;
  try {
    user = await db.user.create({ data: { email: input.email, name: input.name, passwordHash } });
  } catch (error) {
    if (isUniqueViolation(error)) return; // deux inscriptions simultanées avec la même adresse : l'autre a gagné
    throw error;
  }
  await recordActivity(db, { action: "user.registered", actorUserId: user.id, resourceType: "user", resourceId: user.id });
  await sendVerificationCode(db, user);
}

async function sendVerificationCode(db: Db | Tx, user: { id: string; email: string; name: string }): Promise<void> {
  const issued = await issueCode(db, user.id, "EMAIL_VERIFICATION");
  if (issued.issued) queueEmail(emailService.sendVerificationCode(user.email, user.name, issued.code, OTP_TTL_MINUTES));
}

export async function verifyEmail(input: { email: string; code: string }, client: ClientInfo): Promise<void> {
  void client;
  const db = getDb();
  const user = await db.user.findUnique({ where: { email: input.email } });
  if (!user) {
    spendCodeCheckTime("EMAIL_VERIFICATION", input.code);
    throw errors.invalidCode();
  }
  if (!(await verifyAndConsumeCode(db, user.id, "EMAIL_VERIFICATION", input.code))) throw errors.invalidCode();

  await db.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
  await recordActivity(db, { action: "user.email_verified", actorUserId: user.id, resourceType: "user", resourceId: user.id });
}

/** Renvoie un code de vérification (au plus un par minute et cinq par heure). Ne dit jamais si l'adresse existe. */
export async function resendVerification(input: { email: string }): Promise<void> {
  const db = getDb();
  const user = await db.user.findUnique({ where: { email: input.email } });
  if (user && !user.emailVerifiedAt && user.status === "ACTIVE") await sendVerificationCode(db, user);
}

// ================================================================== connexion

export type LoginResult =
  | { kind: "session"; token: string; session: AuthSession; user: PublicUser }
  | { kind: "two_factor"; challengeToken: string; expiresAt: Date };

/**
 * Connexion par adresse et mot de passe. Les erreurs ne distinguent pas « adresse inconnue » de
 * « mauvais mot de passe ». Après 5 échecs de suite le compte est bloqué 1 minute, puis 2, 4... jusqu'à
 * 30 minutes ; une adresse sans compte est bloquée exactement de la même façon (FailureTracker).
 */
export async function login(input: { email: string; password: string }, client: ClientInfo, now = new Date()): Promise<LoginResult> {
  const db = getDb();
  const tracker = getFailureTracker();
  const user = await db.user.findUnique({ where: { email: input.email } });

  if (!user) {
    const locked = tracker.lockRemainingSeconds(input.email, now.getTime());
    if (locked > 0) throw errors.rateLimited(locked);
    await spendVerificationTime(input.password);
    tracker.recordFailure(input.email, now.getTime());
    throw errors.invalidCredentials();
  }

  if (user.lockedUntil && user.lockedUntil > now) throw errors.rateLimited(secondsUntil(user.lockedUntil, now));

  if (!(await verifyPassword(user.passwordHash, input.password))) {
    await registerFailure(db, user.id, user.failedLoginCount, client, now);
    throw errors.invalidCredentials();
  }

  // À partir d'ici le mot de passe est bon : on peut dire pourquoi la connexion est refusée.
  if (user.status !== "ACTIVE") throw new AppError("ACCOUNT_SUSPENDED", "Ce compte est suspendu. Contactez le support.", 403);
  if (!user.emailVerifiedAt) throw new AppError("EMAIL_NOT_VERIFIED", "Vérifiez votre adresse e-mail avant de vous connecter.", 403);
  if (user.platformRole === "SUPER_ADMIN" && !user.twoFactorEnabled) {
    throw new AppError("TWO_FACTOR_MANDATORY", "La double authentification est obligatoire pour ce compte.", 403);
  }

  if (needsRehash(user.passwordHash)) {
    await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(input.password) } });
  }

  if (user.twoFactorEnabled) {
    const challengeToken = randomToken();
    const expiresAt = new Date(now.getTime() + TWO_FACTOR_CHALLENGE_MINUTES * 60_000);
    await db.twoFactorChallenge.create({
      data: { userId: user.id, tokenHash: sha256(challengeToken), expiresAt, ipAddress: client.ip?.slice(0, 64) ?? null, userAgent: client.userAgent?.slice(0, 255) ?? null },
    });
    return { kind: "two_factor", challengeToken, expiresAt };
  }

  return finishLogin(db, user, client, now);
}

/** Un échec de connexion (mot de passe ou second facteur) : compté en base, avec blocage progressif. */
async function registerFailure(db: Db, userId: string, currentFailures: number, client: ClientInfo, now: Date): Promise<void> {
  const failures = currentFailures + 1;
  const lockSeconds = lockDurationSeconds(failures);
  await db.user.update({
    where: { id: userId },
    data: { failedLoginCount: failures, lockedUntil: lockSeconds > 0 ? new Date(now.getTime() + lockSeconds * 1000) : null },
  });
  await recordActivity(db, { action: lockSeconds > 0 ? "auth.login_locked" : "auth.login_failed", actorUserId: userId, ip: client.ip, metadata: { failures } });
}

/** Ouvre la session après une authentification complète : rotation du cookie précédent, organisation active, historique. */
async function finishLogin(db: Db, user: UserRow & { id: string }, client: ClientInfo, now: Date): Promise<LoginResult> {
  const firstMembership = await db.organizationMember.findFirst({
    where: { userId: user.id, organization: { status: "ACTIVE" } },
    orderBy: { createdAt: "asc" },
    select: { organizationId: true },
  });

  const { token, session } = await db.$transaction(async (tx) => {
    // Rotation : la session que portait déjà le navigateur est révoquée, personne ne peut la réutiliser.
    if (client.previousSessionToken) {
      await tx.session.updateMany({ where: { tokenHash: sha256(client.previousSessionToken), revokedAt: null }, data: { revokedAt: now } });
    }
    const created = await createSession(tx, { userId: user.id, client, activeOrganizationId: firstMembership?.organizationId ?? null, now });
    await tx.user.update({ where: { id: user.id }, data: { lastLoginAt: now, failedLoginCount: 0, lockedUntil: null } });
    await recordActivity(tx, { action: "auth.login", actorUserId: user.id, ip: client.ip });
    return created;
  });

  getFailureTracker().clear(user.email);
  return { kind: "session", token, session, user: toPublicUser(user) };
}

/** Seconde étape d'une connexion avec double authentification. */
export async function completeTwoFactorLogin(input: { challengeToken: string; code: string }, client: ClientInfo, now = new Date()): Promise<LoginResult> {
  const db = getDb();
  const challenge = await db.twoFactorChallenge.findUnique({ where: { tokenHash: sha256(input.challengeToken) }, include: { user: true } });
  if (!challenge || challenge.consumedAt || challenge.expiresAt <= now) throw errors.invalidCode();

  // L'essai est compté avant la vérification, par une écriture conditionnelle (voir otp.service.ts).
  const counted = await db.twoFactorChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null, attempts: { lt: TWO_FACTOR_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) throw errors.invalidCode();

  const user = challenge.user;
  if (user.status !== "ACTIVE" || !user.twoFactorEnabled) throw errors.invalidCode();

  if (!(await acceptSecondFactor(db, user, input.code, now))) {
    if (challenge.attempts + 1 >= TWO_FACTOR_MAX_ATTEMPTS) {
      // Cinq essais ratés : le défi est détruit et l'échec compte contre le compte (blocage progressif).
      await db.twoFactorChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
      await registerFailure(db, user.id, user.failedLoginCount, client, now);
    }
    throw errors.invalidCode();
  }

  const consumed = await db.twoFactorChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
  if (consumed.count !== 1) throw errors.invalidCode();
  return finishLogin(db, user, client, now);
}

/**
 * Accepte un code TOTP ou un code de secours, une seule fois. Les deux sont consommés par une écriture
 * conditionnelle : deux requêtes simultanées avec le même code ne peuvent pas réussir toutes les deux.
 */
async function acceptSecondFactor(db: Db | Tx, user: { id: string; twoFactorSecretEnc: string | null; twoFactorLastStep: number | null }, code: string, now: Date): Promise<boolean> {
  if (looksLikeBackupCode(code)) {
    const used = await db.twoFactorBackupCode.updateMany({ where: { userId: user.id, codeHash: hashBackupCode(user.id, code), usedAt: null }, data: { usedAt: now } });
    return used.count === 1;
  }
  if (!user.twoFactorSecretEnc) return false;
  const step = verifyTotpCode(user.twoFactorSecretEnc, code, { lastAcceptedStep: user.twoFactorLastStep, now: now.getTime() });
  if (step === null) return false;
  const advanced = await db.user.updateMany({
    where: { id: user.id, OR: [{ twoFactorLastStep: null }, { twoFactorLastStep: { lt: step } }] },
    data: { twoFactorLastStep: step },
  });
  return advanced.count === 1;
}

export async function logout(auth: AuthContext, client: ClientInfo): Promise<void> {
  const db = getDb();
  await revokeSession(db, auth.user.id, auth.session.id);
  await recordActivity(db, { action: "auth.logout", actorUserId: auth.user.id, ip: client.ip });
}

// ================================================================== profil

export interface CurrentUser {
  user: PublicUser;
  activeOrganizationId: string | null;
  organizations: Array<{ id: string; name: string; slug: string; status: "ACTIVE" | "SUSPENDED"; role: string }>;
}

export async function getCurrentUser(auth: AuthContext): Promise<CurrentUser> {
  const db = getDb();
  const [user, memberships] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: auth.user.id }, select: { id: true, email: true, name: true, emailVerifiedAt: true, twoFactorEnabled: true, platformRole: true } }),
    db.organizationMember.findMany({
      where: { userId: auth.user.id },
      orderBy: { createdAt: "asc" },
      select: { role: { select: { key: true } }, organization: { select: { id: true, name: true, slug: true, status: true } } },
    }),
  ]);
  return {
    user: toPublicUser(user),
    activeOrganizationId: auth.session.activeOrganizationId,
    organizations: memberships.map((member) => ({ ...member.organization, role: member.role.key })),
  };
}

export async function updateProfile(auth: AuthContext, input: { name: string }): Promise<PublicUser> {
  const user = await getDb().user.update({
    where: { id: auth.user.id },
    data: { name: input.name },
    select: { id: true, email: true, name: true, emailVerifiedAt: true, twoFactorEnabled: true, platformRole: true },
  });
  return toPublicUser(user);
}

// ================================================================== mot de passe

/** Mot de passe oublié : envoie un code si l'adresse a un compte actif. Ne dit jamais si c'est le cas. */
export async function forgotPassword(input: { email: string }, client: ClientInfo): Promise<void> {
  const db = getDb();
  const user = await db.user.findUnique({ where: { email: input.email } });
  if (!user || user.status !== "ACTIVE") return;

  const issued = await issueCode(db, user.id, "PASSWORD_RESET");
  if (issued.issued) {
    await recordActivity(db, { action: "auth.password_reset_requested", actorUserId: user.id, ip: client.ip });
    queueEmail(emailService.sendPasswordResetCode(user.email, user.name, issued.code, OTP_TTL_MINUTES));
  }
}

/** Choisit un nouveau mot de passe avec le code reçu. Déconnecte TOUTES les sessions et lève un éventuel blocage. */
export async function resetPassword(input: { email: string; code: string; newPassword: string }, client: ClientInfo): Promise<void> {
  const db = getDb();
  const user = await db.user.findUnique({ where: { email: input.email } });
  if (!user) {
    spendCodeCheckTime("PASSWORD_RESET", input.code);
    throw errors.invalidCode();
  }
  // La force du mot de passe ne dépend que de ce qui est envoyé : la dire ne révèle rien sur le compte.
  assertAcceptablePassword(input.newPassword, { email: user.email, name: user.name });

  if (!(await verifyAndConsumeCode(db, user.id, "PASSWORD_RESET", input.code))) throw errors.invalidCode();

  const passwordHash = await hashPassword(input.newPassword);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, failedLoginCount: 0, lockedUntil: null } });
    await revokeAllSessions(tx, user.id);
    await recordActivity(tx, { action: "auth.password_reset", actorUserId: user.id, ip: client.ip });
  });
  getFailureTracker().clear(user.email);
  queueEmail(emailService.sendPasswordChanged(user.email, user.name));
}

/** Changement de mot de passe d'un utilisateur connecté. Les autres sessions sont déconnectées et celle-ci reçoit un nouveau cookie. */
export async function changePassword(
  auth: AuthContext,
  input: { currentPassword: string; newPassword: string },
  client: ClientInfo,
): Promise<{ token: string; session: AuthSession }> {
  const db = getDb();
  const user = await db.user.findUniqueOrThrow({ where: { id: auth.user.id } });

  if (!(await verifyPassword(user.passwordHash, input.currentPassword))) {
    throw new AppError("INVALID_CREDENTIALS", "Le mot de passe actuel est incorrect.", 403);
  }
  if (input.newPassword === input.currentPassword) throw new AppError("WEAK_PASSWORD", "Le nouveau mot de passe doit être différent de l'actuel.", 422);
  assertAcceptablePassword(input.newPassword, { email: user.email, name: user.name });

  const passwordHash = await hashPassword(input.newPassword);
  const fresh = await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    await revokeAllSessions(tx, user.id); // y compris celle-ci : elle est remplacée juste après (rotation)
    const created = await createSession(tx, { userId: user.id, client, activeOrganizationId: auth.session.activeOrganizationId });
    await recordActivity(tx, { action: "auth.password_changed", actorUserId: user.id, ip: client.ip });
    return created;
  });
  queueEmail(emailService.sendPasswordChanged(user.email, user.name));
  return fresh;
}

// ================================================================== sessions

export function listSessions(auth: AuthContext): Promise<SessionSummary[]> {
  return listActiveSessions(auth.user.id, auth.session.id);
}

export async function revokeSessionById(auth: AuthContext, sessionId: string, client: ClientInfo): Promise<{ current: boolean }> {
  const db = getDb();
  await revokeSession(db, auth.user.id, sessionId);
  await recordActivity(db, { action: "auth.session_revoked", actorUserId: auth.user.id, ip: client.ip, resourceType: "session", resourceId: sessionId });
  return { current: sessionId === auth.session.id };
}

/** « Déconnecter partout » : toutes les sessions, y compris la courante. */
export async function revokeEverySession(auth: AuthContext, client: ClientInfo): Promise<number> {
  const db = getDb();
  const count = await revokeAllSessions(db, auth.user.id);
  await recordActivity(db, { action: "auth.sessions_revoked_all", actorUserId: auth.user.id, ip: client.ip, metadata: { count } });
  return count;
}

// ================================================================== double authentification (TOTP)

/** Étape 1 : prépare un secret (pas encore actif) et le renvoie pour l'application d'authentification. Exige le mot de passe. */
export async function beginTwoFactorSetup(auth: AuthContext, password: string): Promise<{ secret: string; otpauthUri: string }> {
  const db = getDb();
  const user = await db.user.findUniqueOrThrow({ where: { id: auth.user.id } });
  if (!(await verifyPassword(user.passwordHash, password))) throw new AppError("INVALID_CREDENTIALS", "Le mot de passe est incorrect.", 403);
  if (user.twoFactorEnabled) throw new AppError("TWO_FACTOR_ALREADY_ENABLED", "La double authentification est déjà activée.", 409);

  const generated = generateTotpSecret(user.email);
  await db.user.update({ where: { id: user.id }, data: { twoFactorPendingEnc: generated.encrypted } });
  return { secret: generated.secret, otpauthUri: generated.otpauthUri };
}

/** Étape 2 : un premier code valide confirme que l'application est bien réglée. Renvoie les codes de secours, UNE seule fois. */
export async function enableTwoFactor(auth: AuthContext, code: string, client: ClientInfo, now = new Date()): Promise<{ backupCodes: string[] }> {
  const db = getDb();
  const user = await db.user.findUniqueOrThrow({ where: { id: auth.user.id } });
  if (user.twoFactorEnabled) throw new AppError("TWO_FACTOR_ALREADY_ENABLED", "La double authentification est déjà activée.", 409);
  if (!user.twoFactorPendingEnc) throw errors.invalidRequest("Commencez par demander un secret (étape 1).");

  const step = verifyTotpCode(user.twoFactorPendingEnc, code, { now: now.getTime() });
  if (step === null) throw errors.invalidCode();

  const backup = generateBackupCodes(user.id);
  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { twoFactorEnabled: true, twoFactorSecretEnc: user.twoFactorPendingEnc, twoFactorPendingEnc: null, twoFactorLastStep: step },
    });
    await tx.twoFactorBackupCode.deleteMany({ where: { userId: user.id } });
    await tx.twoFactorBackupCode.createMany({ data: backup.hashes.map((codeHash) => ({ userId: user.id, codeHash })) });
    // Un privilège de sécurité change : les autres sessions sont déconnectées.
    await revokeAllSessions(tx, user.id, { exceptSessionId: auth.session.id, now });
    await recordActivity(tx, { action: "auth.two_factor_enabled", actorUserId: user.id, ip: client.ip });
  });
  return { backupCodes: backup.plain };
}

/** Désactive la double authentification (mot de passe + un code). Impossible pour un SUPER_ADMIN. */
export async function disableTwoFactor(auth: AuthContext, input: { password: string; code: string }, client: ClientInfo, now = new Date()): Promise<void> {
  const db = getDb();
  const user = await db.user.findUniqueOrThrow({ where: { id: auth.user.id } });
  if (user.platformRole === "SUPER_ADMIN") throw new AppError("TWO_FACTOR_MANDATORY", "La double authentification est obligatoire pour ce compte.", 403);
  if (!user.twoFactorEnabled) throw new AppError("TWO_FACTOR_NOT_ENABLED", "La double authentification n'est pas activée.", 409);
  if (!(await verifyPassword(user.passwordHash, input.password))) throw new AppError("INVALID_CREDENTIALS", "Le mot de passe est incorrect.", 403);
  if (!(await acceptSecondFactor(db, user, input.code, now))) throw errors.invalidCode();

  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: false, twoFactorSecretEnc: null, twoFactorPendingEnc: null, twoFactorLastStep: null } });
    await tx.twoFactorBackupCode.deleteMany({ where: { userId: user.id } });
    await revokeAllSessions(tx, user.id, { exceptSessionId: auth.session.id, now });
    await recordActivity(tx, { action: "auth.two_factor_disabled", actorUserId: user.id, ip: client.ip });
  });
}

export { authenticateToken };
