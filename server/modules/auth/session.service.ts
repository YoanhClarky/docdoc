import { getDb, type Db, type Tx } from "@/server/db/client";
import { randomToken, sha256 } from "@/server/lib/crypto";
import { errors } from "@/server/lib/errors";

/**
 * Sessions en base. Le cookie porte un jeton aléatoire de 256 bits ; la base ne garde que son
 * empreinte SHA-256. Voler la base ne donne donc aucune session utilisable.
 *
 * Durées : 30 jours au maximum, et 7 jours sans aucune activité. Une session se révoque à tout
 * moment (déconnexion, changement de mot de passe, suspension du compte).
 */
export const SESSION_ABSOLUTE_DAYS = 30;
export const SESSION_IDLE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
/** La date de dernière activité n'est réécrite que si elle a plus de 5 minutes : pas une écriture par requête. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  platformRole: "USER" | "SUPER_ADMIN";
  emailVerifiedAt: Date | null;
  twoFactorEnabled: boolean;
}

export interface AuthSession {
  id: string;
  expiresAt: Date;
  activeOrganizationId: string | null;
}

export interface AuthContext {
  user: SessionUser;
  session: AuthSession;
}

export interface SessionClient {
  ip: string | null;
  userAgent: string | null;
}

const clip = (value: string | null, max: number) => (value ? value.slice(0, max) : null);

/** Ouvre une session. Renvoie le jeton à mettre dans le cookie : c'est la seule fois qu'on le voit. */
export async function createSession(
  db: Db | Tx,
  input: { userId: string; client: SessionClient; activeOrganizationId?: string | null; now?: Date },
): Promise<{ token: string; session: AuthSession }> {
  const now = input.now ?? new Date();
  const token = randomToken();
  const row = await db.session.create({
    data: {
      userId: input.userId,
      tokenHash: sha256(token),
      expiresAt: new Date(now.getTime() + SESSION_ABSOLUTE_DAYS * DAY_MS),
      lastSeenAt: now,
      ipAddress: clip(input.client.ip, 64),
      userAgent: clip(input.client.userAgent, 255),
      activeOrganizationId: input.activeOrganizationId ?? null,
    },
  });
  return { token, session: { id: row.id, expiresAt: row.expiresAt, activeOrganizationId: row.activeOrganizationId } };
}

/**
 * Retrouve la session d'un jeton de cookie, ou null. Refuse une session révoquée, expirée, inactive
 * depuis trop longtemps, ou dont le compte est suspendu.
 */
export async function authenticateToken(token: string | undefined, now = new Date()): Promise<AuthContext | null> {
  if (!token || token.length > 200) return null;
  const db = getDb();
  const row = await db.session.findUnique({
    where: { tokenHash: sha256(token) },
    include: {
      user: { select: { id: true, email: true, name: true, platformRole: true, status: true, emailVerifiedAt: true, twoFactorEnabled: true } },
    },
  });
  if (!row || row.revokedAt) return null;
  if (row.expiresAt <= now) return null;
  if (now.getTime() - row.lastSeenAt.getTime() > SESSION_IDLE_DAYS * DAY_MS) return null;
  if (row.user.status !== "ACTIVE") return null;

  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db.session.update({ where: { id: row.id }, data: { lastSeenAt: now } });
  }

  const { id, email, name, platformRole, emailVerifiedAt, twoFactorEnabled } = row.user;
  return {
    user: { id, email, name, platformRole, emailVerifiedAt, twoFactorEnabled },
    session: { id: row.id, expiresAt: row.expiresAt, activeOrganizationId: row.activeOrganizationId },
  };
}

/** Révoque une session de CET utilisateur. Une session qui n'est pas la sienne donne la même réponse qu'une session inexistante. */
export async function revokeSession(db: Db | Tx, userId: string, sessionId: string, now = new Date()): Promise<void> {
  const result = await db.session.updateMany({ where: { id: sessionId, userId, revokedAt: null }, data: { revokedAt: now } });
  if (result.count === 0) throw errors.notFound();
}

/** Révoque toutes les sessions d'un utilisateur, sauf éventuellement une. Renvoie leur nombre. */
export async function revokeAllSessions(db: Db | Tx, userId: string, options: { exceptSessionId?: string; now?: Date } = {}): Promise<number> {
  const result = await db.session.updateMany({
    where: { userId, revokedAt: null, ...(options.exceptSessionId ? { id: { not: options.exceptSessionId } } : {}) },
    data: { revokedAt: options.now ?? new Date() },
  });
  return result.count;
}

export interface SessionSummary {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

/** Les sessions actives d'un utilisateur (jamais leur jeton ni son empreinte). */
export async function listActiveSessions(userId: string, currentSessionId: string, now = new Date()): Promise<SessionSummary[]> {
  const rows = await getDb().session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: now }, lastSeenAt: { gt: new Date(now.getTime() - SESSION_IDLE_DAYS * DAY_MS) } },
    orderBy: { lastSeenAt: "desc" },
    select: { id: true, createdAt: true, lastSeenAt: true, expiresAt: true, ipAddress: true, userAgent: true },
  });
  return rows.map((row) => ({ ...row, current: row.id === currentSessionId }));
}

/** Fixe l'organisation active de la session. L'appelant a DÉJÀ vérifié l'appartenance de l'utilisateur à cette organisation. */
export async function setActiveOrganization(db: Db | Tx, sessionId: string, organizationId: string | null): Promise<void> {
  await db.session.update({ where: { id: sessionId }, data: { activeOrganizationId: organizationId } });
}

/** Supprime les sessions et défis expirés depuis longtemps (à lancer périodiquement). Renvoie le nombre de lignes supprimées. */
export async function purgeExpiredAuthData(now = new Date()): Promise<number> {
  const db = getDb();
  const cutoff = new Date(now.getTime() - 30 * DAY_MS);
  const [sessions, codes, challenges] = await Promise.all([
    db.session.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } }),
    db.oneTimeCode.deleteMany({ where: { expiresAt: { lt: cutoff } } }),
    db.twoFactorChallenge.deleteMany({ where: { expiresAt: { lt: cutoff } } }),
  ]);
  return sessions.count + codes.count + challenges.count;
}
