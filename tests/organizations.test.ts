import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { PERMISSIONS, ROLES, ROLE_KEYS } from "@/server/config/permissions";
import { addMonths } from "@/server/lib/dates";
import { createSession } from "@/server/modules/auth/session.service";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { PASSWORD, addMember, createOrg, createUser, freshState, grantPlan, memberIdOf, shutdown, uniqueEmail } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (id: string, rest = "") => `/api/v1/organizations/${id}${rest}`;

describe("création d'une organisation", () => {
  it("fait du créateur le OWNER, attribue Starter, ouvre le stockage et rend l'organisation active", async () => {
    const user = await createUser();
    const response = await user.client.post("/api/v1/organizations", { name: "Société Générale & Fils" });

    expect(response.status).toBe(201);
    const created = response.body.data.organization;
    expect(created).toMatchObject({ name: "Société Générale & Fils", slug: "societe-generale-et-fils", contactEmail: user.email, status: "ACTIVE", role: "OWNER" });

    const db = testDb();
    const member = await db.organizationMember.findFirstOrThrow({ where: { organizationId: created.id }, include: { role: true } });
    expect(member).toMatchObject({ userId: user.id });
    expect(member.role.key).toBe("OWNER");

    const subscription = await db.subscription.findUniqueOrThrow({ where: { organizationId: created.id }, include: { plan: true } });
    expect(subscription.plan.code).toBe("STARTER");
    expect(subscription.status).toBe("ACTIVE");
    expect(subscription.storageLimitBytes).toBe(BigInt(100 * 1024 * 1024)); // Starter : 100 Mo
    expect(subscription.maxUsers).toBe(2);
    expect([...subscription.features].sort()).toEqual(["BASIC_SHARING", "TEMPORARY_LINKS"]);
    expect(subscription.assignedById).toBeNull();
    // Le forfait par défaut se termine un mois après la création de l'organisation.
    expect(subscription.endsAt).not.toBeNull();
    expect(subscription.endsAt!.getTime()).toBe(addMonths(subscription.startsAt, 1).getTime());
    const days = (subscription.endsAt!.getTime() - subscription.startsAt.getTime()) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(28);
    expect(days).toBeLessThanOrEqual(31);

    expect(await db.storageUsage.findUniqueOrThrow({ where: { organizationId: created.id } })).toMatchObject({ usedBytes: BigInt(0), reservedBytes: BigInt(0) });
    const history = await db.subscriptionHistory.findMany({ where: { organizationId: created.id } });
    expect(history).toHaveLength(1);
    expect(history[0]!.previous).toBeNull();
    expect(history[0]!.changedById).toBeNull();
    expect(history[0]!.next).toMatchObject({ plan: "STARTER", endsAt: subscription.endsAt!.toISOString() }); // la date de fin est dans l'historique

    const session = await db.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.activeOrganizationId).toBe(created.id);
    expect(await db.activityLog.count({ where: { organizationId: created.id, action: "organization.created", actorUserId: user.id } })).toBe(1);
  });

  it("crée tout ou rien : jamais une organisation sans propriétaire ni abonnement", async () => {
    const user = await createUser();
    // On fait échouer volontairement l'attribution de l'abonnement (une contrainte que rien ne peut satisfaire) :
    // la transaction entière doit être annulée, organisation et propriétaire compris.
    await testDb().$executeRawUnsafe(`ALTER TABLE "Subscription" ADD CONSTRAINT "test_force_failure" CHECK ("maxUsers" < 0)`);
    try {
      const response = await user.client.post("/api/v1/organizations", { name: "Condamnée" });
      expect(response.status).toBe(500);
    } finally {
      await testDb().$executeRawUnsafe(`ALTER TABLE "Subscription" DROP CONSTRAINT "test_force_failure"`);
    }
    expect(await testDb().organization.count()).toBe(0);
    expect(await testDb().organizationMember.count()).toBe(0);
    expect(await testDb().storageUsage.count()).toBe(0);
  });

  it("donne un identifiant lisible unique : un homonyme reçoit un suffixe", async () => {
    const first = await createUser();
    const second = await createUser();
    const a = await first.client.post("/api/v1/organizations", { name: "Mon équipe" });
    const b = await second.client.post("/api/v1/organizations", { name: "Mon équipe" });
    expect(a.body.data.organization.slug).toBe("mon-equipe");
    expect(b.body.data.organization.slug).toMatch(/^mon-equipe-[a-z0-9]{3,5}$/);
    expect(b.body.data.organization.slug).not.toBe(a.body.data.organization.slug);
  });

  it("utilise « organisation » quand le nom ne donne aucun caractère latin", async () => {
    const user = await createUser();
    const response = await user.client.post("/api/v1/organizations", { name: "日本語の会社" });
    expect(response.status).toBe(201);
    expect(response.body.data.organization.slug).toBe("organisation");
  });

  it("valide les données et refuse les propriétés qu'un client n'a pas à envoyer", async () => {
    const user = await createUser();
    expect((await user.client.post("/api/v1/organizations", {})).status).toBe(422);
    expect((await user.client.post("/api/v1/organizations", { name: "A" })).status).toBe(422);
    expect((await user.client.post("/api/v1/organizations", { name: "x".repeat(121) })).status).toBe(422);
    expect((await user.client.post("/api/v1/organizations", { name: "Équipe", contactEmail: "pas-un-email" })).status).toBe(422);
    for (const extra of [{ role: "OWNER" }, { plan: "ENTERPRISE" }, { storageLimit: 1 }, { ownerId: user.id }, { slug: "choisi" }, { status: "ACTIVE" }, { permissions: ["*"] }, { tenantId: "x" }]) {
      expect((await user.client.post("/api/v1/organizations", { name: "Équipe", ...extra })).status, JSON.stringify(extra)).toBe(422);
    }
    expect(await testDb().organization.count()).toBe(0);
  });

  it("refuse (403) une session dont l'adresse e-mail n'est pas vérifiée", async () => {
    const email = uniqueEmail();
    const anonymous = new ApiClient("198.51.100.150");
    await anonymous.post("/api/v1/auth/register", { email, password: PASSWORD, name: "Camille Martin" });
    const user = await testDb().user.findUniqueOrThrow({ where: { email } });
    const { token } = await createSession(testDb(), { userId: user.id, client: { ip: "198.51.100.150", userAgent: "test" } }); // une session qu'un bug ou une migration aurait laissée
    anonymous.sessionToken = token;

    const response = await anonymous.post("/api/v1/organizations", { name: "Mon équipe" });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("EMAIL_NOT_VERIFIED");
    expect(await testDb().organization.count()).toBe(0);
  });

  it("limite à 5 organisations dont on est propriétaire, même avec des créations simultanées", async () => {
    const user = await createUser();
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => user.client.clone(`198.51.100.${160 + index}`).post("/api/v1/organizations", { name: `Équipe ${index}` })));
    expect(results.filter((result) => result.status === 201)).toHaveLength(5);
    expect(results.filter((result) => result.status === 403).every((result) => result.body.error.code === "ORGANIZATION_LIMIT_REACHED")).toBe(true);
    expect(await testDb().organizationMember.count({ where: { userId: user.id, role: { key: "OWNER" } } })).toBe(5);
  });
});

describe("lecture et modification", () => {
  it("liste et détaille les organisations dont on est membre, avec son rôle", async () => {
    const user = await createUser();
    const first = await createOrg(user, "Première");
    const second = await createOrg(user, "Seconde");
    const list = await user.client.get("/api/v1/organizations");
    expect(list.body.data.organizations.map((entry: { id: string }) => entry.id)).toEqual([first, second]);
    const detail = await user.client.get(org(second));
    expect(detail.status).toBe(200);
    expect(detail.body.data.organization).toMatchObject({ id: second, name: "Seconde", role: "OWNER" });
    expect(JSON.stringify(detail.body)).not.toMatch(/subscription|storageLimit|passwordHash/);
  });

  it("n'autorise la modification qu'au propriétaire, et ne change jamais l'identifiant lisible", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner, "Nom d'origine");
    await grantPlan(orgId, "BUSINESS");
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");

    for (const outsider of [admin, member]) expect((await outsider.client.patch(org(orgId), { name: "Détournée" })).status).toBe(403);

    const renamed = await owner.client.patch(org(orgId), { name: "Nouveau nom", contactEmail: "contact@exemple.fr", settings: { langue: "fr", rappels: true, seuil: 3 } });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.organization).toMatchObject({ name: "Nouveau nom", slug: "nom-d-origine", contactEmail: "contact@exemple.fr", settings: { langue: "fr", rappels: true, seuil: 3 } });
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "organization.updated" } })).toBe(1);
  });

  it("valide les modifications", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    expect((await owner.client.patch(org(orgId), {})).status).toBe(422);
    expect((await owner.client.patch(org(orgId), { settings: { "mauvais nom": 1 } })).status).toBe(422);
    expect((await owner.client.patch(org(orgId), { settings: { cle: { imbrique: true } } })).status).toBe(422);
    expect((await owner.client.patch(org(orgId), { settings: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, i])) })).status).toBe(422);
  });

  it("laisse lire mais pas modifier une organisation suspendue", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await testDb().organization.update({ where: { id: orgId }, data: { status: "SUSPENDED" } });

    expect((await owner.client.get(org(orgId))).body.data.organization.status).toBe("SUSPENDED");
    const update = await owner.client.patch(org(orgId), { name: "Autre nom" });
    expect(update.status).toBe(403);
    expect(update.body.error.code).toBe("ORGANIZATION_SUSPENDED");
    expect((await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" })).body.error.code).toBe("ORGANIZATION_SUSPENDED");
    expect((await owner.client.post(org(orgId, "/switch"))).body.error.code).toBe("ORGANIZATION_SUSPENDED");
  });
});

describe("organisation active", () => {
  it("se choisit parmi les organisations dont on est membre et apparaît dans /auth/me", async () => {
    const user = await createUser();
    const first = await createOrg(user, "Première");
    const second = await createOrg(user, "Seconde");
    expect((await user.client.get("/api/v1/auth/me")).body.data.activeOrganizationId).toBe(second); // la dernière créée

    const switched = await user.client.post(org(first, "/switch"));
    expect(switched.status).toBe(200);
    expect(switched.body.data.organization.id).toBe(first);
    expect((await user.client.get("/api/v1/auth/me")).body.data.activeOrganizationId).toBe(first);
    expect(await testDb().activityLog.count({ where: { action: "organization.switched", actorUserId: user.id } })).toBe(1);
  });

  it("est propre à chaque session : changer ici ne change pas l'autre appareil", async () => {
    const user = await createUser();
    const first = await createOrg(user, "Première");
    await createOrg(user, "Seconde");
    const other = new ApiClient("198.51.100.170");
    await other.post("/api/v1/auth/login", { email: user.email, password: user.password });
    await user.client.post(org(first, "/switch"));
    expect((await other.get("/api/v1/auth/me")).body.data.activeOrganizationId).toBe(first); // ouverte sur la plus ancienne
    expect((await user.client.get("/api/v1/auth/me")).body.data.activeOrganizationId).toBe(first);
  });
});

describe("rôles et permissions", () => {
  it("la base contient exactement les rôles et permissions de la configuration", async () => {
    const db = testDb();
    expect((await db.permission.findMany()).map((permission) => permission.key).sort()).toEqual(Object.keys(PERMISSIONS).sort());
    for (const key of ROLE_KEYS) {
      const role = await db.role.findUniqueOrThrow({ where: { key }, include: { permissions: { include: { permission: true } } } });
      expect(role.permissions.map((link) => link.permission.key).sort(), key).toEqual([...ROLES[key].permissions].sort());
      expect(role.isSystem).toBe(true);
    }
  });

  it("le OWNER a toutes les permissions, l'ADMIN une partie, le MEMBER le minimum", () => {
    expect(ROLES.OWNER.permissions).toHaveLength(Object.keys(PERMISSIONS).length);
    expect(ROLES.ADMIN.permissions.length).toBeLessThan(ROLES.OWNER.permissions.length);
    expect(ROLES.MEMBER.permissions).toEqual(["organization.read", "members.read", "documents.read", "documents.upload", "documents.download"]);
    // le membre ne gère pas les documents des autres, n'archive pas, ne touche pas aux dossiers
    for (const permission of ["documents.manage", "documents.archive", "folders.manage"] as const) expect(ROLES.MEMBER.permissions).not.toContain(permission);
    // modifier l'organisation et les rôles n'est jamais à l'ADMIN ; il CONSULTE l'abonnement (offre, limites, historique), comme le propriétaire
    for (const permission of ["organization.update", "members.update_role"] as const) expect(ROLES.ADMIN.permissions).not.toContain(permission);
    expect(ROLES.ADMIN.permissions).toContain("subscription.read");
    expect(ROLES.MEMBER.permissions).not.toContain("subscription.read");
  });

  async function team() {
    const owner = await createUser({ name: "Olivia Owner" });
    const orgId = await createOrg(owner);
    await grantPlan(orgId, "PROFESSIONAL");
    const admin = await addMember(owner, orgId, "ADMIN", { name: "Alex Admin" });
    const admin2 = await addMember(owner, orgId, "ADMIN", { name: "Alix Admin" });
    const member = await addMember(owner, orgId, "MEMBER", { name: "Marie Membre" });
    return { owner, admin, admin2, member, orgId };
  }

  it("un MEMBER lit l'organisation et les membres (sans leurs e-mails) mais ne gère rien", async () => {
    const { member, orgId, owner } = await team();
    expect((await member.client.get(org(orgId))).status).toBe(200);
    const members = await member.client.get(org(orgId, "/members"));
    expect(members.status).toBe(200);
    expect(members.body.data.members).toHaveLength(4);
    expect(members.body.data.members.every((entry: { email: string | null }) => entry.email === null)).toBe(true);

    const targetId = await memberIdOf(orgId, owner.id);
    for (const [method, path, body] of [
      ["PATCH", org(orgId), { name: "Autre nom" }],
      ["GET", org(orgId, "/invitations"), undefined],
      ["POST", org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" }],
      ["PATCH", org(orgId, `/members/${targetId}`), { role: "MEMBER" }],
      ["DELETE", org(orgId, `/members/${targetId}`), undefined],
      ["GET", org(orgId, "/subscription"), undefined],
    ] as const) {
      const response = await member.client.call(method, path, { body });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    }
  });

  it("l'OWNER et l'ADMIN voient les adresses e-mail des membres", async () => {
    const { owner, admin, orgId } = await team();
    for (const viewer of [owner, admin]) {
      const members = (await viewer.client.get(org(orgId, "/members"))).body.data.members as Array<{ email: string | null }>;
      expect(members.every((entry) => typeof entry.email === "string")).toBe(true);
    }
  });

  it("un ADMIN peut retirer un MEMBER mais pas un autre ADMIN, ni changer des rôles", async () => {
    const { admin, admin2, member, orgId } = await team();
    expect((await admin.client.delete(org(orgId, `/members/${await memberIdOf(orgId, admin2.id)}`))).status).toBe(403);
    expect((await admin.client.patch(org(orgId, `/members/${await memberIdOf(orgId, member.id)}`), { role: "ADMIN" })).status).toBe(403);
    expect((await admin.client.delete(org(orgId, `/members/${await memberIdOf(orgId, member.id)}`))).status).toBe(200);
    expect((await member.client.get(org(orgId))).status).toBe(404);
  });

  it("le OWNER change le rôle d'un membre dans les deux sens et l'historique le note", async () => {
    const { owner, member, orgId } = await team();
    const memberId = await memberIdOf(orgId, member.id);
    const promoted = await owner.client.patch(org(orgId, `/members/${memberId}`), { role: "ADMIN" });
    expect(promoted.status).toBe(200);
    expect(promoted.body.data.member.role).toBe("ADMIN");
    expect((await member.client.get(org(orgId, "/invitations"))).status).toBe(200); // ses droits ont changé tout de suite

    expect((await owner.client.patch(org(orgId, `/members/${memberId}`), { role: "MEMBER" })).status).toBe(200);
    expect((await member.client.get(org(orgId, "/invitations"))).status).toBe(403);

    const logs = await testDb().activityLog.findMany({ where: { organizationId: orgId, action: "member.role_changed" }, orderBy: { createdAt: "asc" } });
    expect(logs.map((log) => log.metadata)).toEqual([{ from: "MEMBER", to: "ADMIN" }, { from: "ADMIN", to: "MEMBER" }]);
    expect((await owner.client.patch(org(orgId, `/members/${memberId}`), { role: "MEMBER" })).status).toBe(200); // déjà MEMBER : sans effet
  });

  it("protège le propriétaire : ni rôle modifié, ni retiré, et personne ne se retire soi-même", async () => {
    const { owner, admin, orgId } = await team();
    const ownerMemberId = await memberIdOf(orgId, owner.id);

    const demote = await owner.client.patch(org(orgId, `/members/${ownerMemberId}`), { role: "MEMBER" });
    expect(demote.status).toBe(409);
    expect(demote.body.error.code).toBe("LAST_OWNER");
    expect((await admin.client.delete(org(orgId, `/members/${ownerMemberId}`))).status).toBe(409);
    expect((await owner.client.delete(org(orgId, `/members/${ownerMemberId}`))).status).toBe(403); // pas soi-même
    expect(await testDb().organizationMember.count({ where: { organizationId: orgId, role: { key: "OWNER" } } })).toBe(1);
  });

  it("répond 404 pour un membre inexistant ou un identifiant mal formé", async () => {
    const { owner, orgId } = await team();
    const missing = await owner.client.delete(org(orgId, "/members/00000000-0000-4000-8000-0000000000aa"));
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("MEMBER_NOT_FOUND");
    expect((await owner.client.delete(org(orgId, "/members/pas-un-uuid"))).status).toBe(422);
  });

  it("note le retrait d'un membre dans l'historique", async () => {
    const { owner, member, orgId } = await team();
    await owner.client.delete(org(orgId, `/members/${await memberIdOf(orgId, member.id)}`));
    expect(await testDb().activityLog.count({ where: { organizationId: orgId, action: "member.removed", actorUserId: owner.id } })).toBe(1);
  });
});
