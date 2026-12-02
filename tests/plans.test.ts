import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FEATURES, PLANS, PLAN_CONFIG_VERSION, isFeature } from "@/server/config/plans";
import { seedReferenceData } from "@/server/db/seed-reference";
import { assertFeature, assertSeatAvailable, getEntitlements, hasFeature } from "@/server/modules/plans/entitlements.service";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, shutdown } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

describe("offres officielles", () => {
  it("la configuration reprend exactement le cahier des charges", () => {
    expect(PLANS.STARTER).toMatchObject({ priceMonthlyCents: 0, storageLimitBytes: 500 * MIB, maxUsers: 2, features: ["BASIC_SHARING", "TEMPORARY_LINKS"] });
    expect(PLANS.BUSINESS).toMatchObject({ priceMonthlyCents: 500, storageLimitBytes: 20 * GIB, maxUsers: 5 });
    expect(PLANS.BUSINESS.features).toEqual(expect.arrayContaining(["PROTECTED_SHARING", "ACTIVITY_HISTORY"]));
    expect(PLANS.PROFESSIONAL).toMatchObject({ priceMonthlyCents: 1200, storageLimitBytes: 100 * GIB, maxUsers: 15 });
    expect(PLANS.PROFESSIONAL.features).toEqual(expect.arrayContaining(["ADVANCED_ACCESS_CONTROL", "STATISTICS"]));
    expect(PLANS.ENTERPRISE).toMatchObject({ priceMonthlyCents: null, storageLimitBytes: null, maxUsers: null });
    expect(PLANS.ENTERPRISE.features).toContain("TEAM_MANAGEMENT");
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
    expect(FEATURES).toHaveLength(7);
  });

  it("la base contient les quatre offres, avec la version de configuration", async () => {
    const plans = await testDb().plan.findMany({ orderBy: { code: "asc" } });
    expect(plans.map((plan) => plan.code).sort()).toEqual(["BUSINESS", "ENTERPRISE", "PROFESSIONAL", "STARTER"]);
    for (const plan of plans) expect(plan.configVersion).toBe(PLAN_CONFIG_VERSION);
    expect((await testDb().plan.findUniqueOrThrow({ where: { code: "STARTER" } })).storageLimitBytes).toBe(BigInt(500 * MIB));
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
  it("est public, ordonné du moins cher au plus cher, et ne montre que ce qui s'affiche", async () => {
    const response = await new ApiClient("198.51.100.220").get("/api/v1/plans");
    expect(response.status).toBe(200);
    const plans = response.body.data.plans;
    expect(plans.map((plan: { code: string }) => plan.code)).toEqual(["STARTER", "BUSINESS", "PROFESSIONAL", "ENTERPRISE"]);
    expect(plans[0]).toEqual({ code: "STARTER", name: "Starter", priceMonthlyCents: 0, currency: "EUR", storageLimitBytes: 500 * MIB, maxUsers: 2, features: ["BASIC_SHARING", "TEMPORARY_LINKS"] });
    expect(plans[3]).toMatchObject({ code: "ENTERPRISE", priceMonthlyCents: null, storageLimitBytes: null, maxUsers: null });
    expect(JSON.stringify(plans)).not.toMatch(/configVersion|isActive|id"/);
  });

  it("limite à 60 requêtes par minute par adresse IP", async () => {
    const client = new ApiClient("198.51.100.221");
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await client.get("/api/v1/plans")).status;
    expect(last).toBe(429);
  });
});

describe("abonnement d'une organisation", () => {
  it("est attribué automatiquement (Starter) et visible du seul propriétaire", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantPlan(orgId, "BUSINESS");
    await testDb().subscription.update({ where: { organizationId: orgId }, data: { adminNotes: "Payé par virement le 2 décembre : note interne", assignedById: owner.id } });
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");

    const view = await owner.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(view.status).toBe(200);
    expect(view.body.data.subscription).toMatchObject({ plan: { code: "BUSINESS", name: "Business" }, status: "ACTIVE", maxUsers: 5, storageLimitBytes: 20 * GIB, seats: { members: 3, pendingInvitations: 0, limit: 5 }, overLimits: { users: false } });
    expect(JSON.stringify(view.body)).not.toMatch(/adminNotes|assignedById|virement|customLimits/); // les notes administratives ne sont jamais montrées

    for (const outsider of [admin, member]) expect((await outsider.client.get(`/api/v1/organizations/${orgId}/subscription`)).status).toBe(403);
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
    const entitlements = { planCode: "STARTER", status: "ACTIVE" as const, isActive: true, storageLimitBytes: BigInt(1), maxUsers: 2, features: new Set<never>(), endsAt: null };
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
    expect(history[0]!.next).toMatchObject({ plan: "STARTER", status: "ACTIVE", maxUsers: 2, storageLimitBytes: String(500 * MIB) });
    expect(JSON.stringify(history)).not.toContain(owner.email);
  });
});
