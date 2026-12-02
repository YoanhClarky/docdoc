import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { GIB, MIB, addMember, createOrg, createUser, freshState, shutdown, uniqueEmail, uploadDocument, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const admin = (path = "") => `/api/v1/admin${path}`;
const orgPath = (orgId: string, suffix = "") => admin(`/organizations/${orgId}${suffix}`);

/** Un SUPER_ADMIN : un compte ordinaire à qui l'on donne le rôle en base (comme le fait la commande du serveur) et la double authentification. */
async function createSuperAdmin(options: { twoFactor?: boolean } = {}): Promise<TestUser> {
  const user = await createUser({ name: "Super Admin" });
  await testDb().user.update({ where: { id: user.id }, data: { platformRole: "SUPER_ADMIN", twoFactorEnabled: options.twoFactor ?? true } });
  return user;
}

async function setup() {
  const sa = await createSuperAdmin();
  const owner = await createUser({ name: "Camille Martin" });
  const orgId = await createOrg(owner, "Atelier Lumière");
  return { sa, owner, orgId };
}

const auditActions = async () => (await testDb().adminAuditLog.findMany({ orderBy: { createdAt: "asc" } })).map((entry) => entry.action);

describe("accès réservé au SUPER_ADMIN", () => {
  it("un utilisateur ordinaire, même propriétaire de l'organisation, reçoit 403 sur toutes les routes d'administration, et un anonyme 401", async () => {
    const { owner, orgId } = await setup();
    const anonymous = new ApiClient("198.51.100.201");
    const calls: Array<[string, string, Record<string, unknown> | undefined]> = [
      ["GET", admin("/dashboard"), undefined],
      ["GET", admin("/organizations"), undefined],
      ["GET", orgPath(orgId), undefined],
      ["PATCH", orgPath(orgId, "/status"), { status: "SUSPENDED" }],
      ["POST", orgPath(orgId, "/subscription"), { planCode: "ENTERPRISE", storageLimitBytes: 1, maxUsers: 999 }],
      ["PATCH", orgPath(orgId, "/subscription"), { status: "ACTIVE" }],
      ["GET", orgPath(orgId, "/subscription-history"), undefined],
      ["POST", orgPath(orgId, "/seat-packs"), { packCode: "SEATS_20" }],
      ["DELETE", orgPath(orgId, `/seat-packs/${crypto.randomUUID()}`), undefined],
      ["PUT", orgPath(orgId, "/archive"), { tierCode: "ARCHIVE_500MB" }],
      ["GET", admin("/users"), undefined],
      ["GET", admin("/audit-logs"), undefined],
    ];
    for (const [method, path, body] of calls) {
      const asOwner = await owner.client.call(method, path, { body });
      expect(asOwner.status, `${method} ${path} (propriétaire)`).toBe(403);
      const asAnonymous = await anonymous.call(method, path, { body });
      expect(asAnonymous.status, `${method} ${path} (anonyme)`).toBe(401);
    }
    // Rien n'a changé, et rien n'a été écrit dans le journal.
    expect((await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).maxUsers).toBe(2);
    expect(await testDb().adminAuditLog.count()).toBe(0);
  });

  it("un SUPER_ADMIN sans double authentification est refusé (elle est obligatoire)", async () => {
    const { orgId } = await setup();
    const weak = await createSuperAdmin({ twoFactor: false });
    const response = await weak.client.get(orgPath(orgId));
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("TWO_FACTOR_MANDATORY");
  });

  it("le rôle est relu en base à chaque requête : retirer le rôle coupe l'accès tout de suite", async () => {
    const { sa } = await setup();
    expect((await sa.client.get(admin("/dashboard"))).status).toBe(200);
    await testDb().user.update({ where: { id: sa.id }, data: { platformRole: "USER" } });
    expect((await sa.client.get(admin("/dashboard"))).status).toBe(403);
  });

  it("un organisation owner ne peut pas s'attribuer une offre par la route de son organisation (aucune route ne le permet)", async () => {
    const { owner, orgId } = await setup();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect((await owner.client.call(method, `/api/v1/organizations/${orgId}/subscription`, { body: { planCode: "ENTERPRISE" } })).status).toBe(405);
    }
  });
});

describe("tableau de bord, liste et détail", () => {
  it("le tableau de bord compte organisations, comptes, documents, stockage et répartition des offres", async () => {
    const { sa, owner, orgId } = await setup();
    await createUser({ name: "Autre" });
    await uploadDocument(owner, orgId, { size: 4 * MIB, contentType: "application/octet-stream" });
    const response = await sa.client.get(admin("/dashboard"));
    expect(response.status).toBe(200);
    const dashboard = response.body.data.dashboard;
    expect(dashboard.organizations).toEqual({ total: 1, active: 1, suspended: 0 });
    expect(dashboard.users).toMatchObject({ total: 3, superAdmins: 1 });
    expect(dashboard.documents).toEqual({ available: 1, archived: 0 });
    expect(dashboard.storage.usedBytes).toBe(4 * MIB);
    expect(dashboard.plans).toEqual([
      { code: "STARTER", name: "Starter", organizations: 1 },
      { code: "BUSINESS", name: "Business", organizations: 0 },
      { code: "PROFESSIONAL", name: "Professional", organizations: 0 },
      { code: "ENTERPRISE", name: "Enterprise", organizations: 0 },
    ]);
  });

  it("la liste cherche, filtre, pagine, et montre le propriétaire, l'offre, les places et le stockage, jamais un nom de document", async () => {
    const { sa, owner, orgId } = await setup();
    await uploadDocument(owner, orgId, { name: "document-ultra-confidentiel.pdf", size: 1000 });
    const second = await createUser({ name: "Bea Laurent" });
    const secondOrg = await createOrg(second, "Boulangerie Soleil");
    await testDb().subscription.update({ where: { organizationId: secondOrg }, data: { planId: (await testDb().plan.findUniqueOrThrow({ where: { code: "BUSINESS" } })).id } });
    await testDb().organization.update({ where: { id: secondOrg }, data: { status: "SUSPENDED" } });

    const all = await sa.client.get(admin("/organizations"));
    expect(all.status).toBe(200);
    expect(all.body.meta).toEqual({ page: 1, pageSize: 25, total: 2, totalPages: 1 });
    const lumiere = all.body.data.organizations.find((row: { name: string }) => row.name === "Atelier Lumière");
    expect(lumiere).toMatchObject({ owner: { name: "Camille Martin", email: owner.email.toLowerCase() }, members: 1, plan: { code: "STARTER", name: "Starter" }, subscriptionStatus: "ACTIVE", maxUsers: 2, storageUsedBytes: 1000, storageLimitBytes: 100 * MIB, hasArchive: false, status: "ACTIVE" });
    expect(JSON.stringify(all.body)).not.toMatch(/document-ultra-confidentiel|tenants\/|storageKey/);

    const names = async (query: string) => (await sa.client.get(admin(`/organizations?${query}`))).body.data.organizations.map((row: { name: string }) => row.name);
    expect(await names("q=boulangerie")).toEqual(["Boulangerie Soleil"]);
    expect(await names(`q=${encodeURIComponent(owner.email.toLowerCase())}`)).toEqual(["Atelier Lumière"]); // par adresse de contact
    expect(await names("plan=BUSINESS")).toEqual(["Boulangerie Soleil"]);
    expect(await names("status=SUSPENDED")).toEqual(["Boulangerie Soleil"]);
    expect(await names("q=%25")).toEqual([]); // « % » est un caractère ordinaire
    expect((await sa.client.get(admin("/organizations?pageSize=1&page=2"))).body.meta).toEqual({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
    for (const bad of ["page=0", "pageSize=101", "plan=GRATUIT", "status=DELETED", "sort=name", "q=" + "x".repeat(101)]) {
      expect((await sa.client.get(admin(`/organizations?${bad}`))).status, bad).toBe(422);
    }
  });

  it("le détail donne l'abonnement, les lots, l'archive, l'usage et les compteurs ; une organisation inconnue donne 404", async () => {
    const { sa, owner, orgId } = await setup();
    await uploadDocument(owner, orgId, { name: "prive.pdf", size: 2000 });
    const response = await sa.client.get(orgPath(orgId));
    expect(response.status).toBe(200);
    const detail = response.body.data.organization;
    expect(detail.organization).toMatchObject({ id: orgId, name: "Atelier Lumière", status: "ACTIVE" });
    expect(detail.owners).toEqual([{ name: "Camille Martin", email: owner.email.toLowerCase() }]);
    expect(detail.counts).toEqual({ members: 1, pendingInvitations: 0, documents: 1, archivedDocuments: 0 });
    expect(detail.usage).toEqual({ usedBytes: 2000, reservedBytes: 0, archiveUsedBytes: 0 });
    expect(detail.subscription).toMatchObject({ plan: { code: "STARTER" }, status: "ACTIVE", storageLimitBytes: 100 * MIB, maxUsers: 2 });
    // Starter, attribué à la création, se termine un mois plus tard.
    const startsAt = Date.parse(detail.subscription.startsAt);
    expect(Date.parse(detail.subscription.endsAt)).toBeGreaterThanOrEqual(startsAt + 28 * 86_400_000);
    expect(Date.parse(detail.subscription.endsAt)).toBeLessThanOrEqual(startsAt + 31 * 86_400_000);
    expect(detail.effective).toMatchObject({ maxUsers: 2, extraSeats: 0, archiveActive: false });
    expect(detail.seatPacks).toEqual([]);
    expect(detail.archive).toBeNull();
    expect(JSON.stringify(response.body)).not.toMatch(/prive\.pdf|tenants\/|storageKey|passwordHash/);
    expect((await sa.client.get(orgPath(crypto.randomUUID()))).status).toBe(404);
    expect((await sa.client.get(orgPath("pas-un-uuid"))).status).toBe(422);
  });
});

describe("attribuer une offre", () => {
  it("copie les limites de l'offre, garde l'historique et le journal d'audit, et l'organisation le voit", async () => {
    const { sa, owner, orgId } = await setup();
    const response = await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "BUSINESS", reason: "Virement reçu le 2 décembre", notes: "Contact : Camille" });
    expect(response.status).toBe(201);
    expect(response.body.data.organization.subscription).toMatchObject({ plan: { code: "BUSINESS" }, status: "ACTIVE", storageLimitBytes: 20 * GIB, maxUsers: 5, adminNotes: "Contact : Camille" });

    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.body.data.subscription).toMatchObject({ plan: { code: "BUSINESS", name: "Business" }, maxUsers: 5, storageLimitBytes: 20 * GIB });
    expect(JSON.stringify(view.body)).not.toMatch(/Contact : Camille|Virement/); // les notes internes ne sont jamais montrées à l'organisation

    const history = (await testDb().subscriptionHistory.findMany({ where: { organizationId: orgId, kind: "PLAN" }, orderBy: { createdAt: "asc" } })).map((row) => row);
    expect(history).toHaveLength(2); // l'attribution automatique de Starter, puis la nôtre
    expect(history[1]).toMatchObject({ changedById: sa.id, reason: "Virement reçu le 2 décembre" });
    expect(history[1]!.previous).toMatchObject({ plan: "STARTER", maxUsers: 2 });
    expect(history[1]!.next).toMatchObject({ plan: "BUSINESS", maxUsers: 5 });

    const audit = await testDb().adminAuditLog.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ adminUserId: sa.id, action: "subscription.assigned", targetType: "organization", targetId: orgId, ipAddress: sa.client.ip });
    expect(audit[0]!.metadata).toMatchObject({ from: "STARTER", to: "BUSINESS", maxUsers: 5, reason: "Virement reçu le 2 décembre" });
    expect(JSON.stringify(audit)).not.toMatch(/passwordHash|token|secret/i);
  });

  it("une rétrogradation ne supprime rien : les documents restent, les nouveaux envois sont bloqués", async () => {
    const { sa, owner, orgId } = await setup();
    await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "BUSINESS" });
    const document = await uploadDocument(owner, orgId, { size: 80 * MIB, contentType: "application/octet-stream" });
    const down = await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "STARTER" });
    expect(down.status).toBe(201);

    const blocked = await owner.client.post(`/api/v1/organizations/${orgId}/documents/upload/initiate`, { name: "x.bin", size: 30 * MIB, contentType: "application/octet-stream" });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("STORAGE_QUOTA_EXCEEDED");
    expect((await owner.client.get(`/api/v1/organizations/${orgId}/documents/${document.id}`)).status).toBe(200);
    expect((await owner.client.get(`/api/v1/organizations/${orgId}/documents/${document.id}/download`)).status).toBe(200);
  });

  it("Enterprise se fixe organisation par organisation : limites obligatoires, puis respectées, avec une date de fin", async () => {
    const { sa, owner, orgId } = await setup();
    const missing = await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "ENTERPRISE" });
    expect(missing.status).toBe(422);
    expect(missing.body.error.details[0].message).toMatch(/Obligatoire/);
    expect(await testDb().adminAuditLog.count()).toBe(0); // l'échec n'a laissé aucune trace d'une modification
    expect((await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).maxUsers).toBe(2);

    const future = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const ok = await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "ENTERPRISE", storageLimitBytes: 500 * GIB, maxUsers: 120, features: ["BASIC_SHARING", "TEAM_MANAGEMENT"], endsAt: future });
    expect(ok.status).toBe(201);
    expect(ok.body.data.organization.subscription).toMatchObject({ plan: { code: "ENTERPRISE" }, storageLimitBytes: 500 * GIB, maxUsers: 120, features: ["BASIC_SHARING", "TEAM_MANAGEMENT"], customLimits: { storageLimitBytes: 500 * GIB, maxUsers: 120 } });
    expect((await owner.client.get(`/api/v1/organizations/${orgId}/subscription`)).body.data.subscription).toMatchObject({ maxUsers: 120, storageLimitBytes: 500 * GIB });
  });

  it("une limite personnalisée peut s'ajouter à une offre ordinaire ; une date de fin passée met l'abonnement en « expiré »", async () => {
    const { sa, owner, orgId } = await setup();
    await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "BUSINESS", maxUsers: 9, storageLimitBytes: 50 * GIB });
    expect((await owner.client.get(`/api/v1/organizations/${orgId}/subscription`)).body.data.subscription).toMatchObject({ maxUsers: 9, storageLimitBytes: 50 * GIB });

    await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "BUSINESS", endsAt: new Date(Date.now() - 1000).toISOString() });
    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.body.data.subscription.status).toBe("EXPIRED");
    const refused = await owner.client.post(`/api/v1/organizations/${orgId}/documents/upload/initiate`, { name: "x.bin", size: 10, contentType: "application/octet-stream" });
    expect(refused.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    // Une nouvelle attribution sans personnalisation efface la précédente.
    await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "BUSINESS" });
    expect((await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).customLimits).toBeNull();
  });

  it("refuse les offres inconnues, les valeurs absurdes et toute propriété non prévue", async () => {
    const { sa, orgId } = await setup();
    const url = orgPath(orgId, "/subscription");
    for (const body of [
      {},
      { planCode: "GRATUIT" },
      { planCode: "BUSINESS", maxUsers: 0 },
      { planCode: "BUSINESS", maxUsers: 1.5 },
      { planCode: "BUSINESS", maxUsers: 100_001 },
      { planCode: "BUSINESS", storageLimitBytes: -1 },
      { planCode: "BUSINESS", storageLimitBytes: "beaucoup" },
      { planCode: "BUSINESS", features: ["TOUT"] },
      { planCode: "BUSINESS", endsAt: "demain" },
      { planCode: "BUSINESS", notes: "x".repeat(1001) },
      { planCode: "BUSINESS", reason: "x".repeat(301) },
      { planCode: "BUSINESS", status: "ACTIVE" },
      { planCode: "BUSINESS", organizationId: orgId },
    ]) {
      expect((await sa.client.post(url, body)).status, JSON.stringify(body).slice(0, 60)).toBe(422);
    }
    expect((await sa.client.post(orgPath(crypto.randomUUID(), "/subscription"), { planCode: "BUSINESS" })).status).toBe(404);
    expect(await testDb().adminAuditLog.count()).toBe(0);
  });
});

describe("modifier l'abonnement", () => {
  it("suspendre coupe les droits, réactiver les rend, annuler les retire ; chaque changement est tracé", async () => {
    const { sa, owner, orgId } = await setup();
    const initiate = () => owner.client.post(`/api/v1/organizations/${orgId}/documents/upload/initiate`, { name: "a.bin", size: 10, contentType: "application/octet-stream" });
    expect((await initiate()).status).toBe(201);

    expect((await sa.client.patch(orgPath(orgId, "/subscription"), { status: "SUSPENDED", reason: "Impayé" })).status).toBe(200);
    expect((await initiate()).body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    expect((await sa.client.patch(orgPath(orgId, "/subscription"), { status: "ACTIVE" })).status).toBe(200);
    expect((await initiate()).status).toBe(201);
    expect((await sa.client.patch(orgPath(orgId, "/subscription"), { status: "CANCELLED" })).body.data.organization.subscription.status).toBe("CANCELLED");

    expect(await auditActions()).toEqual(["subscription.updated", "subscription.updated", "subscription.updated"]);
    const history = await sa.client.get(orgPath(orgId, "/subscription-history"));
    expect(history.status).toBe(200);
    expect(history.body.data.history[0]).toMatchObject({ kind: "PLAN", changedBy: "Super Admin", next: { status: "CANCELLED" }, previous: { status: "ACTIVE" } });
    expect(history.body.data.history.length).toBeGreaterThanOrEqual(4);
  });

  it("modifie la date de fin et les limites, retire la date avec null, et refuse une modification vide", async () => {
    const { sa, orgId } = await setup();
    const future = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const withEnd = await sa.client.patch(orgPath(orgId, "/subscription"), { endsAt: future, maxUsers: 4, storageLimitBytes: 5 * GIB });
    expect(withEnd.body.data.organization.subscription).toMatchObject({ endsAt: future, maxUsers: 4, storageLimitBytes: 5 * GIB });
    const without = await sa.client.patch(orgPath(orgId, "/subscription"), { endsAt: null });
    expect(without.body.data.organization.subscription.endsAt).toBeNull();
    expect(without.body.data.organization.subscription.maxUsers).toBe(4); // le reste ne bouge pas
    expect((await sa.client.patch(orgPath(orgId, "/subscription"), {})).status).toBe(422);
    expect((await sa.client.patch(orgPath(orgId, "/subscription"), { reason: "rien d'autre" })).status).toBe(422);
    expect((await sa.client.patch(orgPath(orgId, "/subscription"), { status: "EXPIRED" })).status).toBe(422);
  });
});

describe("lots d'utilisateurs et archive", () => {
  it("un lot ajoute des places, l'annuler les retire ; chaque geste est tracé", async () => {
    const { sa, owner, orgId } = await setup();
    const invite = () => owner.client.post(`/api/v1/organizations/${orgId}/invitations`, { email: uniqueEmail("nouveau"), role: "MEMBER" });
    expect((await invite()).status).toBe(201); // Starter : 2 places, 1 membre + 1 invitation
    expect((await invite()).status).toBe(403);

    const added = await sa.client.post(orgPath(orgId, "/seat-packs"), { packCode: "SEATS_5", notes: "Lot de 5" });
    expect(added.status).toBe(201);
    expect(added.body.data.organization.effective).toMatchObject({ maxUsers: 7, extraSeats: 5 });
    expect(added.body.data.organization.seatPacks[0]).toMatchObject({ packCode: "SEATS_5", seats: 5, price: 5000, status: "ACTIVE" });
    expect((await invite()).status).toBe(201);

    const grantId = added.body.data.organization.seatPacks[0].id as string;
    const removed = await sa.client.delete(orgPath(orgId, `/seat-packs/${grantId}`));
    expect(removed.status).toBe(200);
    expect(removed.body.data.organization.effective.extraSeats).toBe(0);
    expect((await invite()).status).toBe(403);
    expect((await sa.client.delete(orgPath(orgId, `/seat-packs/${grantId}`))).status).toBe(404); // déjà annulé
    expect(await auditActions()).toEqual(["seat_pack.granted", "seat_pack.cancelled"]);
    expect(await testDb().subscriptionHistory.count({ where: { organizationId: orgId, kind: "SEATS" } })).toBe(2);
  });

  it("le lot d'une autre organisation ne s'annule pas par la mauvaise organisation ; un code de lot inconnu est refusé", async () => {
    const { sa, orgId } = await setup();
    const other = await createUser();
    const otherOrg = await createOrg(other, "Autre");
    const granted = await sa.client.post(orgPath(otherOrg, "/seat-packs"), { packCode: "SEATS_20" });
    const grantId = granted.body.data.organization.seatPacks[0].id as string;
    expect((await sa.client.delete(orgPath(orgId, `/seat-packs/${grantId}`))).status).toBe(404);
    expect((await testDb().seatPackGrant.findUniqueOrThrow({ where: { id: grantId } })).status).toBe("ACTIVE");
    for (const body of [{}, { packCode: "SEATS_7" }, { packCode: "SEATS_5", seats: 100 }, { packCode: "SEATS_5", price: 1 }]) {
      expect((await sa.client.post(orgPath(orgId, "/seat-packs"), body)).status, JSON.stringify(body)).toBe(422);
    }
  });

  it("l'archive s'attribue par palier ou par taille libre, se suspend, et exige l'un des deux", async () => {
    const { sa, owner, orgId } = await setup();
    const document = await uploadDocument(owner, orgId, { size: 5 * MIB, contentType: "application/octet-stream" });
    const archive = () => owner.client.post(`/api/v1/organizations/${orgId}/documents/${document.id}/archive`);
    expect((await archive()).body.error.code).toBe("ARCHIVE_NOT_AVAILABLE");

    const tier = await sa.client.put(orgPath(orgId, "/archive"), { tierCode: "ARCHIVE_500MB" });
    expect(tier.status).toBe(200);
    expect(tier.body.data.organization.archive).toMatchObject({ tierCode: "ARCHIVE_500MB", status: "ACTIVE", storageLimitBytes: 500 * MIB });
    expect((await archive()).status).toBe(200);

    const suspended = await sa.client.put(orgPath(orgId, "/archive"), { storageLimitBytes: 2 * GIB, status: "SUSPENDED" });
    expect(suspended.body.data.organization.archive).toMatchObject({ tierCode: null, storageLimitBytes: 2 * GIB, status: "SUSPENDED" });
    expect((await owner.client.get(`/api/v1/organizations/${orgId}/documents/${document.id}/download`)).status).toBe(200); // l'archivé reste téléchargeable
    expect((await sa.client.put(orgPath(orgId, "/archive"), {})).status).toBe(422);
    expect((await sa.client.put(orgPath(orgId, "/archive"), { tierCode: "ARCHIVE_1GO" })).status).toBe(422);
    expect(await auditActions()).toEqual(["archive.set", "archive.set"]);
  });
});

describe("statut d'une organisation", () => {
  it("suspendre bloque l'organisation, réactiver la rend ; l'état identique est refusé ; tout est tracé", async () => {
    const { sa, owner, orgId } = await setup();
    const upload = () => owner.client.post(`/api/v1/organizations/${orgId}/documents/upload/initiate`, { name: "a.bin", size: 10, contentType: "application/octet-stream" });
    expect((await upload()).status).toBe(201);

    expect((await sa.client.patch(orgPath(orgId, "/status"), { status: "SUSPENDED", reason: "Abus signalé" })).status).toBe(200);
    expect((await upload()).body.error.code).toBe("ORGANIZATION_SUSPENDED");
    expect((await sa.client.patch(orgPath(orgId, "/status"), { status: "SUSPENDED" })).status).toBe(409);
    expect((await sa.client.get(admin("/organizations?status=SUSPENDED"))).body.meta.total).toBe(1);

    expect((await sa.client.patch(orgPath(orgId, "/status"), { status: "ACTIVE" })).status).toBe(200);
    expect((await upload()).status).toBe(201);
    expect(await auditActions()).toEqual(["organization.status_changed", "organization.status_changed"]);
    for (const body of [{}, { status: "DELETED" }, { status: "ACTIVE", extra: 1 }]) expect((await sa.client.patch(orgPath(orgId, "/status"), body)).status).toBe(422);
  });
});

describe("comptes et journal d'audit", () => {
  it("la liste des comptes cherche et pagine, sans jamais montrer de secret", async () => {
    const { sa } = await setup();
    await createUser({ name: "Bea Laurent", email: "bea.laurent@exemple.fr" });
    const all = await sa.client.get(admin("/users"));
    expect(all.status).toBe(200);
    expect(all.body.meta.total).toBe(3);
    expect(all.body.data.users[0]).toEqual(expect.objectContaining({ id: expect.any(String), name: expect.any(String), email: expect.any(String), platformRole: expect.any(String), twoFactorEnabled: expect.any(Boolean), emailVerified: true, organizations: expect.any(Number) }));
    expect(JSON.stringify(all.body)).not.toMatch(/passwordHash|twoFactorSecret|tokenHash|codeHash/);
    expect((await sa.client.get(admin("/users?q=laurent"))).body.data.users.map((user: { name: string }) => user.name)).toEqual(["Bea Laurent"]);
    expect((await sa.client.get(admin("/users?pageSize=1&page=3"))).body.meta).toMatchObject({ page: 3, totalPages: 3 });
    expect((await sa.client.get(admin("/users?page=0"))).status).toBe(422);
  });

  it("le journal d'audit liste les actions avec l'administrateur et l'organisation, filtre par action et pagine", async () => {
    const { sa, orgId } = await setup();
    await sa.client.post(orgPath(orgId, "/subscription"), { planCode: "BUSINESS", reason: "Paiement" });
    await sa.client.post(orgPath(orgId, "/seat-packs"), { packCode: "SEATS_5" });
    await sa.client.patch(orgPath(orgId, "/status"), { status: "SUSPENDED" });

    const all = await sa.client.get(admin("/audit-logs"));
    expect(all.status).toBe(200);
    expect(all.body.meta).toMatchObject({ total: 3, totalPages: 1 });
    expect(all.body.data.logs.map((log: { action: string }) => log.action)).toEqual(["organization.status_changed", "seat_pack.granted", "subscription.assigned"]); // du plus récent au plus ancien
    expect(all.body.data.logs[0]).toMatchObject({ admin: { id: sa.id, name: "Super Admin" }, targetType: "organization", targetId: orgId, organizationName: "Atelier Lumière" });
    expect((await sa.client.get(admin("/audit-logs?action=seat_pack.granted"))).body.meta.total).toBe(1);
    expect((await sa.client.get(admin("/audit-logs?pageSize=2&page=2"))).body.data.logs).toHaveLength(1);
    expect((await sa.client.get(admin("/audit-logs?x=1"))).status).toBe(422);
  });

  it("le journal est immuable : la base refuse de le modifier ou de le vider", async () => {
    const { sa, orgId } = await setup();
    await sa.client.post(orgPath(orgId, "/seat-packs"), { packCode: "SEATS_5" });
    const entry = await testDb().adminAuditLog.findFirstOrThrow();
    await expect(testDb().adminAuditLog.update({ where: { id: entry.id }, data: { action: "efface" } })).rejects.toThrow();
    await expect(testDb().adminAuditLog.delete({ where: { id: entry.id } })).rejects.toThrow();
  });
});

describe("l'administration n'ouvre pas les documents", () => {
  it("aucune route d'administration ne donne un nom, une clé ou le contenu d'un document", async () => {
    const { sa, owner, orgId } = await setup();
    await grantTeam(owner, orgId);
    await uploadDocument(owner, orgId, { name: "bilan-secret-2026.pdf" });
    const payloads = await Promise.all([sa.client.get(admin("/dashboard")), sa.client.get(admin("/organizations")), sa.client.get(orgPath(orgId)), sa.client.get(admin("/users")), sa.client.get(admin("/audit-logs"))]);
    for (const payload of payloads) expect(JSON.stringify(payload.body)).not.toMatch(/bilan-secret|tenants\/|storageKey|s3\.test/);
    expect((await sa.client.get(`/api/v1/organizations/${orgId}/documents`)).status).toBe(404); // le rôle de plateforme n'ouvre aucune organisation
  });
});

async function grantTeam(owner: TestUser, orgId: string): Promise<void> {
  await testDb().subscription.update({ where: { organizationId: orgId }, data: { maxUsers: 5 } });
  await addMember(owner, orgId, "MEMBER");
}
