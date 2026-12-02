import { Writable } from "node:stream";

import { NextRequest } from "next/server";
import pino from "pino";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { ok, publicRoute, sessionRoute, type RouteHandler } from "@/server/http/define-route";
import { clientIp } from "@/server/http/request";
import { AppError } from "@/server/lib/errors";
import { REDACTED_PATHS } from "@/server/lib/logger";
import { createSession } from "@/server/modules/auth/session.service";

import { testDb } from "./helpers/db";
import { PASSWORD, createUser, freshState, shutdown } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

/** Appelle directement un handler de route déclaré avec publicRoute / sessionRoute. */
function call(route: RouteHandler, options: { method?: string; body?: unknown; rawBody?: string | ReadableStream; headers?: Record<string, string>; origin?: string | null; ip?: string | null; cookie?: string; path?: string } = {}) {
  const headers = new Headers(options.headers);
  if (options.ip !== null) headers.set("x-real-ip", options.ip ?? "203.0.113.50");
  const method = options.method ?? "POST";
  if (method !== "GET" && options.origin !== null) headers.set("origin", options.origin ?? "http://localhost:3000");
  if (options.cookie) headers.set("cookie", options.cookie);
  const hasBody = options.body !== undefined || options.rawBody !== undefined;
  if (hasBody && !headers.has("content-type")) headers.set("content-type", "application/json");
  const init: NonNullable<ConstructorParameters<typeof NextRequest>[1]> & { duplex?: "half" } = { method, headers, body: (options.rawBody as BodyInit | undefined) ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined) };
  if (options.rawBody instanceof ReadableStream) init.duplex = "half";
  return route(new NextRequest(`http://localhost:3000${options.path ?? "/api/v1/test"}`, init), { params: Promise.resolve({}) });
}

describe("réponses et erreurs", () => {
  it("transforme une erreur inconnue en 500 générique, sans trace, sans message interne, avec un identifiant de requête", async () => {
    const route = publicRoute({
      handler: async () => {
        throw new Error('select * from "User" where password = \'secret-interne\' -- stack at /srv/docdoc/server/x.ts:12');
      },
    });
    const response = await call(route);
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(JSON.parse(text)).toEqual({ success: false, error: { code: "INTERNAL_SERVER_ERROR", message: "Une erreur interne est survenue. Réessayez plus tard." } });
    expect(text).not.toMatch(/secret-interne|select|stack|srv|\.ts/);
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("laisse passer les interruptions internes de Next.js au lieu de les transformer en 500", async () => {
    const { notFound } = await import("next/navigation");
    const route = publicRoute({ handler: async () => notFound() });
    // Next.js attrape cette exception pour répondre lui-même : si le cadre l'avalait, la route répondrait 500.
    await expect(call(route)).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_HTTP_ERROR_FALLBACK") });
  });

  it("renvoie une AppError avec son statut, ses détails et Retry-After", async () => {
    const route = publicRoute({
      handler: async () => {
        throw new AppError("SUBSCRIPTION_LIMIT_REACHED", "Limite atteinte.", 403, { details: { limit: 2 }, retryAfterSeconds: 42 });
      },
    });
    const response = await call(route);
    expect(response.status).toBe(403);
    expect(response.headers.get("retry-after")).toBe("42");
    expect(await response.json()).toEqual({ success: false, error: { code: "SUBSCRIPTION_LIMIT_REACHED", message: "Limite atteinte.", details: { limit: 2 } } });
  });

  it("sérialise les tailles BigInt en nombres, ou en texte au-delà de la précision sûre", async () => {
    const route = publicRoute({ handler: async () => ok({ small: BigInt(500) * BigInt(1024 ** 2), huge: BigInt("9007199254740993"), negative: BigInt(-5) }) });
    const body = await (await call(route)).json();
    expect(body.data).toEqual({ small: 524288000, huge: "9007199254740993", negative: -5 });
  });

  it("valide paramètres, requête et corps (422) avec le chemin de chaque erreur, en français", async () => {
    const route = publicRoute({
      params: z.strictObject({}),
      query: z.strictObject({ page: z.coerce.number().int().min(1) }),
      body: z.strictObject({ name: z.string().min(3) }),
      handler: async () => ok({}),
    });
    const response = await call(route, { body: { name: "a", intrus: 1 }, path: "/api/v1/test?page=0" });
    const body = await response.json();
    expect(response.status).toBe(422);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(Array.isArray(body.error.details)).toBe(true);

    const queryError = await call(route, { body: { name: "abc" }, path: "/api/v1/test?page=0" });
    expect((await queryError.json()).error.details[0].path).toBe("page");
    expect((await call(route, { body: { name: "abc" }, path: "/api/v1/test?page=1&autre=2" })).status).toBe(422); // paramètre inconnu refusé
    expect((await call(route, { body: { name: "abc" }, path: "/api/v1/test?page=1" })).status).toBe(200);
  });

  it("ne lit jamais un corps de plus de 64 Ko, même sans Content-Length (flux)", async () => {
    let handled = false;
    const route = publicRoute({ body: z.unknown(), handler: async () => { handled = true; return ok({}); } });
    const chunk = new TextEncoder().encode("x".repeat(10_000));
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":"'));
        for (let i = 0; i < 10; i++) controller.enqueue(chunk);
        controller.enqueue(new TextEncoder().encode('"}'));
        controller.close();
      },
    });
    const response = await call(route, { rawBody: stream });
    expect(response.status).toBe(413);
    expect(handled).toBe(false);
  });

  it("n'exécute le service qu'après toutes les validations", async () => {
    let handled = 0;
    const route = sessionRoute({ body: z.strictObject({ a: z.string() }), handler: async () => { handled++; return ok({}); } });
    await call(route, { body: { a: "x" } }); // pas de session : 401
    await call(route, { body: { a: 1 }, origin: "https://evil.example" }); // mauvaise origine : 403
    expect(handled).toBe(0);
  });
});

describe("limites de débit", () => {
  it("compte par adresse IP, et regroupe les adresses IPv6 d'un même /64", async () => {
    const route = publicRoute({ ipLimits: [{ name: "test-ip", limit: 2, windowSeconds: 60 }], handler: async () => ok({}) });
    expect((await call(route, { ip: "203.0.113.1" })).status).toBe(200);
    expect((await call(route, { ip: "203.0.113.1" })).status).toBe(200);
    expect((await call(route, { ip: "203.0.113.1" })).status).toBe(429);
    expect((await call(route, { ip: "203.0.113.2" })).status).toBe(200); // une autre adresse a son propre compte

    const v6 = publicRoute({ ipLimits: [{ name: "test-v6", limit: 2, windowSeconds: 60 }], handler: async () => ok({}) });
    expect((await call(v6, { ip: "2001:db8:aaaa:1::1" })).status).toBe(200);
    expect((await call(v6, { ip: "2001:db8:aaaa:1:ffff::2" })).status).toBe(200);
    expect((await call(v6, { ip: "2001:db8:aaaa:1:1:2:3:4" })).status).toBe(429); // même /64 : même visiteur
    expect((await call(v6, { ip: "2001:db8:aaaa:2::1" })).status).toBe(200);
  });

  it("applique les limites par clé métier même quand l'adresse IP est inconnue", async () => {
    const route = publicRoute({ body: z.strictObject({ email: z.string() }), limits: ({ body }) => [{ name: "test-email", key: body.email, limit: 1, windowSeconds: 60 }], handler: async () => ok({}) });
    expect((await call(route, { body: { email: "a@b.fr" }, ip: null })).status).toBe(200);
    expect((await call(route, { body: { email: "a@b.fr" }, ip: null })).status).toBe(429);
  });

  it("ne se fie qu'à l'en-tête d'IP configuré (jamais x-forwarded-for, qui se falsifie) et ignore les valeurs invalides", () => {
    const ip = (headers: Record<string, string>) => clientIp(new Headers(headers));
    expect(ip({ "x-real-ip": "203.0.113.9" })).toBe("203.0.113.9");
    expect(ip({ "x-real-ip": "203.0.113.9, 10.0.0.1" })).toBe("203.0.113.9");
    expect(ip({ "x-forwarded-for": "203.0.113.9" })).toBeNull();
    expect(ip({ "x-real-ip": "pas-une-ip" })).toBeNull();
    expect(ip({ "x-real-ip": "999.1.1.1" })).toBeNull();
    expect(ip({ "x-real-ip": "<script>" })).toBeNull();
    expect(ip({})).toBeNull();
    expect(ip({ "x-real-ip": "2001:db8::1" })).toBe("2001:db8::1");
  });
});

describe("routes à session", () => {
  const route = sessionRoute({ requireVerifiedEmail: true, handler: async ({ auth }) => ok({ id: auth.user.id }) });

  it("répondent 401 sans cookie, avec un cookie invalide, ou après la révocation", async () => {
    expect((await call(route, { method: "GET" })).status).toBe(401);
    expect((await call(route, { method: "GET", cookie: "docdoc_session=faux" })).status).toBe(401);

    const user = await createUser({ login: false });
    const { token } = await createSession(testDb(), { userId: user.id, client: { ip: null, userAgent: null } });
    expect((await call(route, { method: "GET", cookie: `docdoc_session=${token}` })).status).toBe(200);
    await testDb().session.updateMany({ data: { revokedAt: new Date() } });
    expect((await call(route, { method: "GET", cookie: `docdoc_session=${token}` })).status).toBe(401);
  });

  it("exigent un e-mail vérifié quand la route le demande (403)", async () => {
    const user = await createUser({ login: false });
    await testDb().user.update({ where: { id: user.id }, data: { emailVerifiedAt: null } });
    const { token } = await createSession(testDb(), { userId: user.id, client: { ip: null, userAgent: null } });
    const response = await call(route, { method: "GET", cookie: `docdoc_session=${token}` });
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("EMAIL_NOT_VERIFIED");
  });

  it("posent et effacent le cookie de session avec les bons attributs", async () => {
    const setter = publicRoute({ handler: async () => ok({}, { cookies: [{ type: "set-session", token: "jeton-de-test", expiresAt: new Date("2030-01-01T00:00:00Z") }] }) });
    const cookie = (await call(setter)).headers.getSetCookie()[0]!;
    expect(cookie).toMatch(/^docdoc_session=jeton-de-test;/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Expires=/i);

    const clearer = publicRoute({ handler: async () => ok({}, { cookies: [{ type: "clear-session" }] }) });
    expect((await call(clearer)).headers.getSetCookie()[0]).toMatch(/^docdoc_session=;.*Max-Age=0/i);
  });
});

describe("journal", () => {
  it("masque les mots de passe, jetons, codes, secrets et cookies même s'ils y sont écrits par erreur", () => {
    const lines: string[] = [];
    const stream = new Writable({ write(chunk, _encoding, done) { lines.push(chunk.toString()); done(); } });
    const logger = pino({ redact: { paths: REDACTED_PATHS, censor: "[masqué]" } }, stream);

    logger.info({ password: "p@ss-en-clair", newPassword: "n@uveau", token: "jeton-en-clair", code: "123456", secret: "secret-en-clair", passwordHash: "$argon2id$x", cookie: "docdoc_session=abc", headers: { authorization: "Bearer xyz", cookie: "docdoc_session=def" } }, "test");
    logger.info({ body: { password: "imbriqué-en-clair", token: "jeton-imbriqué", currentPassword: "ancien-en-clair" } }, "test");
    logger.info({ userId: "id-visible", requestId: "req-visible" }, "test");

    const output = lines.join("");
    for (const secret of ["p@ss-en-clair", "n@uveau", "jeton-en-clair", "123456", "secret-en-clair", "$argon2id$x", "docdoc_session=abc", "Bearer xyz", "docdoc_session=def", "imbriqué-en-clair", "jeton-imbriqué", "ancien-en-clair"]) {
      expect(output, secret).not.toContain(secret);
    }
    expect(output).toContain("id-visible");
    expect(output).toContain("[masqué]");
  });

  it("une requête réelle (connexion) n'écrit jamais le mot de passe dans la base ni dans l'historique", async () => {
    const user = await createUser();
    expect(JSON.stringify(await testDb().activityLog.findMany())).not.toContain(PASSWORD);
    expect(JSON.stringify(await testDb().session.findMany())).not.toContain(PASSWORD);
    expect(JSON.stringify(await testDb().user.findMany())).not.toContain(PASSWORD);
    expect(user.id).toBeTruthy();
  });
});
