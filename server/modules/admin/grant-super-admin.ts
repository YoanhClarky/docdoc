import { userInfo } from "node:os";

import type { Db } from "@/server/db/client";
import { normalizeEmail } from "@/server/lib/text";
import { revokeAllSessions } from "@/server/modules/auth/session.service";

/**
 * Attribution du rôle SUPER_ADMIN. Ce n'est PAS une route de l'API : aucune requête HTTP, aucun profil
 * modifiable, aucun rôle d'organisation ne peut mener à ce rôle. Elle se fait en ligne de commande, sur
 * le serveur, par quelqu'un qui y a accès (`npm run admin:grant-super-admin`).
 *
 * Conditions, pour qu'un compte privilégié ne soit jamais un compte faible :
 *  - le compte existe, est actif et son adresse e-mail est vérifiée ;
 *  - la double authentification est ACTIVÉE (le compte doit l'avoir configurée avant) ;
 * L'opération est écrite dans AdminAuditLog (immuable), avec le nom de la personne qui a lancé la commande,
 * et toutes les sessions du compte sont révoquées : il doit se reconnecter avec son second facteur.
 */
export class GrantSuperAdminError extends Error {
  constructor(
    readonly reason: "NOT_FOUND" | "NOT_ACTIVE" | "EMAIL_NOT_VERIFIED" | "TWO_FACTOR_REQUIRED" | "ALREADY_SUPER_ADMIN",
    message: string,
  ) {
    super(message);
    this.name = "GrantSuperAdminError";
  }
}

export interface GrantResult {
  userId: string;
  email: string;
  revokedSessions: number;
}

export async function grantSuperAdmin(db: Db, input: { email: string; performedBy?: string; now?: Date }): Promise<GrantResult> {
  const email = normalizeEmail(input.email);
  const now = input.now ?? new Date();
  const performedBy = input.performedBy ?? userInfo().username;

  const user = await db.user.findUnique({ where: { email } });
  if (!user) throw new GrantSuperAdminError("NOT_FOUND", `Aucun compte pour ${email}. La personne doit d'abord s'inscrire.`);
  if (user.platformRole === "SUPER_ADMIN") throw new GrantSuperAdminError("ALREADY_SUPER_ADMIN", `${email} est déjà SUPER_ADMIN.`);
  if (user.status !== "ACTIVE") throw new GrantSuperAdminError("NOT_ACTIVE", `Le compte ${email} est suspendu.`);
  if (!user.emailVerifiedAt) throw new GrantSuperAdminError("EMAIL_NOT_VERIFIED", `L'adresse e-mail de ${email} n'est pas vérifiée.`);
  if (!user.twoFactorEnabled) {
    throw new GrantSuperAdminError("TWO_FACTOR_REQUIRED", `${email} doit d'abord activer la double authentification (POST /api/v1/auth/2fa/setup puis /enable).`);
  }

  return db.$transaction(async (tx) => {
    // Une écriture conditionnelle : si le compte a changé entre la lecture et ici, rien n'est modifié.
    const updated = await tx.user.updateMany({
      where: { id: user.id, platformRole: "USER", status: "ACTIVE", twoFactorEnabled: true, emailVerifiedAt: { not: null } },
      data: { platformRole: "SUPER_ADMIN" },
    });
    if (updated.count !== 1) throw new GrantSuperAdminError("TWO_FACTOR_REQUIRED", `Le compte ${email} a changé pendant l'opération : recommencez.`);

    const revokedSessions = await revokeAllSessions(tx, user.id, { now });
    await tx.adminAuditLog.create({
      data: {
        adminUserId: user.id,
        action: "super_admin.granted",
        targetType: "user",
        targetId: user.id,
        metadata: { via: "cli", performedBy, revokedSessions },
      },
    });
    return { userId: user.id, email, revokedSessions };
  });
}
