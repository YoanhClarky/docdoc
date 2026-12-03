import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { ARCHIVE_TIERS, CURRENCY, FEATURES, PLANS, PLAN_CONFIG_VERSION, SEAT_PACKS, isFeature } from "@/server/config/plans";
import { seedReferenceData } from "@/server/db/seed-reference";
import { assertFeature, assertSeatAvailable, getEntitlements, hasFeature } from "@/server/modules/plans/entitlements.service";
import { cancelSeatPack, setArchiveSubscription } from "@/server/modules/plans/subscription.service";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantArchive, grantPlan, grantSeats, shutdown, uniqueEmail } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe("offres officielles", () => {
  it("la configuration reprend exactement le cahier des charges", () => {
    expect(PLANS.STARTER).toMatchObject({ price: 3_000, storageLimitBytes: 100 * MIB, maxUsers: 2, features: ["BASIC_SHARING", "TEMPORARY_LINKS"] });
    expect(PLANS.BUSINESS).toMatchObject({ price: 15_000, storageLimitBytes: 20 * GIB, maxUsers: 5 });
    expect(PLANS.BUSINESS.features).toEqual(expect.arrayContaining(["PROTECTED_SHARING", "ACTIVITY_HISTORY"]));
    expect(PLANS.PROFESSIONAL).toMatchObject({ price: 50_000, storageLimitBytes: 100 * GIB, maxUsers: 15 });
    expect(PLANS.PROFESSIONAL.features).toEqual(expect.arrayContaining(["ADVANCED_ACCESS_CONTROL", "STATISTICS"]));
    expect(PLANS.ENTERPRISE).toMatchObject({ price: null, storageLimitBytes: null, maxUsers: null });
    expect(PLANS.ENTERPRISE.features).toContain("TEAM_MANAGEMENT");
  });

  it("les lots d'utilisateurs et l'archive reprennent le plan commercial, en francs CFA", () => {
    expect(CURRENCY).toBe("XOF");
    expect(SEAT_PACKS.SEATS_5).toMatchObject({ seats: 5, price: 5_000 });
    expect(SEAT_PACKS.SEATS_20).toMatchObject({ seats: 20, price: 18_000 });
    expect(SEAT_PACKS.SEATS_20.price / SEAT_PACKS.SEATS_20.seats).toBeLessThan(SEAT_PACKS.SEATS_5.price / SEAT_PACKS.SEATS_5.seats); // le gros lot est moins cher par utilisateur
    expect(ARCHIVE_TIERS.ARCHIVE_500MB).toMatchObject({ storageLimitBytes: 500 * MIB, price: null }); // les autres paliers et les prix ne sont pas encore décidés
  });

  it("chaque offre inclut celle du dessous (pas de fonctionnalité qui disparaît en montant)", () => {
    const order = ["STARTER", "BUSINESS", "PROFESSIONAL", "ENTERPRISE"] as const;
    for (let i = 1; i < order.length; i++) {
      for (const feature of PLANS[order[i - 1]!].features) expect(PLANS[order[i]!].features, `${order[i]} perd ${feature}`).toContain(feature);
      const previous = PLANS[order[i - 1]!];
      const current = PLANS[order[i]!];
      if (previous.maxUsers !== null && current.maxUsers !== null) expect(current.maxUsers).toBeGreaterThan(previous.maxUsers);
      if (previous.storageLimitBytes !== null && current.storageLimitBytes !== null) expect(current.storageLimitBytes).toBeGreaterThan(previous.storageLimitBytes);
    }
  });

  it("toutes les fonctionnalités des offres existent dans la liste centrale", () => {
    for (const plan of Object.values(PLANS)) for (const feature of plan.features) expect(isFeature(feature)).toBe(true);
    expect(isFeature("INVENTE")).toBe(false);
    expect(FEATURES).toHaveLength(8);
    expect(PLANS.STARTER.features).not.toContain("EXTERNAL_SHARING"); // le partage entre organisations commence à Business
    for (const code of ["BUSINESS", "PROFESSIONAL", "ENTERPRISE"] as const) expect(PLANS[code].features, code).toContain("EXTERNAL_SHARING");
  });

  it("la base contient les quatre offres, avec la version de configuration", async () => {
    const plans = await testDb().plan.findMany({ orderBy: { code: "asc" } });
    expect(plans.map((plan) => plan.code).sort()).toEqual(["BUSINESS", "ENTERPRISE", "PROFESSIONAL", "STARTER"]);
    for (const plan of plans) expect(plan.configVersion).toBe(PLAN_CONFIG_VERSION);
    const starter = await testDb().plan.findUniqueOrThrow({ where: { code: "STARTER" } });
    expect(starter).toMatchObject({ storageLimitBytes: BigInt(100 * MIB), price: 3_000, currency: "XOF", maxUsers: 2 });
    expect((await testDb().plan.findUniqueOrThrow({ where: { code: "ENTERPRISE" } })).price).toBeNull();
  });

  it("le seed se rejoue sans rien dupliquer ni toucher aux abonnements existants", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantPlan(orgId, "BUSINESS");
    const before = { plans: await testDb().plan.count(), roles: await testDb().role.count(), permissions: await testDb().permission.count(), links: await testDb().rolePermission.count() };
    await seedReferenceData(testDb());
    await seedReferenceData(testDb());
    expect({ plans: await testDb().plan.count(), roles: await testDb().role.count(), permissions: await testDb().permission.count(), links: await testDb().rolePermission.count() }).toEqual(before);
    expect((await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId }, include: { plan: true } })).plan.code).toBe("BUSINESS");
  });
});

describe("GET /plans", () => {
  it("est public, ordonné du moins cher au plus cher, avec les lots d'utilisateurs et l'archive, et ne montre que ce qui s'affiche", async () => {
    const response = await new ApiClient("198.51.100.220").get("/api/v1/plans");
    expect(response.status).toBe(200);
    const { plans, seatPacks, archiveTiers, billingPeriod } = response.body.data;
    expect(plans.map((plan: { code: string }) => plan.code)).toEqual(["STARTER", "BUSINESS", "PROFESSIONAL", "ENTERPRISE"]);
    expect(plans[0]).toEqual({ code: "STARTER", name: "Starter", price: 3_000, currency: "XOF", storageLimitBytes: 100 * MIB, maxUsers: 2, features: ["BASIC_SHARING", "TEMPORARY_LINKS"] });
    expect(plans[1]).toMatchObject({ price: 15_000, storageLimitBytes: 20 * GIB, maxUsers: 5 });
    expect(plans[2]).toMatchObject({ price: 50_000, storageLimitBytes: 100 * GIB, maxUsers: 15 });
    expect(plans[3]).toMatchObject({ code: "ENTERPRISE", price: null, storageLimitBytes: null, maxUsers: null });
    expect(seatPacks).toEqual([
      { code: "SEATS_5", name: "Lot de 5 utilisateurs", seats: 5, price: 5_000, currency: "XOF" },
      { code: "SEATS_20", name: "Lot de 20 utilisateurs", seats: 20, price: 18_000, currency: "XOF" },
    ]);
    expect(archiveTiers).toEqual([{ code: "ARCHIVE_500MB", name: "Archive 500 Mo", storageLimitBytes: 500 * MIB, price: null, currency: "XOF" }]);
    expect(billingPeriod).toBe("MONTH");
    expect(JSON.stringify(response.body.data)).not.toMatch(/configVersion|isActive|"id"/);
  });

  it("limite à 60 requêtes par minute par adresse IP", async () => {
    const client = new ApiClient("198.51.100.221");
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await client.get("/api/v1/plans")).status;
    expect(last).toBe(429);
  });
});

describe("abonnement d'une organisation", () => {
  it("est attribué automatiquement (Starter) et détaillé pour le propriétaire et les administrateurs, pas pour un simple membre", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantPlan(orgId, "BUSINESS");
    await testDb().subscription.update({ where: { organizationId: orgId }, data: { adminNotes: "Payé par virement le 2 décembre : note interne", assignedById: owner.id } });
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");

    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.status).toBe(200);
    expect(view.body.data.subscription).toMatchObject({ plan: { code: "BUSINESS", name: "Business" }, status: "ACTIVE", maxUsers: 5, storageLimitBytes: 20 * GIB, seats: { members: 3, pendingInvitations: 0, limit: 5, planSeats: 5, extraSeats: 0 }, archive: null, overLimits: { users: false } });
    expect(JSON.stringify(view.body)).not.toMatch(/adminNotes|assignedById|virement|customLimits/); // les notes administratives ne sont jamais montrées

    // L'administrateur voit la même chose que le propriétaire (sans les notes internes) ; le simple membre est refusé.
    const asAdmin = await admin.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.data.subscription).toMatchObject({ plan: { code: "BUSINESS" }, maxUsers: 5 });
    expect(JSON.stringify(asAdmin.body)).not.toMatch(/adminNotes|assignedById|virement|customLimits/);
    expect((await member.client.get(`/api/v1/organizations/${orgId}/subscription`)).status).toBe(403);
  });

  it("une organisation ne peut modifier ni son plan, ni ses quotas, par aucune route ni méthode", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const subscription = await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId } });
    const path = `/api/v1/organizations/${orgId}/subscription`;
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await owner.client.call(method, path, { body: { plan: "ENTERPRISE", maxUsers: 999, storageLimitBytes: 999999999999 } });
      expect(response.status, method).toBe(405);
    }
    const viaOrg = await owner.client.patch(`/api/v1/organizations/${orgId}`, { name: "Nom valide", subscription: { plan: "ENTERPRISE" }, storageLimitBytes: 1, maxUsers: 100 });
    expect(viaOrg.status).toBe(422);
    expect(await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).toMatchObject({ planId: subscription.planId, maxUsers: 2 });
  });
});

describe("droits d'une organisation (entitlements)", () => {
  async function entitlementsOf(code: "STARTER" | "BUSINESS" | "PROFESSIONAL" | "ENTERPRISE", overrides = {}) {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantPlan(orgId, code, overrides);
    return getEntitlements(orgId, testDb());
  }

  it("dit quelles fonctionnalités l'offre active, sans jamais regarder le nom du plan", async () => {
    const starter = await entitlementsOf("STARTER");
    expect(hasFeature(starter, "BASIC_SHARING")).toBe(true);
    expect(hasFeature(starter, "PROTECTED_SHARING")).toBe(false);
    expect(() => assertFeature(starter, "ACTIVITY_HISTORY")).toThrowError(/pas incluse/);

    const business = await entitlementsOf("BUSINESS");
    expect(hasFeature(business, "PROTECTED_SHARING")).toBe(true);
    expect(hasFeature(business, "ACTIVITY_HISTORY")).toBe(true);
    expect(hasFeature(business, "STATISTICS")).toBe(false);
    expect(hasFeature(await entitlementsOf("PROFESSIONAL"), "STATISTICS")).toBe(true);
  });

  it("respecte une personnalisation (Enterprise : limites et fonctionnalités choisies)", async () => {
    const custom = await entitlementsOf("ENTERPRISE", { maxUsers: 120, storageLimitBytes: BigInt(2000) * BigInt(GIB), features: ["BASIC_SHARING", "TEAM_MANAGEMENT"] });
    expect(custom.maxUsers).toBe(120);
    expect(custom.storageLimitBytes).toBe(BigInt(2000) * BigInt(GIB));
    expect(hasFeature(custom, "TEAM_MANAGEMENT")).toBe(true);
    expect(hasFeature(custom, "STATISTICS")).toBe(false);
  });

  it("ne donne plus rien quand l'abonnement est expiré (même sans traitement), suspendu ou annulé", async () => {
    for (const overrides of [{ status: "EXPIRED" as const }, { status: "SUSPENDED" as const }, { status: "CANCELLED" as const }, { endsAt: new Date(Date.now() - 1000) }]) {
      const entitlements = await entitlementsOf("PROFESSIONAL", overrides);
      expect(entitlements.isActive, JSON.stringify(overrides)).toBe(false);
      expect(hasFeature(entitlements, "BASIC_SHARING")).toBe(false);
      expect(() => assertFeature(entitlements, "BASIC_SHARING")).toThrowError(/pas actif/);
    }
    expect((await entitlementsOf("BUSINESS", { endsAt: new Date(Date.now() - 1000) })).status).toBe("EXPIRED");
    expect((await entitlementsOf("BUSINESS", { endsAt: new Date(Date.now() + 86_400_000) })).isActive).toBe(true);
  });

  it("une organisation sans abonnement n'a droit à rien", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await testDb().subscription.delete({ where: { organizationId: orgId } });
    const entitlements = await getEntitlements(orgId, testDb());
    expect(entitlements).toMatchObject({ isActive: false, maxUsers: 0 });
    expect(() => assertSeatAvailable(entitlements, { total: 0, members: 0, pendingInvitations: 0 })).toThrowError();
  });

  it("compte les places : le dernier membre accepté remplit l'offre", () => {
    const noArchive = { status: "NONE" as const, isActive: false, storageLimitBytes: BigInt(0), tierCode: null, endsAt: null };
    const entitlements = { planCode: "STARTER", status: "ACTIVE" as const, isActive: true, storageLimitBytes: BigInt(1), maxUsers: 2, baseUsers: 2, extraSeats: 0, features: new Set<never>(), endsAt: null, archive: noArchive };
    expect(() => assertSeatAvailable(entitlements, { total: 1, members: 1, pendingInvitations: 0 })).not.toThrow();
    expect(() => assertSeatAvailable(entitlements, { total: 2, members: 1, pendingInvitations: 1 })).toThrowError(/maximal d'utilisateurs/);
    expect(() => assertSeatAvailable(entitlements, { total: 3, members: 3, pendingInvitations: 0 })).toThrowError();
  });
});

describe("historique des abonnements", () => {
  it("garde une ligne par changement, avec l'ancien et le nouvel état (sans donnée personnelle)", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const history = await testDb().subscriptionHistory.findMany({ where: { organizationId: orgId } });
    expect(history).toHaveLength(1);
    expect(history[0]!.next).toMatchObject({ plan: "STARTER", status: "ACTIVE", maxUsers: 2, storageLimitBytes: String(100 * MIB) });
    expect(JSON.stringify(history)).not.toContain(owner.email);
  });
});

describe("lots d'utilisateurs", () => {
  async function org() {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    return { owner, orgId };
  }
  const invite = (owner: Awaited<ReturnType<typeof createUser>>, orgId: string) =>
    owner.client.post(`/api/v1/organizations/${orgId}/invitations`, { email: uniqueEmail("invite"), role: "MEMBER" });

  it("s'ajoutent aux utilisateurs de l'offre : Starter (2) plus un lot de 5 donne 7 places, pas une de plus", async () => {
    const { owner, orgId } = await org();
    await grantSeats(orgId, "SEATS_5");
    const entitlements = await getEntitlements(orgId, testDb());
    expect(entitlements).toMatchObject({ maxUsers: 7, baseUsers: 2, extraSeats: 5 });

    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.body.data.subscription.seats).toEqual({ members: 1, pendingInvitations: 0, limit: 7, planSeats: 2, extraSeats: 5 });

    for (let i = 0; i < 6; i++) expect((await invite(owner, orgId)).status, `invitation ${i + 1}`).toBe(201); // le propriétaire occupe la première place
    const refused = await invite(owner, orgId);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("SUBSCRIPTION_LIMIT_REACHED");
    expect(refused.body.error.details).toMatchObject({ limit: 7 });
  });

  it("les deux lots se cumulent : 2 + 5 + 20 = 27", async () => {
    const { orgId } = await org();
    await grantSeats(orgId, "SEATS_5");
    await grantSeats(orgId, "SEATS_20");
    expect(await getEntitlements(orgId, testDb())).toMatchObject({ maxUsers: 27, baseUsers: 2, extraSeats: 25 });
  });

  it("un lot annulé, terminé ou pas encore commencé ne compte pas, et celui d'une autre organisation jamais", async () => {
    const { orgId } = await org();
    const other = await org();
    await grantSeats(other.orgId, "SEATS_20");
    await grantSeats(orgId, "SEATS_5", { endsAt: new Date(Date.now() - 1000), now: new Date(Date.now() - 86_400_000) }); // terminé
    const future = await grantSeats(orgId, "SEATS_5", { now: new Date(Date.now() + 86_400_000) }); // pas encore commencé
    const active = await grantSeats(orgId, "SEATS_5");
    expect((await getEntitlements(orgId, testDb())).extraSeats).toBe(5);

    await cancelSeatPack(testDb(), orgId, active, { changedById: null });
    expect((await getEntitlements(orgId, testDb())).extraSeats).toBe(0);
    // Annuler le lot d'une AUTRE organisation, ou un lot déjà annulé, ne marche pas.
    await expect(cancelSeatPack(testDb(), other.orgId, future, { changedById: null })).rejects.toThrow();
    await expect(cancelSeatPack(testDb(), orgId, active, { changedById: null })).rejects.toThrow();
    expect((await getEntitlements(other.orgId, testDb())).extraSeats).toBe(20);
  });

  it("n'apportent rien quand l'abonnement de l'offre n'est pas actif", async () => {
    const { orgId } = await org();
    await grantSeats(orgId, "SEATS_20");
    await grantPlan(orgId, "STARTER", { status: "SUSPENDED" });
    const entitlements = await getEntitlements(orgId, testDb());
    expect(entitlements.isActive).toBe(false);
    expect(() => assertSeatAvailable(entitlements, { total: 0, members: 0, pendingInvitations: 0 })).toThrowError(/pas actif/);
  });

  it("annuler un lot ne retire aucun membre : le dépassement est signalé, seules les nouvelles invitations sont bloquées", async () => {
    const { owner, orgId } = await org();
    const grant = await grantSeats(orgId, "SEATS_5");
    await addMember(owner, orgId, "MEMBER");
    await addMember(owner, orgId, "MEMBER");
    await addMember(owner, orgId, "MEMBER"); // 4 membres sur 7 places
    await cancelSeatPack(testDb(), orgId, grant, { changedById: null });
    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.body.data.subscription).toMatchObject({ maxUsers: 2, overLimits: { users: true } });
    expect(view.body.data.subscription.seats.members).toBe(4);
    expect((await invite(owner, orgId)).status).toBe(403);
  });

  it("le prix et le nombre de places sont copiés au moment de l'attribution et gardés dans l'historique, sans donnée personnelle", async () => {
    const { owner, orgId } = await org();
    await grantSeats(orgId, "SEATS_20");
    const grant = await testDb().seatPackGrant.findFirstOrThrow({ where: { organizationId: orgId } });
    expect(grant).toMatchObject({ packCode: "SEATS_20", seats: 20, price: 18_000, status: "ACTIVE" });
    const history = await testDb().subscriptionHistory.findMany({ where: { organizationId: orgId, kind: "SEATS" } });
    expect(history).toHaveLength(1);
    expect(history[0]!.next).toMatchObject({ pack: "SEATS_20", seats: 20, price: 18_000, currency: "XOF" });
    expect(JSON.stringify(history)).not.toContain(owner.email);
    // L'historique de l'offre garde sa ligne d'origine, à part.
    expect(await testDb().subscriptionHistory.count({ where: { organizationId: orgId, kind: "PLAN" } })).toBe(1);
  });
});

describe("abonnement d'archive", () => {
  it("n'existe pas tant qu'on ne l'a pas acheté : aucun droit d'archive", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const entitlements = await getEntitlements(orgId, testDb());
    expect(entitlements.archive).toMatchObject({ status: "NONE", isActive: false });
    expect(entitlements.archive.storageLimitBytes).toBe(BigInt(0));
  });

  it("est séparé du stockage de l'offre : le palier de 500 Mo n'ajoute rien aux 100 Mo de Starter", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantArchive(orgId);
    const entitlements = await getEntitlements(orgId, testDb());
    expect(entitlements.storageLimitBytes).toBe(BigInt(100 * MIB));
    expect(entitlements.archive).toMatchObject({ status: "ACTIVE", isActive: true, tierCode: "ARCHIVE_500MB" });
    expect(entitlements.archive.storageLimitBytes).toBe(BigInt(500 * MIB));

    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.body.data.subscription.archive).toMatchObject({ status: "ACTIVE", tierCode: "ARCHIVE_500MB", storageLimitBytes: 500 * MIB });
  });

  it("accepte une taille libre au-delà des paliers, et s'arrête à sa date de fin", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantArchive(orgId, { storageLimitBytes: BigInt(5) * BigInt(GIB) });
    expect((await getEntitlements(orgId, testDb())).archive).toMatchObject({ isActive: true, tierCode: null, storageLimitBytes: BigInt(5) * BigInt(GIB) });
    await grantArchive(orgId, { storageLimitBytes: BigInt(5) * BigInt(GIB), endsAt: new Date(Date.now() - 1000) });
    expect((await getEntitlements(orgId, testDb())).archive).toMatchObject({ status: "EXPIRED", isActive: false });
  });

  it("garde l'historique de chaque changement (ancien et nouvel état) sans donnée personnelle", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantArchive(orgId);
    await grantArchive(orgId, { storageLimitBytes: BigInt(2) * BigInt(GIB) });
    const history = await testDb().subscriptionHistory.findMany({ where: { organizationId: orgId, kind: "ARCHIVE" }, orderBy: { createdAt: "asc" } });
    expect(history).toHaveLength(2);
    expect(history[0]!.previous).toBeNull();
    expect(history[1]!.previous).toMatchObject({ tier: "ARCHIVE_500MB", storageLimitBytes: String(500 * MIB) });
    expect(history[1]!.next).toMatchObject({ tier: null, storageLimitBytes: String(2 * GIB) });
    expect(JSON.stringify(history)).not.toContain(owner.email);
  });

  it("refuse une attribution sans palier ni taille", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await expect(setArchiveSubscription(testDb(), orgId, { assignedById: null })).rejects.toThrow(/palier d'archive ou une taille/);
  });
});
