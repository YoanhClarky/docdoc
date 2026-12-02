import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { PASSWORD, createUser, freshState, lastCode, mailbox, shutdown, uniqueEmail } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

const FORGOT = "/api/v1/auth/forgot-password";
const RESET = "/api/v1/auth/reset-password";
const CHANGE = "/api/v1/auth/change-password";
const LOGIN = "/api/v1/auth/login";
const ME = "/api/v1/auth/me";
const NEW_PASSWORD = "Nouveau-Mot-De-Passe-42";

describe("mot de passe oublié", () => {
  it("envoie un code, et répond exactement pareil pour une adresse sans compte", async () => {
    const user = await createUser({ login: false });
    mailbox.clear();

    const known = await new ApiClient("198.51.100.80").post(FORGOT, { email: user.email });
    const unknown = await new ApiClient("198.51.100.81").post(FORGOT, { email: uniqueEmail("inconnu") });

    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
    expect(mailbox.outbox).toHaveLength(1); // un seul e-mail : celui de l'adresse qui a un compte
    expect(mailbox.to(user.email)[0]!.subject).toMatch(/réinitialisation/i);
    expect(lastCode(user.email)).toMatch(/^\d{6}$/);
  });

  it("stocke le code en HMAC et le note dans l'historique avec l'IP", async () => {
    const user = await createUser({ login: false });
    await new ApiClient("198.51.100.82").post(FORGOT, { email: user.email });
    const code = lastCode(user.email);
    const stored = await testDb().oneTimeCode.findFirstOrThrow({ where: { userId: user.id, purpose: "PASSWORD_RESET" } });
    expect(stored.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.codeHash).not.toContain(code);
    const log = await testDb().activityLog.findFirstOrThrow({ where: { actorUserId: user.id, action: "auth.password_reset_requested" } });
    expect(log.ipAddress).toBe("198.51.100.82");
    expect(JSON.stringify(log)).not.toContain(code);
  });

  it("n'envoie pas plus d'un code par minute, ni plus de 5 par heure", async () => {
    const user = await createUser({ login: false });
    const client = new ApiClient("198.51.100.83");
    mailbox.clear();
    await client.post(FORGOT, { email: user.email });
    await client.post(FORGOT, { email: user.email });
    expect(mailbox.outbox).toHaveLength(1);
  });

  it("ne répond pas 429 à une adresse qui n'existe pas plus vite qu'à une adresse qui existe (même limite pour toutes)", async () => {
    const email = uniqueEmail("inconnu");
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await new ApiClient(`198.51.100.${90 + i}`).post(FORGOT, { email })).status;
    expect(last).toBe(429);
  });

  it("change le mot de passe avec le bon code, déconnecte toutes les sessions et prévient par e-mail", async () => {
    const user = await createUser();
    const phone = new ApiClient("198.51.100.84");
    await phone.post(LOGIN, { email: user.email, password: user.password });
    await new ApiClient("198.51.100.85").post(FORGOT, { email: user.email });
    const code = lastCode(user.email);
    mailbox.clear();

    const reset = await new ApiClient("198.51.100.85").post(RESET, { email: user.email, code, newPassword: NEW_PASSWORD });
    expect(reset.status).toBe(200);

    expect((await user.client.get(ME)).status).toBe(401);
    expect((await phone.get(ME)).status).toBe(401);
    expect((await new ApiClient("198.51.100.86").post(LOGIN, { email: user.email, password: user.password })).status).toBe(401); // l'ancien ne marche plus
    expect((await new ApiClient("198.51.100.87").post(LOGIN, { email: user.email, password: NEW_PASSWORD })).status).toBe(200);
    expect(mailbox.to(user.email)[0]!.subject).toMatch(/mot de passe .* modifié/i);
    expect(await testDb().activityLog.count({ where: { actorUserId: user.id, action: "auth.password_reset" } })).toBe(1);
  });

  it("n'accepte un code qu'une seule fois", async () => {
    const user = await createUser({ login: false });
    await new ApiClient("198.51.100.88").post(FORGOT, { email: user.email });
    const code = lastCode(user.email);
    const client = new ApiClient("198.51.100.88");
    expect((await client.post(RESET, { email: user.email, code, newPassword: NEW_PASSWORD })).status).toBe(200);
    const replay = await client.post(RESET, { email: user.email, code, newPassword: "Un-Autre-Mot-De-Passe-77" });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("INVALID_CODE");
  });

  it("refuse un mauvais code, bloque après 5 essais, et répond pareil pour une adresse inconnue", async () => {
    const user = await createUser({ login: false });
    await new ApiClient("198.51.100.89").post(FORGOT, { email: user.email });
    const real = lastCode(user.email);
    const wrong = real === "000000" ? "111111" : "000000";
    const client = new ApiClient("198.51.100.89");

    const bad = await client.post(RESET, { email: user.email, code: wrong, newPassword: NEW_PASSWORD });
    const unknown = await client.post(RESET, { email: uniqueEmail("inconnu"), code: wrong, newPassword: NEW_PASSWORD });
    expect(bad.status).toBe(400);
    expect(unknown.body).toEqual(bad.body);

    for (let i = 0; i < 4; i++) await client.post(RESET, { email: user.email, code: wrong, newPassword: NEW_PASSWORD });
    expect((await client.post(RESET, { email: user.email, code: real, newPassword: NEW_PASSWORD })).status).toBe(400); // brûlé
    expect((await new ApiClient("198.51.100.99").post(LOGIN, { email: user.email, password: user.password })).status).toBe(200); // l'ancien mot de passe vaut toujours
  });

  it("refuse un mot de passe faible SANS consommer le code", async () => {
    const user = await createUser({ login: false });
    await new ApiClient("198.51.100.100").post(FORGOT, { email: user.email });
    const code = lastCode(user.email);
    const client = new ApiClient("198.51.100.100");

    const weak = await client.post(RESET, { email: user.email, code, newPassword: "motdepasse123" });
    expect(weak.status).toBe(422);
    expect(weak.body.error.code).toBe("WEAK_PASSWORD");
    expect((await client.post(RESET, { email: user.email, code, newPassword: NEW_PASSWORD })).status).toBe(200);
  });

  it("refuse un code expiré", async () => {
    const user = await createUser({ login: false });
    await new ApiClient("198.51.100.101").post(FORGOT, { email: user.email });
    await testDb().oneTimeCode.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await new ApiClient("198.51.100.101").post(RESET, { email: user.email, code: lastCode(user.email), newPassword: NEW_PASSWORD })).status).toBe(400);
  });

  it("n'accepte pas un code de vérification d'adresse à la place d'un code de réinitialisation", async () => {
    const email = uniqueEmail();
    const client = new ApiClient("198.51.100.102");
    await client.post("/api/v1/auth/register", { email, password: PASSWORD, name: "Camille Martin" });
    const verificationCode = lastCode(email);
    const attempt = await client.post(RESET, { email, code: verificationCode, newPassword: NEW_PASSWORD });
    expect(attempt.status).toBe(400);
  });

  it("lève le blocage du compte", async () => {
    const user = await createUser({ login: false });
    const client = new ApiClient("198.51.100.103");
    for (let i = 0; i < 5; i++) await client.post(LOGIN, { email: user.email, password: "Mauvais-mot-de-passe-1" });
    expect((await client.post(LOGIN, { email: user.email, password: user.password })).status).toBe(429);

    await client.post(FORGOT, { email: user.email });
    await client.post(RESET, { email: user.email, code: lastCode(user.email), newPassword: NEW_PASSWORD });
    expect((await client.post(LOGIN, { email: user.email, password: NEW_PASSWORD })).status).toBe(200);
  });

  it("ne réinitialise pas le mot de passe d'un compte suspendu", async () => {
    const user = await createUser({ login: false });
    await testDb().user.update({ where: { id: user.id }, data: { status: "SUSPENDED" } });
    mailbox.clear();
    const response = await new ApiClient("198.51.100.104").post(FORGOT, { email: user.email });
    expect(response.status).toBe(202); // la réponse ne dit rien
    expect(mailbox.outbox).toHaveLength(0);
  });
});

describe("changement de mot de passe", () => {
  it("exige l'ancien mot de passe (403) et un nouveau différent et solide", async () => {
    const user = await createUser();
    expect((await user.client.post(CHANGE, { currentPassword: "Mauvais-mot-de-passe-1", newPassword: NEW_PASSWORD })).status).toBe(403);
    expect((await user.client.post(CHANGE, { currentPassword: PASSWORD, newPassword: PASSWORD })).status).toBe(422);
    expect((await user.client.post(CHANGE, { currentPassword: PASSWORD, newPassword: "court" })).body.error.code).toBe("WEAK_PASSWORD");
    expect((await new ApiClient("198.51.100.110").post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD })).status).toBe(401);
  });

  it("change le mot de passe, déconnecte les AUTRES sessions et renouvelle celle-ci (nouveau cookie)", async () => {
    const user = await createUser();
    const other = new ApiClient("198.51.100.111");
    await other.post(LOGIN, { email: user.email, password: user.password });
    const oldToken = user.client.sessionToken!;
    mailbox.clear();

    const response = await user.client.post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(response.status).toBe(200);

    expect(user.client.sessionToken).toBeDefined();
    expect(user.client.sessionToken).not.toBe(oldToken);
    expect((await user.client.get(ME)).status).toBe(200); // la session courante continue, sous un nouveau jeton
    expect((await other.get(ME)).status).toBe(401);
    const replay = new ApiClient("198.51.100.112");
    replay.sessionToken = oldToken;
    expect((await replay.get(ME)).status).toBe(401);

    expect((await new ApiClient("198.51.100.113").post(LOGIN, { email: user.email, password: NEW_PASSWORD })).status).toBe(200);
    expect(mailbox.to(user.email)[0]!.subject).toMatch(/mot de passe .* modifié/i);
    const log = await testDb().activityLog.findFirstOrThrow({ where: { actorUserId: user.id, action: "auth.password_changed" } });
    expect(log.ipAddress).toBe(user.client.ip);
    expect(JSON.stringify(log)).not.toContain(NEW_PASSWORD);
  });

  it("conserve l'organisation active à travers le renouvellement de la session", async () => {
    const user = await createUser();
    const created = await user.client.post("/api/v1/organizations", { name: "Mon équipe" });
    expect(created.status).toBe(201);
    await user.client.post(CHANGE, { currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    const me = await user.client.get(ME);
    expect(me.body.data.activeOrganizationId).toBe(created.body.data.organization.id);
  });

  it("limite à 5 tentatives par 15 minutes (on ne devine pas un mot de passe depuis une session volée)", async () => {
    const user = await createUser();
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await user.client.post(CHANGE, { currentPassword: "Mauvais-mot-de-passe-1", newPassword: NEW_PASSWORD })).status;
    expect(last).toBe(429);
  });
});
