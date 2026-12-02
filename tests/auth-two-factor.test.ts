import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { PASSWORD, createUser, freshState, shutdown, totpNow, type TestUser } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

const LOGIN = "/api/v1/auth/login";
const ME = "/api/v1/auth/me";

/** Active la double authentification d'un utilisateur par l'API et renvoie son secret et ses codes de secours. */
async function enableTwoFactor(user: TestUser) {
  const setup = await user.client.post("/api/v1/auth/2fa/setup", { password: user.password });
  expect(setup.status).toBe(200);
  const enable = await user.client.post("/api/v1/auth/2fa/enable", { code: totpNow(setup.body.data.secret) });
  expect(enable.status).toBe(200);
  return { secret: setup.body.data.secret as string, backupCodes: enable.body.data.backupCodes as string[] };
}

/** Une connexion qui s'arrête au défi : renvoie le jeton du défi. */
async function startLogin(user: TestUser, client = new ApiClient("198.51.100.120")) {
  const response = await client.post(LOGIN, { email: user.email, password: user.password });
  return { client, response, challengeToken: response.body.data?.challengeToken as string };
}

describe("activation de la double authentification", () => {
  it("demande le mot de passe, puis renvoie le secret et l'adresse otpauth:// sans rien activer", async () => {
    const user = await createUser();
    expect((await user.client.post("/api/v1/auth/2fa/setup", { password: "Mauvais-mot-de-passe-1" })).status).toBe(403);

    const setup = await user.client.post("/api/v1/auth/2fa/setup", { password: user.password });
    expect(setup.status).toBe(200);
    expect(setup.body.data.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.data.otpauthUri).toMatch(/^otpauth:\/\/totp\/DocDoc:/);
    expect(setup.body.data.otpauthUri).toContain(`secret=${setup.body.data.secret}`);

    const stored = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.twoFactorEnabled).toBe(false);
    expect(stored.twoFactorPendingEnc).toMatch(/^v1\./);
    expect(JSON.stringify(stored)).not.toContain(setup.body.data.secret); // chiffré, jamais en clair
  });

  it("exige un premier code valide, puis active et renvoie 10 codes de secours (une seule fois, stockés hachés)", async () => {
    const user = await createUser();
    const setup = await user.client.post("/api/v1/auth/2fa/setup", { password: user.password });
    expect((await user.client.post("/api/v1/auth/2fa/enable", { code: "000000" })).status).toBe(400);
    expect((await testDb().user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabled).toBe(false);

    const enable = await user.client.post("/api/v1/auth/2fa/enable", { code: totpNow(setup.body.data.secret) });
    expect(enable.status).toBe(200);
    const codes: string[] = enable.body.data.backupCodes;
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);

    const stored = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.twoFactorEnabled).toBe(true);
    expect(stored.twoFactorPendingEnc).toBeNull();
    const rows = await testDb().twoFactorBackupCode.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(10);
    for (const code of codes) expect(JSON.stringify(rows)).not.toContain(code);
    expect(await testDb().activityLog.count({ where: { actorUserId: user.id, action: "auth.two_factor_enabled" } })).toBe(1);
  });

  it("refuse de recommencer quand elle est déjà active (409)", async () => {
    const user = await createUser();
    await enableTwoFactor(user);
    expect((await user.client.post("/api/v1/auth/2fa/setup", { password: user.password })).status).toBe(409);
  });

  it("déconnecte les autres sessions quand elle est activée", async () => {
    const user = await createUser();
    const other = new ApiClient("198.51.100.121");
    await other.post(LOGIN, { email: user.email, password: user.password });
    await enableTwoFactor(user);
    expect((await other.get(ME)).status).toBe(401);
    expect((await user.client.get(ME)).status).toBe(200);
  });
});

describe("connexion avec double authentification", () => {
  it("s'arrête au défi : pas de cookie, pas de session, tant que le second facteur manque", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const { client, response, challengeToken } = await startLogin(user);

    expect(response.status).toBe(200);
    expect(response.body.data.twoFactorRequired).toBe(true);
    expect(challengeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(response.setCookies).toHaveLength(0);
    expect((await client.get(ME)).status).toBe(401);
    expect(secret).toBeDefined();

    const stored = await testDb().twoFactorChallenge.findFirstOrThrow({ where: { userId: user.id } });
    expect(stored.tokenHash).not.toBe(challengeToken);
    expect((stored.expiresAt.getTime() - Date.now()) / 60_000).toBeLessThanOrEqual(5);
  });

  it("ouvre la session avec un code TOTP valide", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const { client, challengeToken } = await startLogin(user);

    const verified = await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: totpNow(secret, Date.now() + 30_000) });
    expect(verified.status).toBe(200);
    expect(verified.body.data.user.twoFactorEnabled).toBe(true);
    expect(client.sessionToken).toBeDefined();
    expect((await client.get(ME)).status).toBe(200);
  });

  it("refuse un mauvais code, un défi inconnu, et un défi déjà utilisé", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const { client, challengeToken } = await startLogin(user);

    expect((await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: "000000" })).status).toBe(400);
    const unknown = await client.post("/api/v1/auth/2fa/verify", { challengeToken: "x".repeat(43), code: totpNow(secret) });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("INVALID_CODE");

    const good = await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: totpNow(secret, Date.now() + 30_000) });
    expect(good.status).toBe(200);
    const again = await new ApiClient("198.51.100.122").post("/api/v1/auth/2fa/verify", { challengeToken, code: totpNow(secret, Date.now() + 30_000) });
    expect(again.status).toBe(400); // le défi est à usage unique
  });

  it("ne laisse pas rejouer un code TOTP déjà utilisé (même pas de temps)", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const code = totpNow(secret, Date.now() + 30_000);

    const first = await startLogin(user, new ApiClient("198.51.100.123"));
    expect((await first.client.post("/api/v1/auth/2fa/verify", { challengeToken: first.challengeToken, code })).status).toBe(200);

    const second = await startLogin(user, new ApiClient("198.51.100.124"));
    const replay = await second.client.post("/api/v1/auth/2fa/verify", { challengeToken: second.challengeToken, code });
    expect(replay.status).toBe(400);
    expect(second.client.sessionToken).toBeUndefined();
  });

  it("refuse le code utilisé pour ACTIVER la double authentification (même pas de temps)", async () => {
    const user = await createUser();
    const setup = await user.client.post("/api/v1/auth/2fa/setup", { password: user.password });
    const code = totpNow(setup.body.data.secret);
    await user.client.post("/api/v1/auth/2fa/enable", { code });

    const attempt = await startLogin(user, new ApiClient("198.51.100.125"));
    expect((await attempt.client.post("/api/v1/auth/2fa/verify", { challengeToken: attempt.challengeToken, code })).status).toBe(400);
  });

  it("empêche deux requêtes simultanées avec le même code de réussir toutes les deux", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const code = totpNow(secret, Date.now() + 30_000);
    const challenges = await Promise.all([1, 2, 3, 4].map((n) => startLogin(user, new ApiClient(`198.51.100.${130 + n}`))));
    const results = await Promise.all(challenges.map((attempt) => attempt.client.post("/api/v1/auth/2fa/verify", { challengeToken: attempt.challengeToken, code })));
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
  });

  it("accepte un code de secours, une seule fois", async () => {
    const user = await createUser();
    const { backupCodes } = await enableTwoFactor(user);

    const first = await startLogin(user, new ApiClient("198.51.100.140"));
    const used = await first.client.post("/api/v1/auth/2fa/verify", { challengeToken: first.challengeToken, code: backupCodes[0]!.toLowerCase().replace("-", " ") });
    expect(used.status).toBe(200); // saisi en minuscules avec une espace : toléré

    const second = await startLogin(user, new ApiClient("198.51.100.141"));
    expect((await second.client.post("/api/v1/auth/2fa/verify", { challengeToken: second.challengeToken, code: backupCodes[0]! })).status).toBe(400);
    const third = await startLogin(user, new ApiClient("198.51.100.142"));
    expect((await third.client.post("/api/v1/auth/2fa/verify", { challengeToken: third.challengeToken, code: backupCodes[1]! })).status).toBe(200);
    expect(await testDb().twoFactorBackupCode.count({ where: { userId: user.id, usedAt: { not: null } } })).toBe(2);
  });

  it("détruit le défi après 5 essais ratés, même si le sixième est bon, et compte l'échec contre le compte", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const { client, challengeToken } = await startLogin(user);

    for (let i = 0; i < 5; i++) expect((await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: "000000" })).status).toBe(400);
    expect((await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: totpNow(secret, Date.now() + 30_000) })).status).toBe(400);
    expect(client.sessionToken).toBeUndefined();
    expect((await testDb().user.findUniqueOrThrow({ where: { id: user.id } })).failedLoginCount).toBe(1);
  });

  it("refuse un défi expiré", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const { client, challengeToken } = await startLogin(user);
    await testDb().twoFactorChallenge.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: totpNow(secret, Date.now() + 30_000) })).status).toBe(400);
  });

  it("n'ouvre pas de session au nom d'un compte suspendu entre les deux étapes", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    const { client, challengeToken } = await startLogin(user);
    await testDb().user.update({ where: { id: user.id }, data: { status: "SUSPENDED" } });
    expect((await client.post("/api/v1/auth/2fa/verify", { challengeToken, code: totpNow(secret, Date.now() + 30_000) })).status).toBe(400);
  });

  it("ne peut pas être contournée en appelant verify avec un mauvais format", async () => {
    const client = new ApiClient("198.51.100.143");
    for (const body of [{}, { challengeToken: "court", code: "123456" }, { challengeToken: "x".repeat(43) }, { challengeToken: "x".repeat(43), code: "1" }, { challengeToken: "x".repeat(43), code: "123456", extra: 1 }]) {
      expect((await client.post("/api/v1/auth/2fa/verify", body)).status, JSON.stringify(body)).toBe(422);
    }
  });
});

describe("désactivation", () => {
  it("exige le mot de passe ET un code, puis la connexion ne demande plus de second facteur", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    expect((await user.client.post("/api/v1/auth/2fa/disable", { password: "Mauvais-mot-de-passe-1", code: totpNow(secret, Date.now() + 30_000) })).status).toBe(403);
    expect((await user.client.post("/api/v1/auth/2fa/disable", { password: user.password, code: "000000" })).status).toBe(400);

    const disabled = await user.client.post("/api/v1/auth/2fa/disable", { password: user.password, code: totpNow(secret, Date.now() + 30_000) });
    expect(disabled.status).toBe(200);
    const stored = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored).toMatchObject({ twoFactorEnabled: false, twoFactorSecretEnc: null, twoFactorPendingEnc: null });
    expect(await testDb().twoFactorBackupCode.count({ where: { userId: user.id } })).toBe(0);

    const login = await new ApiClient("198.51.100.144").post(LOGIN, { email: user.email, password: user.password });
    expect(login.body.data.twoFactorRequired).toBeUndefined();
    expect(login.setCookies.length).toBeGreaterThan(0);
  });

  it("répond 409 quand elle n'est pas activée", async () => {
    const user = await createUser();
    expect((await user.client.post("/api/v1/auth/2fa/disable", { password: user.password, code: "123456" })).status).toBe(409);
  });
});

describe("administrateur de la plateforme (SUPER_ADMIN)", () => {
  it("ne peut jamais désactiver sa double authentification", async () => {
    const user = await createUser();
    const { secret } = await enableTwoFactor(user);
    await testDb().user.update({ where: { id: user.id }, data: { platformRole: "SUPER_ADMIN" } });
    const response = await user.client.post("/api/v1/auth/2fa/disable", { password: user.password, code: totpNow(secret, Date.now() + 30_000) });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("TWO_FACTOR_MANDATORY");
    expect((await testDb().user.findUniqueOrThrow({ where: { id: user.id } })).twoFactorEnabled).toBe(true);
  });

  it("ne peut pas se connecter sans double authentification", async () => {
    const user = await createUser({ login: false });
    await testDb().user.update({ where: { id: user.id }, data: { platformRole: "SUPER_ADMIN" } });
    const login = await new ApiClient("198.51.100.145").post(LOGIN, { email: user.email, password: PASSWORD });
    expect(login.status).toBe(403);
    expect(login.body.error.code).toBe("TWO_FACTOR_MANDATORY");
    expect(login.setCookies).toHaveLength(0);
  });
});
