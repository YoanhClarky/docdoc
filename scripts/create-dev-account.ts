/**
 * Crée (ou remet d'aplomb) un compte FICTIF pour essayer l'application en développement :
 *
 *   npm run dev:create-account
 *   npm run dev:create-account -- --email moi@exemple.fr --password "Un-mot-de-passe-1" --plan BUSINESS
 *
 * Le compte a une adresse déjà vérifiée, pas de double authentification, et une organisation dont il est le PROPRIÉTAIRE (OWNER :
 * l'administrateur du tenant ; offre Starter, ou celle donnée par --plan). Un SECOND utilisateur fictif, simple membre, est ajouté dans
 * la même organisation, pour essayer le partage de documents et les notifications (--no-member pour ne pas le créer). Rejouer la
 * commande remet les mots de passe, débloque les comptes et rétablit le rôle de propriétaire.
 *
 * Refuse de tourner en production, ou si la base n'est pas sur cette machine : un compte dont le mot de passe est écrit dans
 * un fichier public n'a rien à faire sur un vrai serveur.
 */
import { parseArgs } from "node:util";

try {
  process.loadEnvFile(".env");
} catch {
  // pas de .env : on garde l'environnement du processus
}

const DEFAULTS = {
  email: "camille.martin@exemple.fr",
  name: "Camille Martin",
  password: "Docdoc-Demo-2026!",
  organization: "Atelier Démo",
  plan: "STARTER",
  memberEmail: "alex.moreau@exemple.fr",
  memberName: "Alex Moreau",
  memberPassword: "Docdoc-Alex-2026!",
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      email: { type: "string", default: DEFAULTS.email },
      name: { type: "string", default: DEFAULTS.name },
      password: { type: "string", default: DEFAULTS.password },
      org: { type: "string", default: DEFAULTS.organization },
      plan: { type: "string", default: DEFAULTS.plan },
      "member-email": { type: "string", default: DEFAULTS.memberEmail },
      "member-name": { type: "string", default: DEFAULTS.memberName },
      "member-password": { type: "string", default: DEFAULTS.memberPassword },
      "no-member": { type: "boolean", default: false },
    },
  });

  const { getEnv } = await import("../server/config/env");
  const { getDb, closeDb } = await import("../server/db/client");
  const { hashPassword, assertAcceptablePassword } = await import("../server/lib/password");
  const { normalizeEmail, slugify } = await import("../server/lib/text");
  const { assignDefaultPlan } = await import("../server/modules/plans/subscription.service");
  const { recordActivity } = await import("../server/modules/audit/activity.service");

  try {
    const env = getEnv();
    const host = new URL(env.DATABASE_URL.replace(/^postgres(ql)?:/, "http:")).hostname;
    if (env.NODE_ENV === "production" || !["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
      throw new Error("Cette commande ne sert qu'en développement, avec une base locale. Elle refuse de tourner ici.");
    }
    if (!["STARTER", "BUSINESS", "PROFESSIONAL"].includes(values.plan)) throw new Error("--plan : STARTER, BUSINESS ou PROFESSIONAL.");

    const email = normalizeEmail(values.email);
    assertAcceptablePassword(values.password, { email, name: values.name });
    const passwordHash = await hashPassword(values.password);
    const now = new Date();
    const db = getDb();

    const user = await db.user.upsert({
      where: { email },
      create: { email, name: values.name, passwordHash, emailVerifiedAt: now, status: "ACTIVE" },
      update: { name: values.name, passwordHash, emailVerifiedAt: now, status: "ACTIVE", failedLoginCount: 0, lockedUntil: null },
    });

    let membership = await db.organizationMember.findFirst({ where: { userId: user.id }, include: { organization: true, role: true } });
    if (!membership) {
      const created = await db.$transaction(async (tx) => {
        const ownerRole = await tx.role.findUniqueOrThrow({ where: { key: "OWNER" } });
        const slug = `${slugify(values.org) || "organisation"}-${Math.random().toString(36).slice(2, 6)}`;
        const organization = await tx.organization.create({ data: { name: values.org, slug, contactEmail: email, createdById: user.id } });
        const member = await tx.organizationMember.create({ data: { organizationId: organization.id, userId: user.id, roleId: ownerRole.id }, include: { organization: true, role: true } });
        await assignDefaultPlan(tx, organization.id, now, { withoutEndDate: true }); // le compte fictif de développement ne doit pas expirer au bout d'un mois
        await recordActivity(tx, { action: "organization.created", organizationId: organization.id, actorUserId: user.id, resourceType: "organization", resourceId: organization.id });
        return member;
      });
      membership = created;
    }

    const organizationId = membership.organizationId;

    // Le compte est le propriétaire (OWNER) de l'organisation : on rétablit ce rôle s'il avait changé.
    if (membership.role.key !== "OWNER") {
      const ownerRole = await db.role.findUniqueOrThrow({ where: { key: "OWNER" } });
      await db.organizationMember.update({ where: { id: membership.id }, data: { roleId: ownerRole.id } });
    }

    let memberLine = "";
    if (!values["no-member"]) {
      const memberEmail = normalizeEmail(values["member-email"]);
      assertAcceptablePassword(values["member-password"], { email: memberEmail, name: values["member-name"] });
      const memberHash = await hashPassword(values["member-password"]);
      const member = await db.user.upsert({
        where: { email: memberEmail },
        create: { email: memberEmail, name: values["member-name"], passwordHash: memberHash, emailVerifiedAt: now, status: "ACTIVE" },
        update: { name: values["member-name"], passwordHash: memberHash, emailVerifiedAt: now, status: "ACTIVE", failedLoginCount: 0, lockedUntil: null },
      });
      const memberRole = await db.role.findUniqueOrThrow({ where: { key: "MEMBER" } });
      await db.organizationMember.upsert({
        where: { organizationId_userId: { organizationId, userId: member.id } },
        create: { organizationId, userId: member.id, roleId: memberRole.id },
        update: {},
      });
      memberLine = `
  second utilisateur (membre) : ${memberEmail} / ${values["member-password"]}`;
    }
    if (values.plan !== "STARTER") {
      const plan = await db.plan.findUniqueOrThrow({ where: { code: values.plan as "BUSINESS" | "PROFESSIONAL" } });
      await db.subscription.update({
        where: { organizationId },
        data: { planId: plan.id, status: "ACTIVE", endsAt: null, storageLimitBytes: plan.storageLimitBytes ?? BigInt(0), maxUsers: plan.maxUsers ?? 0, features: plan.features },
      });
    }

    console.log("Compte de développement prêt (fictif) :");
    console.log(`  adresse e-mail : ${email}`);
    console.log(`  mot de passe   : ${values.password}`);
    console.log(`  organisation   : ${membership.organization.name}, offre ${values.plan}, rôle : propriétaire (administrateur du tenant)${memberLine}`);
  } finally {
    await closeDb();
  }
}

main().catch((error: unknown) => {
  console.error("Échec :", error instanceof Error ? error.message.replace(/postgres(ql)?:\/\/\S+/g, "<adresse masquée>") : error);
  process.exitCode = 1;
});
