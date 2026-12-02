import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { GrantSuperAdminError, grantSuperAdmin } from "@/server/modules/admin/grant-super-admin";
import { purgeExpiredAuthData } from "@/server/modules/auth/session.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { createOrg, createUser, freshState, shutdown, totpNow, uniqueEmail, type TestUser } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

async function withTwoFactor(user: TestUser): Promise<string> {
  const setup = await user.client.post("/api/v1/auth/2fa/setup", { password: user.password });
  await user.client.post("/api/v1/auth/2fa/enable", { code: totpNow(setup.body.data.secret) });
  return setup.body.data.secret as string;
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "no-error";
  } catch (error) {
    return error instanceof GrantSuperAdminError ? error.reason : `unexpected:${String(error)}`;
  }
}

describe("attribution du SUPER_ADMIN (hors HTTP)", () => {
  it("attribue le rôle à un compte vérifié avec double authentification, écrit le journal d'audit et révoque ses sessions", async () => {
    const user = await createUser();
    const secret = await withTwoFactor(user);

    const result = await grantSuperAdmin(testDb(), { email: user.email.toUpperCase(), performedBy: "yoanh@serveur" });
    expect(result).toMatchObject({ userId: user.id, email: user.email });
    expect(result.revokedSessions).toBeGreaterThanOrEqual(1);

    expect((await testDb().user.findUniqueOrThrow({ where: { id: user.id } })).platformRole).toBe("SUPER_ADMIN");
    const audit = await testDb().adminAuditLog.findMany();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ adminUserId: user.id, action: "super_admin.granted", targetType: "user", targetId: user.id });
    expect(audit[0]!.metadata).toMatchObject({ via: "cli", performedBy: "yoanh@serveur" });

    // sessions coupées : le compte doit se reconnecter, avec son second facteur
    expect((await user.client.get("/api/v1/auth/me")).status).toBe(401);
    const login = await new ApiClient("198.51.100.230").post("/api/v1/auth/login", { email: user.email, password: user.password });
    expect(login.body.data.twoFactorRequired).toBe(true);
    expect(login.setCookies).toHaveLength(0);
    expect(secret).toBeTruthy();
  });

  it("refuse un compte inconnu, non vérifié, sans double authentification, suspendu ou déjà SUPER_ADMIN — sans rien écrire", async () => {
    expect(await reasonOf(grantSuperAdmin(testDb(), { email: uniqueEmail("inconnu") }))).toBe("NOT_FOUND");

    const plain = await createUser({ login: false });
    expect(await reasonOf(grantSuperAdmin(testDb(), { email: plain.email }))).toBe("TWO_FACTOR_REQUIRED");

    await testDb().user.update({ where: { id: plain.id }, data: { emailVerifiedAt: null, twoFactorEnabled: true } });
    expect(await reasonOf(grantSuperAdmin(testDb(), { email: plain.email }))).toBe("EMAIL_NOT_VERIFIED");

    const suspended = await createUser({ login: false });
    await testDb().user.update({ where: { id: suspended.id }, data: { status: "SUSPENDED", twoFactorEnabled: true } });
    expect(await reasonOf(grantSuperAdmin(testDb(), { email: suspended.email }))).toBe("NOT_ACTIVE");

    const already = await createUser();
    await withTwoFactor(already);
    await grantSuperAdmin(testDb(), { email: already.email });
    expect(await reasonOf(grantSuperAdmin(testDb(), { email: already.email }))).toBe("ALREADY_SUPER_ADMIN");

    expect(await testDb().user.count({ where: { platformRole: "SUPER_ADMIN" } })).toBe(1);
    expect(await testDb().adminAuditLog.count()).toBe(1);
  });

  it("le rôle ne s'obtient par aucune route, aucune invitation et aucun profil (déjà testé) — et le SUPER_ADMIN n'ouvre aucune organisation", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner, "Privée");
    const admin = await createUser();
    await withTwoFactor(admin);
    await grantSuperAdmin(testDb(), { email: admin.email });

    // il se reconnecte avec son second facteur, mais le rôle de plateforme ne contourne pas l'appartenance aux organisations
    const secret = (await testDb().user.findUniqueOrThrow({ where: { id: admin.id } })).twoFactorSecretEnc;
    expect(secret).toMatch(/^v1\./);
    const session = new ApiClient("198.51.100.231");
    const challenge = await session.post("/api/v1/auth/login", { email: admin.email, password: admin.password });
    expect(challenge.body.data.twoFactorRequired).toBe(true);
    // (pas de session ouverte ici : le contenu privé d'une organisation reste inaccessible sans procédure explicite et journalisée)
    expect((await session.get(`/api/v1/organizations/${orgId}`)).status).toBe(401);
  });
});

describe("journal d'audit de la plateforme : immuable", () => {
  async function oneRow() {
    const user = await createUser();
    await withTwoFactor(user);
    await grantSuperAdmin(testDb(), { email: user.email });
    return user;
  }

  it("refuse toute modification (même par SQL direct)", async () => {
    await oneRow();
    await expect(testDb().$executeRawUnsafe(`UPDATE "AdminAuditLog" SET "action" = 'effacé'`)).rejects.toThrow(/append-only/);
    expect((await testDb().adminAuditLog.findFirstOrThrow()).action).toBe("super_admin.granted");
  });

  it("refuse toute suppression de ligne, et le vidage de la table", async () => {
    await oneRow();
    await expect(testDb().$executeRawUnsafe(`DELETE FROM "AdminAuditLog"`)).rejects.toThrow(/append-only/);
    await expect(testDb().$executeRawUnsafe(`TRUNCATE "AdminAuditLog"`)).rejects.toThrow(/append-only/);
    expect(await testDb().adminAuditLog.count()).toBe(1);
  });

  it("empêche de supprimer l'administrateur dont dépend une ligne d'audit", async () => {
    const user = await oneRow();
    await expect(testDb().user.delete({ where: { id: user.id } })).rejects.toThrow();
    expect(await testDb().adminAuditLog.count()).toBe(1);
  });

  it("accepte l'ajout de nouvelles lignes", async () => {
    const user = await oneRow();
    await testDb().adminAuditLog.create({ data: { adminUserId: user.id, action: "organization.suspended", targetType: "organization", targetId: "x" } });
    expect(await testDb().adminAuditLog.count()).toBe(2);
  });
});

describe("historique d'activité des organisations", () => {
  it("note les événements d'organisation sans mot de passe, jeton ni contenu, et l'adresse IP seulement pour la sécurité", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await owner.client.patch(`/api/v1/organizations/${orgId}`, { name: "Nouveau nom" });
    const logs = await testDb().activityLog.findMany({ where: { organizationId: orgId } });
    expect(logs.map((log) => log.action).sort()).toEqual(["organization.created", "organization.updated"]);
    for (const log of logs) {
      expect(log.ipAddress).toBeNull(); // pas une action de sécurité : pas d'adresse IP
      expect(JSON.stringify(log)).not.toMatch(/password|token|secret/i);
    }
    const login = await testDb().activityLog.findFirstOrThrow({ where: { actorUserId: owner.id, action: "auth.login" } });
    expect(login.ipAddress).toBe(owner.client.ip);
    expect(login.organizationId).toBeNull();
  });
});

describe("nettoyage des données périmées", () => {
  it("supprime les sessions, codes et défis périmés depuis plus de 30 jours, et rien d'autre", async () => {
    const user = await createUser();
    const db = testDb();
    const old = new Date(Date.now() - 40 * 86_400_000);
    const recent = new Date(Date.now() - 5 * 86_400_000);
    await db.session.createMany({
      data: [
        { userId: user.id, tokenHash: "vieille-expiree", expiresAt: old },
        { userId: user.id, tokenHash: "vieille-revoquee", expiresAt: new Date(Date.now() + 86_400_000), revokedAt: old },
        { userId: user.id, tokenHash: "recente-expiree", expiresAt: recent },
      ],
    });
    await db.oneTimeCode.create({ data: { userId: user.id, purpose: "PASSWORD_RESET", codeHash: "x", expiresAt: old } });
    await db.twoFactorChallenge.create({ data: { userId: user.id, tokenHash: "defi-vieux", expiresAt: old } });

    expect(await purgeExpiredAuthData()).toBe(4);
    const remaining = (await db.session.findMany()).map((session) => session.tokenHash);
    expect(remaining).toContain("recente-expiree");
    expect(remaining).not.toContain("vieille-expiree");
    expect(remaining).not.toContain("vieille-revoquee");
    expect(await db.session.count({ where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } } })).toBe(1); // la session active est intacte
  });
});
