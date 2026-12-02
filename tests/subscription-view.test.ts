import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { GIB, MIB, addMember, createOrg, createUser, freshState, grantArchive, grantPlan, grantSeats, shutdown, uploadDocument } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const DAY = 86_400_000;
const summaryPath = (orgId: string) => `/api/v1/organizations/${orgId}/subscription/summary`;
const historyPath = (orgId: string) => `/api/v1/organizations/${orgId}/subscription/history`;

async function team() {
  const owner = await createUser({ name: "Olivia Owner" });
  const orgId = await createOrg(owner);
  await grantPlan(orgId, "PROFESSIONAL");
  const admin = await addMember(owner, orgId, "ADMIN");
  const member = await addMember(owner, orgId, "MEMBER");
  return { owner, admin, member, orgId };
}

const endsIn = (orgId: string, milliseconds: number | null) =>
  testDb().subscription.update({ where: { organizationId: orgId }, data: { endsAt: milliseconds === null ? null : new Date(Date.now() + milliseconds) } });

describe("résumé de l'abonnement : visible de tous les membres, sans détail", () => {
  it("donne l'état et la date de fin au propriétaire, à l'administrateur et au simple membre, et rien d'autre", async () => {
    const { owner, admin, member, orgId } = await team();
    await endsIn(orgId, 30 * DAY);
    for (const user of [owner, admin, member]) {
      const response = await user.client.get(summaryPath(orgId));
      expect(response.status).toBe(200);
      expect(Object.keys(response.body.data.summary).sort()).toEqual(["daysRemaining", "endsAt", "expiringSoon", "status"]);
      expect(response.body.data.summary).toMatchObject({ status: "ACTIVE", daysRemaining: 30, expiringSoon: false });
      // Ni l'offre, ni les limites, ni les places, ni les notes : un simple membre n'en apprend rien.
      expect(JSON.stringify(response.body)).not.toMatch(/PROFESSIONAL|Professional|storageLimit|maxUsers|seats|adminNotes|plan/);
    }
  });

  it("sans date de fin : actif, pas d'avertissement", async () => {
    const { member, orgId } = await team();
    await endsIn(orgId, null);
    expect((await member.client.get(summaryPath(orgId))).body.data.summary).toEqual({ status: "ACTIVE", endsAt: null, daysRemaining: null, expiringSoon: false });
  });

  it("avertit à 7 jours ou moins (jour entier arrondi au-dessus), pas avant", async () => {
    const { member, orgId } = await team();
    const summaryWhenEndingIn = async (milliseconds: number) => {
      await endsIn(orgId, milliseconds);
      return (await member.client.get(summaryPath(orgId))).body.data.summary;
    };
    expect(await summaryWhenEndingIn(3 * DAY)).toMatchObject({ daysRemaining: 3, expiringSoon: true });
    expect(await summaryWhenEndingIn(DAY / 2)).toMatchObject({ daysRemaining: 1, expiringSoon: true }); // moins d'un jour : « 1 jour »
    expect(await summaryWhenEndingIn(7 * DAY - 3_600_000)).toMatchObject({ daysRemaining: 7, expiringSoon: true });
    expect(await summaryWhenEndingIn(7 * DAY + 3_600_000)).toMatchObject({ daysRemaining: 8, expiringSoon: false });
  });

  it("une date passée donne « expiré » sans avertissement imminent ; suspendu et annulé gardent leur état", async () => {
    const { member, orgId } = await team();
    await endsIn(orgId, -DAY);
    expect((await member.client.get(summaryPath(orgId))).body.data.summary).toMatchObject({ status: "EXPIRED", daysRemaining: 0, expiringSoon: false });
    for (const status of ["SUSPENDED", "CANCELLED"] as const) {
      await testDb().subscription.update({ where: { organizationId: orgId }, data: { status, endsAt: new Date(Date.now() + 2 * DAY) } });
      expect((await member.client.get(summaryPath(orgId))).body.data.summary).toMatchObject({ status, expiringSoon: false });
    }
  });

  it("n'est lisible que par un membre de l'organisation : étranger et inconnue donnent la même réponse (404), anonyme 401", async () => {
    const { orgId } = await team();
    const stranger = await createUser();
    await createOrg(stranger, "Autre");
    const known = await stranger.client.get(summaryPath(orgId));
    const unknown = await stranger.client.get(summaryPath("00000000-0000-4000-8000-0000000000aa"));
    expect(known.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(known.body.error.code).toBe(unknown.body.error.code);
    expect((await new ApiClient("198.51.100.77").get(summaryPath(orgId))).status).toBe(401);
  });
});

describe("forfait par défaut : Starter pour un mois", () => {
  it("une organisation neuve a une date de fin à un mois, annoncée à tous sans avertissement imminent", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const member = await addMember(owner, orgId, "MEMBER");
    for (const user of [owner, member]) {
      const summary = (await user.client.get(summaryPath(orgId))).body.data.summary;
      expect(summary.status).toBe("ACTIVE");
      expect(summary.daysRemaining).toBeGreaterThanOrEqual(28);
      expect(summary.daysRemaining).toBeLessThanOrEqual(31);
      expect(summary.expiringSoon).toBe(false);
      expect(Date.parse(summary.endsAt)).toBeGreaterThan(Date.now() + 27 * DAY);
    }
  });

  it("au bout du mois, Starter expire : envois et invitations sont bloqués, les fichiers et les membres restent", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const document = await uploadDocument(owner, orgId, { name: "avant-expiration.bin", size: 1000, contentType: "application/octet-stream" });
    await endsIn(orgId, -1000); // le mois est écoulé

    expect((await owner.client.get(summaryPath(orgId))).body.data.summary).toMatchObject({ status: "EXPIRED", daysRemaining: 0, expiringSoon: false });
    const upload = await owner.client.post(`/api/v1/organizations/${orgId}/documents/upload/initiate`, { name: "apres.bin", size: 10, contentType: "application/octet-stream" });
    expect(upload.status).toBe(403);
    expect(upload.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    const invite = await owner.client.post(`/api/v1/organizations/${orgId}/invitations`, { email: "nouvelle.personne@exemple.fr", role: "MEMBER" });
    expect(invite.status).toBe(403);
    expect(invite.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    expect(await testDb().document.count({ where: { organizationId: orgId, id: document.id } })).toBe(1); // rien n'est supprimé
    expect(await testDb().organizationMember.count({ where: { organizationId: orgId } })).toBe(1);
  });
});

describe("historique de l'abonnement : propriétaire et administrateurs seulement", () => {
  it("un simple membre est refusé, un étranger reçoit 404", async () => {
    const { member, orgId } = await team();
    const refused = await member.client.get(historyPath(orgId));
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("FORBIDDEN");
    const stranger = await createUser();
    await createOrg(stranger, "Autre");
    expect((await stranger.client.get(historyPath(orgId))).status).toBe(404);
  });

  it("montre l'offre, les lots et l'archive avec des noms lisibles, et ne révèle ni le motif ni la personne", async () => {
    const { owner, admin, orgId } = await team();
    await grantSeats(orgId, "SEATS_5");
    await grantArchive(orgId);
    // Un changement décidé par la plateforme, avec un motif interne et un nom d'administrateur : ni l'un ni l'autre ne doit sortir.
    await testDb().subscriptionHistory.create({
      data: {
        organizationId: orgId,
        kind: "PLAN",
        previous: { plan: "STARTER", status: "ACTIVE", storageLimitBytes: String(100 * MIB), maxUsers: 2, endsAt: null },
        next: { plan: "BUSINESS", status: "ACTIVE", storageLimitBytes: String(20 * GIB), maxUsers: 5, endsAt: null },
        changedById: owner.id,
        reason: "Impayé relancé deux fois : motif interne",
      },
    });

    for (const user of [owner, admin]) {
      const response = await user.client.get(historyPath(orgId));
      expect(response.status).toBe(200);
      const history = response.body.data.history as Array<{ kind: string; source: string; previous: Record<string, unknown> | null; next: Record<string, unknown> }>;
      expect(JSON.stringify(response.body)).not.toMatch(/motif interne|Impayé|reason|changedBy|Olivia|grantId|adminNotes/);

      const plan = history.find((item) => item.kind === "PLAN" && item.source === "PLATFORM");
      expect(plan?.previous).toMatchObject({ plan: "Starter", storageLimitBytes: 100 * MIB, maxUsers: 2 });
      expect(plan?.next).toMatchObject({ plan: "Business", storageLimitBytes: 20 * GIB, maxUsers: 5, status: "ACTIVE" });
      expect(history.some((item) => item.kind === "SEATS" && item.next["pack"] === "Lot de 5 utilisateurs" && item.next["seats"] === 5)).toBe(true);
      expect(history.some((item) => item.kind === "ARCHIVE" && item.next["tier"] === "Archive 500 Mo" && item.next["storageLimitBytes"] === 500 * MIB)).toBe(true);
      // Le changement automatique de la création reste signalé comme tel.
      expect(history.some((item) => item.kind === "PLAN" && item.source === "AUTOMATIC")).toBe(true);
    }
  });

  it("va du plus récent au plus ancien", async () => {
    const { owner, orgId } = await team();
    await grantSeats(orgId, "SEATS_5");
    await grantSeats(orgId, "SEATS_20");
    const history = (await owner.client.get(historyPath(orgId))).body.data.history as Array<{ createdAt: string }>;
    const dates = history.map((item) => Date.parse(item.createdAt));
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
    expect(history.length).toBeGreaterThanOrEqual(3);
  });

  it("la route du détail reste refusée à un simple membre, et ouverte à l'administrateur sans les notes internes", async () => {
    const { admin, member, orgId } = await team();
    await testDb().subscription.update({ where: { organizationId: orgId }, data: { adminNotes: "note interne confidentielle" } });
    expect((await member.client.get(`/api/v1/organizations/${orgId}/subscription`)).status).toBe(403);
    const asAdmin = await admin.client.get(`/api/v1/organizations/${orgId}/subscription`);
    expect(asAdmin.status).toBe(200);
    expect(JSON.stringify(asAdmin.body)).not.toMatch(/note interne confidentielle|adminNotes/);
  });
});
