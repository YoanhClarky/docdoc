import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { sha256 } from "@/server/lib/crypto";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { PASSWORD, createUser, freshState, shutdown, uniqueEmail } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

const LOGIN = "/api/v1/auth/login";
const ME = "/api/v1/auth/me";

describe("connexion", () => {
  it("ouvre une session : cookie HttpOnly, SameSite=Lax, 30 jours, et le jeton n'est jamais stocké", async () => {
    const user = await createUser({ login: false });
    const client = new ApiClient("198.51.100.20");
    const response = await client.post(LOGIN, { email: user.email, password: user.password });

    expect(response.status).toBe(200);
    expect(response.body.data.user).toMatchObject({ email: user.email, emailVerified: true, platformRole: "USER", twoFactorEnabled: false });
    expect(JSON.stringify(response.body)).not.toMatch(/passwordHash|tokenHash/);

    const cookie = response.setCookies.find((line) => line.startsWith("docdoc_session="));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Secure/i); // en test (HTTP) : Secure n'est posé qu'en production
    const expires = new Date(cookie!.match(/Expires=([^;]+)/i)![1]!).getTime();
    expect(expires - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect(expires - Date.now()).toBeLessThan(31 * 86_400_000);

    const token = client.sessionToken!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await testDb().session.findMany({ where: { userId: user.id } });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored[0]!.ipAddress).toBe("198.51.100.20");
  });

  it("n'accorde le cookie Secure et le nom « __Host- » qu'en production", async () => {
    const { sessionCookieName } = await import("@/server/http/session-cookie");
    const { resetEnvForTests } = await import("@/server/config/env");
    const before = { env: process.env["NODE_ENV"], url: process.env["APP_URL"] };
    for (const [name, value] of Object.entries({ NODE_ENV: "production", APP_URL: "https://docdoc.codigone.com", MAIL_HOST: "h", MAIL_USER: "u", MAIL_PASSWORD: "p", MAIL_FROM: "f@x.fr", AWS_REGION: "eu-north-1", AWS_S3_BUCKET: "bucket-de-test" })) Reflect.set(process.env, name, value);
    resetEnvForTests();
    try {
      expect(sessionCookieName()).toBe("__Host-docdoc_session");
    } finally {
      Reflect.set(process.env, "NODE_ENV", before.env);
      process.env["APP_URL"] = before.url;
      for (const name of ["MAIL_HOST", "MAIL_USER", "MAIL_PASSWORD", "MAIL_FROM", "AWS_REGION", "AWS_S3_BUCKET"]) delete process.env[name];
      resetEnvForTests();
    }
    expect(sessionCookieName()).toBe("docdoc_session");
  });

  it("refuse un compte dont l'adresse n'est pas vérifiée (403 EMAIL_NOT_VERIFIED), mais seulement si le mot de passe est bon", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post("/api/v1/auth/register", { email, password: PASSWORD, name: "Camille Martin" });

    const wrong = await client.post(LOGIN, { email, password: "Mauvais-mot-de-passe-1" });
    expect(wrong.status).toBe(401);
    const right = await client.post(LOGIN, { email, password: PASSWORD });
    expect(right.status).toBe(403);
    expect(right.body.error.code).toBe("EMAIL_NOT_VERIFIED");
    expect(right.setCookies).toHaveLength(0);
  });

  it("répond pareil à un mauvais mot de passe et à une adresse inconnue", async () => {
    const user = await createUser({ login: false });
    const wrongPassword = await new ApiClient("198.51.100.21").post(LOGIN, { email: user.email, password: "Mauvais-mot-de-passe-1" });
    const unknown = await new ApiClient("198.51.100.22").post(LOGIN, { email: uniqueEmail("inconnu"), password: "Mauvais-mot-de-passe-1" });
    expect(wrongPassword.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrongPassword.body);
    expect(wrongPassword.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(wrongPassword.setCookies).toHaveLength(0);
  });

  it("dépense le même temps de calcul pour une adresse inconnue que pour un mauvais mot de passe", async () => {
    const user = await createUser({ login: false });
    const time = async (email: string) => {
      const started = performance.now();
      await new ApiClient("198.51.100.23").post(LOGIN, { email, password: "Mauvais-mot-de-passe-1" });
      return performance.now() - started;
    };
    await time(user.email); // échauffement
    const known = (await time(user.email) + (await time(user.email))) / 2;
    const unknown = (await time(uniqueEmail("a")) + (await time(uniqueEmail("b")))) / 2;
    // Un Argon2 à vide prend des dizaines de millisecondes : sans lui, « inconnu » serait des dizaines de fois plus rapide.
    expect(unknown).toBeGreaterThan(known * 0.4);
  });

  it("refuse (403) un compte suspendu, seulement après un bon mot de passe", async () => {
    const user = await createUser({ login: false });
    await testDb().user.update({ where: { id: user.id }, data: { status: "SUSPENDED" } });
    const wrong = await new ApiClient("198.51.100.24").post(LOGIN, { email: user.email, password: "Mauvais-mot-de-passe-1" });
    expect(wrong.status).toBe(401);
    const right = await new ApiClient("198.51.100.25").post(LOGIN, { email: user.email, password: user.password });
    expect(right.status).toBe(403);
    expect(right.body.error.code).toBe("ACCOUNT_SUSPENDED");
  });

  it("coupe immédiatement la session d'un compte suspendu", async () => {
    const user = await createUser();
    expect((await user.client.get(ME)).status).toBe(200);
    await testDb().user.update({ where: { id: user.id }, data: { status: "SUSPENDED" } });
    expect((await user.client.get(ME)).status).toBe(401);
  });

  it("remplace la session que le navigateur portait déjà (rotation) : l'ancien jeton ne marche plus", async () => {
    const user = await createUser();
    const oldToken = user.client.sessionToken!;
    const login = await user.client.post(LOGIN, { email: user.email, password: user.password });
    expect(login.status).toBe(200);
    expect(user.client.sessionToken).not.toBe(oldToken);

    const intruder = new ApiClient("198.51.100.30");
    intruder.sessionToken = oldToken;
    expect((await intruder.get(ME)).status).toBe(401);
    expect((await user.client.get(ME)).status).toBe(200);
  });

  it("garde l'ancienne organisation active : la nouvelle session ouvre sur la première organisation de l'utilisateur", async () => {
    const user = await createUser();
    const created = await user.client.post("/api/v1/organizations", { name: "Mon équipe" });
    expect(created.status).toBe(201);
    const fresh = new ApiClient("198.51.100.31");
    await fresh.post(LOGIN, { email: user.email, password: user.password });
    const me = await fresh.get(ME);
    expect(me.body.data.activeOrganizationId).toBe(created.body.data.organization.id);
  });
});

describe("blocage progressif après des échecs", () => {
  const wrong = (client: ApiClient, email: string) => client.post(LOGIN, { email, password: "Mauvais-mot-de-passe-1" });

  it("bloque le compte au 5e échec : même un bon mot de passe est alors refusé (429 + Retry-After)", async () => {
    const user = await createUser({ login: false });
    const client = new ApiClient("198.51.100.40");
    for (let i = 0; i < 5; i++) expect((await wrong(client, user.email)).status).toBe(401);

    const blocked = await client.post(LOGIN, { email: user.email, password: user.password });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
    const retry = Number(blocked.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(50);
    expect(retry).toBeLessThanOrEqual(60);
  });

  it("traite exactement pareil une adresse sans compte : même nombre d'essais avant le blocage (pas d'énumération)", async () => {
    const unknown = uniqueEmail("inconnu");
    const client = new ApiClient("198.51.100.41");
    for (let i = 0; i < 5; i++) expect((await wrong(client, unknown)).status).toBe(401);
    const blocked = await wrong(client, unknown);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("double la durée à chaque échec suivant (1 min, 2 min...) et la lève après une connexion réussie", async () => {
    const user = await createUser({ login: false });
    const client = new ApiClient("198.51.100.42");
    for (let i = 0; i < 5; i++) await wrong(client, user.email);

    // la minute est écoulée : un nouvel échec bloque 2 minutes
    await testDb().user.update({ where: { id: user.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await wrong(client, user.email)).status).toBe(401);
    const second = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(second.failedLoginCount).toBe(6);
    const seconds = (second.lockedUntil!.getTime() - Date.now()) / 1000;
    expect(seconds).toBeGreaterThan(110);
    expect(seconds).toBeLessThanOrEqual(120);

    await testDb().user.update({ where: { id: user.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await client.post(LOGIN, { email: user.email, password: user.password })).status).toBe(200);
    const reset = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(reset.failedLoginCount).toBe(0);
    expect(reset.lockedUntil).toBeNull();
  });

  it("n'attend jamais plus de 30 minutes", async () => {
    const user = await createUser({ login: false });
    await testDb().user.update({ where: { id: user.id }, data: { failedLoginCount: 30 } });
    expect((await wrong(new ApiClient("198.51.100.43"), user.email)).status).toBe(401);
    const stored = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect((stored.lockedUntil!.getTime() - Date.now()) / 1000).toBeLessThanOrEqual(1800);
  });

  it("limite aussi les connexions par adresse IP (30 par 15 minutes)", async () => {
    const client = new ApiClient("198.51.100.44");
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await client.post(LOGIN, { email: uniqueEmail("x"), password: "Mauvais-mot-de-passe-1" })).status;
    expect(last).toBe(429);
  });

  it("note les échecs et les blocages dans l'historique, avec l'IP, sans mot de passe", async () => {
    const user = await createUser({ login: false });
    const client = new ApiClient("198.51.100.45");
    for (let i = 0; i < 5; i++) await wrong(client, user.email);
    const logs = await testDb().activityLog.findMany({ where: { actorUserId: user.id, action: { startsWith: "auth." } }, orderBy: { createdAt: "asc" } });
    expect(logs.filter((log) => log.action === "auth.login_failed")).toHaveLength(4);
    expect(logs.filter((log) => log.action === "auth.login_locked")).toHaveLength(1);
    expect(logs.every((log) => log.ipAddress === "198.51.100.45")).toBe(true);
    expect(JSON.stringify(logs)).not.toMatch(/Mauvais-mot-de-passe|passwordHash/);
  });
});

describe("session courante", () => {
  it("donne le profil, les organisations et refuse sans cookie (401)", async () => {
    const user = await createUser();
    const me = await user.client.get(ME);
    expect(me.status).toBe(200);
    expect(me.body.data.user).toMatchObject({ id: user.id, email: user.email, name: user.name });
    expect(me.body.data.organizations).toEqual([]);

    const anonymous = await new ApiClient("198.51.100.50").get(ME);
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe("UNAUTHORIZED");
  });

  it("refuse un jeton falsifié, tronqué ou absurde", async () => {
    const user = await createUser();
    for (const token of [user.client.sessionToken!.slice(0, -1) + "x", "x".repeat(43), "", "a".repeat(500), "'; DROP TABLE \"Session\"; --"]) {
      const client = new ApiClient("198.51.100.51");
      client.sessionToken = token || undefined;
      expect((await client.get(ME)).status, token.slice(0, 20)).toBe(401);
    }
    expect(await testDb().session.count()).toBe(1);
  });

  it("expire après 7 jours sans activité et après 30 jours au total", async () => {
    const user = await createUser();
    await testDb().session.updateMany({ data: { lastSeenAt: new Date(Date.now() - 8 * 86_400_000) } });
    expect((await user.client.get(ME)).status).toBe(401);

    const second = await createUser();
    await testDb().session.updateMany({ where: { userId: second.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await second.client.get(ME)).status).toBe(401);
  });

  it("met à jour la dernière activité, au plus une fois toutes les 5 minutes", async () => {
    const user = await createUser();
    const old = new Date(Date.now() - 10 * 60_000);
    await testDb().session.updateMany({ where: { userId: user.id }, data: { lastSeenAt: old } });
    await user.client.get(ME);
    const touched = (await testDb().session.findFirstOrThrow({ where: { userId: user.id } })).lastSeenAt;
    expect(touched.getTime()).toBeGreaterThan(old.getTime() + 9 * 60_000);

    await user.client.get(ME);
    expect((await testDb().session.findFirstOrThrow({ where: { userId: user.id } })).lastSeenAt.getTime()).toBe(touched.getTime());
  });

  it("modifie le profil : seul le nom, et toute autre propriété est refusée", async () => {
    const user = await createUser();
    const renamed = await user.client.patch(ME, { name: "  Camille   Dupont " });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.user.name).toBe("Camille Dupont");

    for (const extra of [{ role: "SUPER_ADMIN" }, { platformRole: "SUPER_ADMIN" }, { isSuperAdmin: true }, { isAdmin: true }, { email: "autre@exemple.fr" }, { tenantId: "x" }, { permissions: ["*"] }, { emailVerifiedAt: null }]) {
      const response = await user.client.patch(ME, { name: "Camille Dupont", ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
    }
    const stored = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.platformRole).toBe("USER");
    expect(stored.email).toBe(user.email);
    expect(stored.name).toBe("Camille Dupont");
  });
});

describe("déconnexion", () => {
  it("révoque la session, efface le cookie et note l'événement", async () => {
    const user = await createUser();
    const token = user.client.sessionToken!;
    const response = await user.client.post("/api/v1/auth/logout");
    expect(response.status).toBe(200);
    expect(response.setCookies.some((line) => /^docdoc_session=;/.test(line) && /Max-Age=0/i.test(line))).toBe(true);
    expect(user.client.sessionToken).toBeUndefined();

    const replay = new ApiClient("198.51.100.60");
    replay.sessionToken = token;
    expect((await replay.get(ME)).status).toBe(401);
    expect((await testDb().session.findFirstOrThrow({ where: { userId: user.id } })).revokedAt).not.toBeNull();
    expect(await testDb().activityLog.count({ where: { actorUserId: user.id, action: "auth.logout" } })).toBe(1);
  });

  it("exige une session (401) et l'origine de l'application (403)", async () => {
    expect((await new ApiClient("198.51.100.61").post("/api/v1/auth/logout")).status).toBe(401);
    const user = await createUser();
    expect((await user.client.post("/api/v1/auth/logout", undefined, { origin: "https://evil.example" })).status).toBe(403);
    expect((await user.client.get(ME)).status).toBe(200); // la requête forgée n'a rien déconnecté
  });
});

describe("gestion des sessions", () => {
  async function twoSessions() {
    const user = await createUser();
    const other = new ApiClient("198.51.100.70", "autre-navigateur/2.0");
    await other.post(LOGIN, { email: user.email, password: user.password });
    return { user, other };
  }

  it("liste les sessions actives, marque la courante, sans jamais exposer de jeton", async () => {
    const { user } = await twoSessions();
    const response = await user.client.get("/api/v1/auth/sessions");
    expect(response.status).toBe(200);
    const sessions = response.body.data.sessions;
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((session: { current: boolean }) => session.current)).toHaveLength(1);
    expect(sessions.map((session: { userAgent: string }) => session.userAgent)).toContain("autre-navigateur/2.0");
    expect(JSON.stringify(response.body)).not.toMatch(/tokenHash|token/);
    expect(Object.keys(sessions[0]).sort()).toEqual(["createdAt", "current", "expiresAt", "id", "ipAddress", "lastSeenAt", "userAgent"]);
  });

  it("révoque une autre session : cet appareil est déconnecté, celui-ci reste connecté", async () => {
    const { user, other } = await twoSessions();
    const list = await user.client.get("/api/v1/auth/sessions");
    const otherId = list.body.data.sessions.find((session: { current: boolean }) => !session.current).id;

    const revoked = await user.client.delete(`/api/v1/auth/sessions/${otherId}`);
    expect(revoked.status).toBe(200);
    expect(revoked.setCookies).toHaveLength(0);
    expect((await other.get(ME)).status).toBe(401);
    expect((await user.client.get(ME)).status).toBe(200);
  });

  it("révoquer sa propre session la termine et efface le cookie", async () => {
    const { user } = await twoSessions();
    const list = await user.client.get("/api/v1/auth/sessions");
    const currentId = list.body.data.sessions.find((session: { current: boolean }) => session.current).id;
    const response = await user.client.delete(`/api/v1/auth/sessions/${currentId}`);
    expect(response.status).toBe(200);
    expect(user.client.sessionToken).toBeUndefined();
  });

  it("répond 404 pour la session d'un AUTRE utilisateur, et ne la révoque pas", async () => {
    const alice = await createUser();
    const bob = await createUser();
    const bobSession = await testDb().session.findFirstOrThrow({ where: { userId: bob.id } });

    const attempt = await alice.client.delete(`/api/v1/auth/sessions/${bobSession.id}`);
    expect(attempt.status).toBe(404);
    expect((await testDb().session.findUniqueOrThrow({ where: { id: bobSession.id } })).revokedAt).toBeNull();
    expect((await bob.client.get(ME)).status).toBe(200);

    // même réponse qu'une session qui n'existe pas
    const unknown = await alice.client.delete("/api/v1/auth/sessions/00000000-0000-4000-8000-000000000000");
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual(attempt.body);
  });

  it("refuse un identifiant de session qui n'est pas un UUID (422)", async () => {
    const user = await createUser();
    expect((await user.client.delete("/api/v1/auth/sessions/pas-un-uuid")).status).toBe(422);
  });

  it("déconnecte partout, session courante comprise", async () => {
    const { user, other } = await twoSessions();
    const response = await user.client.delete("/api/v1/auth/sessions");
    expect(response.status).toBe(200);
    expect(response.body.data.revoked).toBe(2);
    expect((await other.get(ME)).status).toBe(401);
    expect(user.client.sessionToken).toBeUndefined();
    expect(await testDb().session.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
  });
});
