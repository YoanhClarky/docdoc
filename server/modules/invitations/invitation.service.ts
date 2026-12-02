import { appOrigin, getEnv } from "@/server/config/env";
import { getDb } from "@/server/db/client";
import { randomToken, sha256 } from "@/server/lib/crypto";
import { AppError, errors } from "@/server/lib/errors";
import { maskEmail } from "@/server/lib/text";
import { recordActivity } from "@/server/modules/audit/activity.service";
import type { AuthContext } from "@/server/modules/auth/session.service";
import { emailService } from "@/server/modules/email/email.service";
import { assertOrganizationActive, requirePermission, type Membership } from "@/server/modules/permissions/authorization.service";
import { assertSeatAvailable, countSeatsUsed, getEntitlements, subscriptionInactive } from "@/server/modules/plans/entitlements.service";
import type { OrganizationView } from "@/server/modules/organizations/organization.service";

/**
 * Invitations par e-mail (§7). Ce qui fait la sécurité :
 *  - le jeton (256 bits aléatoires) n'existe que dans l'e-mail ; la base n'en garde que l'empreinte ;
 *  - une invitation est liée à UNE adresse et à UNE organisation, et ne sert qu'une fois ;
 *  - elle ne peut accorder que ADMIN ou MEMBER, jamais OWNER ni un rôle de plateforme ;
 *  - une invitation en attente occupe une place, comptée sous verrou : on ne dépasse jamais l'offre,
 *    même avec des invitations simultanées ;
 *  - la route d'acceptation répond pareil pour un jeton inconnu, pour un jeton destiné à une autre
 *    adresse et pour un jeton déjà utilisé.
 */
const DAY_MS = 86_400_000;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_SENDS = 5;

export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export interface InvitationView {
  id: string;
  email: string;
  role: string;
  /** Le statut réel : une invitation en attente dont la date est passée est EXPIRED. */
  status: InvitationStatus;
  expiresAt: Date;
  createdAt: Date;
  lastSentAt: Date;
  sendCount: number;
  invitedBy: string | null;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

const effectiveStatus = (status: InvitationStatus, expiresAt: Date, now: Date): InvitationStatus => (status === "PENDING" && expiresAt <= now ? "EXPIRED" : status);

const selectInvitation = {
  id: true,
  email: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  lastSentAt: true,
  sendCount: true,
  acceptedAt: true,
  revokedAt: true,
  role: { select: { key: true } },
} as const;

type InvitationRow = {
  id: string;
  email: string;
  status: InvitationStatus;
  expiresAt: Date;
  createdAt: Date;
  lastSentAt: Date;
  sendCount: number;
  acceptedAt: Date | null;
  revokedAt: Date | null;
  role: { key: string };
};

function toView(row: InvitationRow, invitedBy: string | null, now: Date): InvitationView {
  return {
    id: row.id,
    email: row.email,
    role: row.role.key,
    status: effectiveStatus(row.status, row.expiresAt, now),
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    lastSentAt: row.lastSentAt,
    sendCount: row.sendCount,
    invitedBy,
    acceptedAt: row.acceptedAt,
    revokedAt: row.revokedAt,
  };
}

const invitationLink = (token: string) => `${appOrigin()}/invitations/accept?token=${encodeURIComponent(token)}`;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}

/** Verrouille la ligne de l'organisation jusqu'à la fin de la transaction : le comptage des places qui suit ne peut pas être doublé par une requête simultanée. */
async function lockOrganization(tx: { $queryRaw: ReturnType<typeof getDb>["$queryRaw"] }, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR UPDATE`;
}

/** Un ADMIN n'invite et ne gère que des MEMBER ; seul un OWNER invite des ADMIN. */
function assertMayManageRole(membership: Membership, roleKey: string): void {
  if (roleKey === "ADMIN" && membership.roleKey !== "OWNER") throw errors.forbidden();
}

export async function createInvitation(
  membership: Membership,
  input: { email: string; role: "ADMIN" | "MEMBER" },
  inviterName: string,
  now = new Date(),
): Promise<InvitationView> {
  await requirePermission(membership, "members.invite");
  assertOrganizationActive(membership);
  assertMayManageRole(membership, input.role);

  const db = getDb();
  const role = await db.role.findUniqueOrThrow({ where: { key: input.role } });
  const token = randomToken();

  let created: InvitationRow;
  try {
    created = await db.$transaction(async (tx) => {
      await lockOrganization(tx, membership.organizationId);

      const entitlements = await getEntitlements(membership.organizationId, tx, now);
      if (!entitlements.isActive) throw subscriptionInactive();

      const alreadyMember = await tx.organizationMember.findFirst({ where: { organizationId: membership.organizationId, user: { email: input.email } }, select: { id: true } });
      if (alreadyMember) throw new AppError("ALREADY_MEMBER", "Cette personne fait déjà partie de l'organisation.", 409);

      // Une invitation en attente mais expirée ne bloque pas une nouvelle : on la marque expirée.
      await tx.organizationInvitation.updateMany({
        where: { organizationId: membership.organizationId, email: input.email, status: "PENDING", expiresAt: { lte: now } },
        data: { status: "EXPIRED" },
      });
      const pending = await tx.organizationInvitation.findFirst({ where: { organizationId: membership.organizationId, email: input.email, status: "PENDING" }, select: { id: true } });
      if (pending) throw new AppError("INVITATION_ALREADY_PENDING", "Une invitation est déjà en attente pour cette adresse.", 409);

      assertSeatAvailable(entitlements, await countSeatsUsed(membership.organizationId, tx, now));

      const invitation = await tx.organizationInvitation.create({
        data: {
          organizationId: membership.organizationId,
          email: input.email,
          roleId: role.id,
          tokenHash: sha256(token),
          expiresAt: new Date(now.getTime() + getEnv().INVITATION_TTL_DAYS * DAY_MS),
          invitedById: membership.userId,
        },
        select: selectInvitation,
      });
      await recordActivity(tx, {
        action: "invitation.sent",
        organizationId: membership.organizationId,
        actorUserId: membership.userId,
        resourceType: "invitation",
        resourceId: invitation.id,
        metadata: { role: input.role, invitee: maskEmail(input.email) },
      });
      return invitation as InvitationRow;
    });
  } catch (error) {
    // Garde-fou de la base (index unique partiel) si deux invitations pour la même adresse arrivent exactement ensemble.
    if (isUniqueViolation(error)) throw new AppError("INVITATION_ALREADY_PENDING", "Une invitation est déjà en attente pour cette adresse.", 409);
    throw error;
  }

  // L'e-mail part après la transaction : si l'envoi échoue, l'invitation existe et peut être renvoyée.
  void emailService.sendInvitation(input.email, {
    inviterName,
    organizationName: membership.organization.name,
    roleLabel: input.role === "ADMIN" ? "Administrateur" : "Membre",
    link: invitationLink(token),
    expiresInDays: getEnv().INVITATION_TTL_DAYS,
  });
  return toView(created, inviterName, now);
}

export async function listInvitations(membership: Membership, filter: { status?: InvitationStatus } = {}, now = new Date()): Promise<InvitationView[]> {
  await requirePermission(membership, "invitations.read");
  const rows = await getDb().organizationInvitation.findMany({
    where: { organizationId: membership.organizationId }, // toujours filtré par organisation
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { ...selectInvitation, invitedById: true },
  });
  const inviterIds = [...new Set(rows.map((row) => row.invitedById).filter((id): id is string => id !== null))];
  const inviters = new Map((await getDb().user.findMany({ where: { id: { in: inviterIds } }, select: { id: true, name: true } })).map((user) => [user.id, user.name]));
  return rows
    .map((row) => toView(row as InvitationRow, row.invitedById ? (inviters.get(row.invitedById) ?? null) : null, now))
    .filter((view) => !filter.status || view.status === filter.status);
}

/** Renvoie une invitation : un NOUVEAU jeton (l'ancien lien ne marche plus) et une nouvelle échéance. Au plus un renvoi par minute, 5 envois au total. */
export async function resendInvitation(membership: Membership, invitationId: string, inviterName: string, now = new Date()): Promise<InvitationView> {
  await requirePermission(membership, "invitations.manage");
  assertOrganizationActive(membership);

  const db = getDb();
  const token = randomToken();
  const { view, email } = await db.$transaction(async (tx) => {
    await lockOrganization(tx, membership.organizationId);

    const invitation = await tx.organizationInvitation.findFirst({ where: { id: invitationId, organizationId: membership.organizationId }, select: selectInvitation });
    if (!invitation) throw errors.notFound();
    assertMayManageRole(membership, invitation.role.key);
    const status = effectiveStatus(invitation.status as InvitationStatus, invitation.expiresAt, now);
    if (status !== "PENDING" && status !== "EXPIRED") throw new AppError("INVALID_INVITATION", "Cette invitation ne peut plus être renvoyée.", 409);

    const waited = (now.getTime() - invitation.lastSentAt.getTime()) / 1000;
    if (waited < RESEND_COOLDOWN_SECONDS) throw errors.rateLimited(Math.ceil(RESEND_COOLDOWN_SECONDS - waited));
    if (invitation.sendCount >= MAX_SENDS) throw new AppError("RATE_LIMIT_EXCEEDED", "Cette invitation a déjà été envoyée plusieurs fois. Révoquez-la et créez-en une nouvelle.", 429, { retryAfterSeconds: 3600 });

    const entitlements = await getEntitlements(membership.organizationId, tx, now);
    if (!entitlements.isActive) throw subscriptionInactive();
    // Une invitation expirée n'occupait plus de place : la renvoyer en demande une de nouveau.
    assertSeatAvailable(entitlements, await countSeatsUsed(membership.organizationId, tx, now, { excludeInvitationId: invitation.id }));

    const updated = await tx.organizationInvitation.update({
      where: { id: invitation.id },
      data: { tokenHash: sha256(token), status: "PENDING", expiresAt: new Date(now.getTime() + getEnv().INVITATION_TTL_DAYS * DAY_MS), lastSentAt: now, sendCount: { increment: 1 } },
      select: selectInvitation,
    });
    await recordActivity(tx, { action: "invitation.resent", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "invitation", resourceId: invitation.id });
    return { view: toView(updated as InvitationRow, inviterName, now), email: updated.email };
  });

  void emailService.sendInvitation(email, {
    inviterName,
    organizationName: membership.organization.name,
    roleLabel: view.role === "ADMIN" ? "Administrateur" : "Membre",
    link: invitationLink(token),
    expiresInDays: getEnv().INVITATION_TTL_DAYS,
  });
  return view;
}

export async function revokeInvitation(membership: Membership, invitationId: string, now = new Date()): Promise<void> {
  await requirePermission(membership, "invitations.manage");
  assertOrganizationActive(membership);

  const db = getDb();
  const invitation = await db.organizationInvitation.findFirst({ where: { id: invitationId, organizationId: membership.organizationId }, select: { id: true, status: true, expiresAt: true, role: { select: { key: true } } } });
  if (!invitation) throw errors.notFound();
  assertMayManageRole(membership, invitation.role.key);
  if (effectiveStatus(invitation.status as InvitationStatus, invitation.expiresAt, now) !== "PENDING") {
    throw new AppError("INVALID_INVITATION", "Seule une invitation en attente peut être révoquée.", 409);
  }

  await db.$transaction(async (tx) => {
    const revoked = await tx.organizationInvitation.updateMany({
      where: { id: invitation.id, organizationId: membership.organizationId, status: "PENDING" },
      data: { status: "REVOKED", revokedAt: now, revokedById: membership.userId },
    });
    if (revoked.count !== 1) throw new AppError("INVALID_INVITATION", "Seule une invitation en attente peut être révoquée.", 409);
    await recordActivity(tx, { action: "invitation.revoked", organizationId: membership.organizationId, actorUserId: membership.userId, resourceType: "invitation", resourceId: invitation.id });
  });
}

/**
 * Accepte une invitation. L'utilisateur est connecté et son adresse est vérifiée. Le jeton doit
 * exister, viser SON adresse, être en attente et non expiré. Sinon : toujours la même erreur
 * (INVALID_INVITATION), pour qu'on ne puisse pas deviner ce qui existe.
 */
export async function acceptInvitation(auth: AuthContext, token: string, now = new Date()): Promise<OrganizationView> {
  const db = getDb();
  const invitation = await db.organizationInvitation.findUnique({
    where: { tokenHash: sha256(token) },
    select: {
      id: true,
      email: true,
      status: true,
      expiresAt: true,
      invitedById: true,
      organizationId: true,
      role: { select: { id: true, key: true } },
      organization: { select: { id: true, name: true, slug: true, contactEmail: true, status: true, settings: true, createdAt: true } },
    },
  });
  if (!invitation || invitation.email !== auth.user.email) throw errors.invalidInvitation();

  if (invitation.status === "PENDING" && invitation.expiresAt <= now) {
    await db.organizationInvitation.updateMany({ where: { id: invitation.id, status: "PENDING" }, data: { status: "EXPIRED" } });
    throw new AppError("INVITATION_EXPIRED", "Cette invitation a expiré. Demandez-en une nouvelle.", 410);
  }
  if (invitation.status !== "PENDING") throw errors.invalidInvitation();
  if (invitation.organization.status !== "ACTIVE") throw new AppError("ORGANIZATION_SUSPENDED", "Cette organisation est suspendue.", 403);

  await db.$transaction(async (tx) => {
    await lockOrganization(tx, invitation.organizationId);

    const entitlements = await getEntitlements(invitation.organizationId, tx, now);
    if (!entitlements.isActive) throw subscriptionInactive();

    const already = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: invitation.organizationId, userId: auth.user.id } }, select: { id: true } });
    if (already) throw new AppError("ALREADY_MEMBER", "Vous faites déjà partie de cette organisation.", 409);

    // Cette invitation occupait déjà sa place : il faut seulement que les membres actuels n'aient pas rempli l'offre entre-temps.
    const members = await tx.organizationMember.count({ where: { organizationId: invitation.organizationId } });
    if (members >= entitlements.maxUsers) {
      throw new AppError("SUBSCRIPTION_LIMIT_REACHED", "Le nombre maximal d'utilisateurs de cette organisation est atteint.", 403, { details: { limit: entitlements.maxUsers, members } });
    }

    // Usage unique : seule la première requête qui arrive ici fait passer l'invitation de PENDING à ACCEPTED.
    const claimed = await tx.organizationInvitation.updateMany({
      where: { id: invitation.id, status: "PENDING" },
      data: { status: "ACCEPTED", acceptedAt: now, acceptedById: auth.user.id },
    });
    if (claimed.count !== 1) throw errors.invalidInvitation();

    await tx.organizationMember.create({ data: { organizationId: invitation.organizationId, userId: auth.user.id, roleId: invitation.role.id } });
    if (!auth.session.activeOrganizationId) {
      await tx.session.update({ where: { id: auth.session.id }, data: { activeOrganizationId: invitation.organizationId } });
    }
    await recordActivity(tx, { action: "invitation.accepted", organizationId: invitation.organizationId, actorUserId: auth.user.id, resourceType: "invitation", resourceId: invitation.id, metadata: { role: invitation.role.key } });
  });

  if (invitation.invitedById) {
    const inviter = await db.user.findUnique({ where: { id: invitation.invitedById }, select: { email: true } });
    if (inviter) void emailService.sendInvitationAccepted(inviter.email, { inviteeName: auth.user.name, organizationName: invitation.organization.name });
  }
  return { ...invitation.organization, role: invitation.role.key };
}
