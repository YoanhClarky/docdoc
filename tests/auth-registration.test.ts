import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { sha256 } from "@/server/lib/crypto";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { PASSWORD, createUser, freshState, lastCode, mailbox, shutdown, uniqueEmail } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

const REGISTER = "/api/v1/auth/register";
const VERIFY = "/api/v1/auth/verify-email";

describe("inscription", () => {
  it("crée le compte, stocke un hachage Argon2id (jamais le mot de passe) et envoie un code à 6 chiffres", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    const response = await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });

    expect(response.status).toBe(202);
    expect(response.body.success).toBe(true);

    const user = await testDb().user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(JSON.stringify(user)).not.toContain(PASSWORD);
    expect(user.emailVerifiedAt).toBeNull();
    expect(user.platformRole).toBe("USER");
    expect(user.status).toBe("ACTIVE");

    expect(mailbox.to(email)).toHaveLength(1);
    expect(lastCode(email)).toMatch(/^\d{6}$/);
  });

  it("stocke le code en HMAC (jamais en clair) avec 10 minutes de validité", async () => {
    const email = uniqueEmail();
    await new ApiClient().post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    const code = lastCode(email);
    const stored = await testDb().oneTimeCode.findFirstOrThrow({ where: { user: { email } } });
    expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.codeHash).not.toBe(sha256(code)); // pas un simple SHA-256, que l'on retrouverait en une milliseconde
    expect(stored.codeHash).not.toContain(code);
    const minutes = (stored.expiresAt.getTime() - stored.createdAt.getTime()) / 60_000;
    expect(minutes).toBeGreaterThan(9.9);
    expect(minutes).toBeLessThan(10.1);
  });

  it("range l'adresse en minuscules : on se connecte avec n'importe quelle casse", async () => {
    const user = await createUser({ email: "Camille.Martin@Exemple.FR", login: false });
    const stored = await testDb().user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.email).toBe("camille.martin@exemple.fr");
    const login = await new ApiClient("198.51.100.200").post("/api/v1/auth/login", { email: "CAMILLE.MARTIN@EXEMPLE.FR", password: PASSWORD });
    expect(login.status).toBe(200);
  });

  it("répond exactement pareil quand l'adresse est déjà inscrite (pas d'énumération)", async () => {
    const taken = await createUser({ login: false });
    const fresh = uniqueEmail();

    const forNew = await new ApiClient("198.51.100.1").post(REGISTER, { email: fresh, password: PASSWORD, name: "Autre Personne" });
    const forTaken = await new ApiClient("198.51.100.2").post(REGISTER, { email: taken.email, password: PASSWORD, name: "Autre Personne" });

    expect(forTaken.status).toBe(forNew.status);
    expect(forTaken.body).toEqual(forNew.body);
    expect(await testDb().user.count({ where: { email: taken.email } })).toBe(1);
  });

  it("prévient le vrai propriétaire par e-mail quand quelqu'un tente de s'inscrire avec son adresse", async () => {
    const owner = await createUser({ login: false, name: "Camille Martin" });
    mailbox.clear();
    await new ApiClient("198.51.100.3").post(REGISTER, { email: owner.email, password: PASSWORD, name: "Intrus" });
    const [notice] = mailbox.to(owner.email);
    expect(notice?.subject).toMatch(/tentative d'inscription/i);
    expect(notice?.text).not.toMatch(/\d{6}/); // aucun code : il ne donne aucun accès
  });

  it("refuse les mots de passe faibles (422 WEAK_PASSWORD) avant de créer quoi que ce soit", async () => {
    for (const password of ["court", "motdepasse123", "aaaaaaaaaaaa"]) {
      const response = await new ApiClient().post(REGISTER, { email: uniqueEmail(), password, name: "Camille Martin" });
      expect(response.status).toBe(422);
      expect(response.body.error.code).toBe("WEAK_PASSWORD");
    }
    expect(await testDb().user.count()).toBe(0);
  });

  it("REFUSE (422) toute propriété sensible envoyée par le client, au lieu de l'ignorer", async () => {
    const base = { email: uniqueEmail(), password: PASSWORD, name: "Camille Martin" };
    for (const extra of [
      { role: "SUPER_ADMIN" },
      { platformRole: "SUPER_ADMIN" },
      { isAdmin: true },
      { isSuperAdmin: true },
      { tenantId: "00000000-0000-4000-8000-000000000000" },
      { subscriptionPlan: "ENTERPRISE" },
      { storageLimit: 999999999999 },
      { storageUsed: 0 },
      { permissions: ["*"] },
      { emailVerifiedAt: "2020-01-01T00:00:00Z" },
    ]) {
      const response = await new ApiClient().post(REGISTER, { ...base, ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect(await testDb().user.count()).toBe(0);
  });

  it("valide la forme des données", async () => {
    const attempt = (body: unknown) => new ApiClient().post(REGISTER, body);
    expect((await attempt({ email: "pas-un-email", password: PASSWORD, name: "Camille" })).status).toBe(422);
    expect((await attempt({ email: uniqueEmail(), password: PASSWORD })).status).toBe(422);
    expect((await attempt({ email: uniqueEmail(), password: PASSWORD, name: "A" })).status).toBe(422);
    expect((await attempt({ email: uniqueEmail(), password: 12345678901234, name: "Camille" })).status).toBe(422);
    expect((await attempt({ email: ["a@b.fr"], password: PASSWORD, name: "Camille" })).status).toBe(422);
    expect((await attempt(null)).status).toBe(422);
    expect((await attempt([])).status).toBe(422);
  });

  it("limite à 3 inscriptions par heure pour une même adresse, et à 10 par heure pour une même IP", async () => {
    const email = uniqueEmail();
    for (let i = 0; i < 3; i++) {
      const response = await new ApiClient(`198.51.100.${10 + i}`).post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
      expect(response.status).toBe(202);
    }
    const blocked = await new ApiClient("198.51.100.99").post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);

    const sameIp = new ApiClient("198.51.100.150");
    for (let i = 0; i < 10; i++) expect((await sameIp.post(REGISTER, { email: uniqueEmail(), password: PASSWORD, name: "Camille Martin" })).status).toBe(202);
    expect((await sameIp.post(REGISTER, { email: uniqueEmail(), password: PASSWORD, name: "Camille Martin" })).status).toBe(429);
  });
});

describe("vérification de l'adresse (code par e-mail)", () => {
  it("valide le compte avec le bon code, une seule fois", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    const code = lastCode(email);

    const first = await client.post(VERIFY, { email, code });
    expect(first.status).toBe(200);
    expect((await testDb().user.findUniqueOrThrow({ where: { email } })).emailVerifiedAt).not.toBeNull();

    const replay = await client.post(VERIFY, { email, code });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("INVALID_CODE");
  });

  it("refuse un mauvais code et ne dit pas pourquoi (même réponse pour une adresse inconnue)", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    const real = lastCode(email);
    const wrong = real === "000000" ? "111111" : "000000";

    const wrongCode = await client.post(VERIFY, { email, code: wrong });
    const unknown = await client.post(VERIFY, { email: uniqueEmail("inconnu"), code: wrong });
    expect(wrongCode.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(unknown.body).toEqual(wrongCode.body);
    expect((await testDb().user.findUniqueOrThrow({ where: { email } })).emailVerifiedAt).toBeNull();
  });

  it("bloque le code après 5 essais ratés, même si le sixième est le bon", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    const real = lastCode(email);
    const wrong = real === "000000" ? "111111" : "000000";

    for (let i = 0; i < 5; i++) expect((await client.post(VERIFY, { email, code: wrong })).status).toBe(400);
    expect((await client.post(VERIFY, { email, code: real })).status).toBe(400);
    expect((await testDb().user.findUniqueOrThrow({ where: { email } })).emailVerifiedAt).toBeNull();
  });

  it("refuse un code expiré", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    await testDb().oneTimeCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await client.post(VERIFY, { email, code: lastCode(email) })).status).toBe(400);
  });

  it("compte les essais en base : 8 tentatives simultanées ne dépassent pas la limite de 5", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    const real = lastCode(email);
    const wrong = real === "000000" ? "111111" : "000000";

    await Promise.all(Array.from({ length: 8 }, () => new ApiClient("198.51.100.77").post(VERIFY, { email, code: wrong })));
    const stored = await testDb().oneTimeCode.findFirstOrThrow({ where: { user: { email } } });
    expect(stored.attempts).toBe(5);
  });

  it("refuse un code qui n'a pas 6 chiffres (422)", async () => {
    const client = new ApiClient();
    for (const code of ["12345", "1234567", "abcdef", "12 456", ""]) {
      expect((await client.post(VERIFY, { email: uniqueEmail(), code })).status, code).toBe(422);
    }
  });

  it("renvoie un code (un par minute au plus) sans révéler si l'adresse existe", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    expect(mailbox.to(email)).toHaveLength(1);

    const tooSoon = await client.post("/api/v1/auth/resend-verification", { email });
    expect(tooSoon.status).toBe(202);
    expect(mailbox.to(email)).toHaveLength(1); // le délai d'une minute n'est pas écoulé

    await testDb().oneTimeCode.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
    const later = await client.post("/api/v1/auth/resend-verification", { email });
    expect(later.body).toEqual(tooSoon.body);
    expect(mailbox.to(email)).toHaveLength(2);

    // l'ancien code ne marche plus, le nouveau oui
    const unknown = await client.post("/api/v1/auth/resend-verification", { email: uniqueEmail("inconnu") });
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(tooSoon.body);
    expect((await client.post(VERIFY, { email, code: lastCode(email) })).status).toBe(200);
  });

  it("n'envoie jamais plus de 5 codes par heure à la même personne", async () => {
    const email = uniqueEmail();
    const client = new ApiClient();
    await client.post(REGISTER, { email, password: PASSWORD, name: "Camille Martin" });
    for (let i = 0; i < 8; i++) {
      await testDb().oneTimeCode.updateMany({ where: { user: { email } }, data: { createdAt: new Date(Date.now() - 120_000) } });
      await new ApiClient(`198.51.100.${30 + i}`).post("/api/v1/auth/resend-verification", { email });
    }
    expect(await testDb().oneTimeCode.count({ where: { user: { email }, createdAt: { gt: new Date(Date.now() - 3_600_000) } } })).toBeLessThanOrEqual(5);
  });
});

describe("protocole HTTP des routes", () => {
  it("refuse (403) toute requête qui modifie quelque chose sans l'en-tête Origin de l'application (CSRF)", async () => {
    const body = { email: uniqueEmail(), password: PASSWORD, name: "Camille Martin" };
    for (const origin of [null, "https://evil.example", "http://localhost:3001", "http://localhost:3000.evil.example", "null"]) {
      const response = await new ApiClient().post(REGISTER, body, { origin });
      expect(response.status, String(origin)).toBe(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    }
    expect(await testDb().user.count()).toBe(0);
  });

  it("exige du JSON (400) et refuse un JSON invalide (400)", async () => {
    const client = new ApiClient();
    const notJson = await client.post(REGISTER, undefined, { rawBody: "email=a@b.fr", headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect(notJson.status).toBe(400);
    expect(notJson.body.error.code).toBe("INVALID_REQUEST");
    const broken = await client.post(REGISTER, undefined, { rawBody: '{"email": ' });
    expect(broken.status).toBe(400);
    const empty = await client.post(REGISTER, undefined, { rawBody: "" });
    expect(empty.status).toBe(400);
  });

  it("refuse un corps de plus de 64 Ko (413) sans le lire en entier", async () => {
    const response = await new ApiClient().post(REGISTER, undefined, { rawBody: JSON.stringify({ email: "a@b.fr", password: "x".repeat(70_000), name: "x" }) });
    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("répond toujours dans le même format, avec des en-têtes de sécurité et un identifiant de requête", async () => {
    const ok = await new ApiClient().post(REGISTER, { email: uniqueEmail(), password: PASSWORD, name: "Camille Martin" });
    expect(ok.body).toEqual({ success: true, data: expect.any(Object), meta: {} });
    const failure = await new ApiClient().post(REGISTER, { nope: 1 });
    expect(failure.body).toEqual({ success: false, error: { code: "VALIDATION_ERROR", message: expect.any(String), details: expect.any(Array) } });

    for (const response of [ok, failure]) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
      expect(response.headers.get("access-control-allow-origin")).toBeNull(); // pas de CORS : même origine seulement
    }
  });

  it("répond 405 à une méthode non prévue", async () => {
    const response = await new ApiClient().get(REGISTER);
    expect(response.status).toBe(405);
  });
});
