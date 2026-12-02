import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { sha256 } from "@/server/lib/crypto";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import { ApiClient } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, lastInvitationToken, mailbox, memberIdOf, shutdown, uniqueEmail, type TestUser } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const org = (id: string, rest = "") => `/api/v1/organizations/${id}${rest}`;
const ACCEPT = "/api/v1/invitations/accept";

async function ownerWithOrg(plan: "STARTER" | "BUSINESS" | "PROFESSIONAL" = "BUSINESS", name = "Camille Martin") {
  const owner = await createUser({ name });
  const orgId = await createOrg(owner, "Atelier Lumière");
  if (plan !== "STARTER") await grantPlan(orgId, plan);
  return { owner, orgId };
}

/** Envoie une invitation à une adresse neuve et renvoie son identifiant et son jeton (lu dans l'e-mail). */
async function invite(owner: TestUser, orgId: string, role: "ADMIN" | "MEMBER" = "MEMBER", email = uniqueEmail("invite")) {
  const response = await owner.client.post(org(orgId, "/invitations"), { email, role });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { email, id: response.body.data.invitation.id as string, token: lastInvitationToken(email) };
}

describe("envoi d'une invitation", () => {
  it("crée l'invitation, envoie le lien par e-mail et ne renvoie jamais le jeton dans la réponse", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const email = uniqueEmail("invite");
    const response = await owner.client.post(org(orgId, "/invitations"), { email: email.toUpperCase(), role: "MEMBER" });

    expect(response.status).toBe(201);
    expect(response.body.data.invitation).toMatchObject({ email, role: "MEMBER", status: "PENDING", sendCount: 1, invitedBy: "Camille Martin" });
    expect(JSON.stringify(response.body)).not.toMatch(/token/i);

    const [message] = mailbox.to(email);
    expect(message!.subject).toContain("Atelier Lumière");
    expect(message!.text).toContain("Camille Martin");
    expect(message!.text).toMatch(/http:\/\/localhost:3000\/invitations\/accept\?token=[A-Za-z0-9_-]{43}/);
    expect(message!.html).toContain("Accepter l&#39;invitation"); // l'apostrophe est échappée dans le HTML
  });

  it("ne stocke que l'empreinte du jeton, avec une expiration de 7 jours, et l'écrit nulle part ailleurs", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const { token, id } = await invite(owner, orgId);
    const stored = await testDb().organizationInvitation.findUniqueOrThrow({ where: { id } });
    expect(stored.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect((stored.expiresAt.getTime() - stored.createdAt.getTime()) / 86_400_000).toBeCloseTo(7, 1);
    expect(JSON.stringify(await testDb().activityLog.findMany())).not.toContain(token);
    const log = await testDb().activityLog.findFirstOrThrow({ where: { action: "invitation.sent" } });
    expect(JSON.stringify(log.metadata)).not.toContain(stored.email); // adresse masquée dans l'historique
  });

  it("échappe le nom de l'organisation et de l'invitant dans la version HTML de l'e-mail", async () => {
    const owner = await createUser({ name: "<img src=x onerror=alert(1)>Pirate" });
    const orgId = await createOrg(owner, "<script>alert(1)</script> Société");
    await grantPlan(orgId, "BUSINESS");
    const { email } = await invite(owner, orgId);
    const html = mailbox.to(email)[0]!.html;
    expect(html).not.toMatch(/<script>|<img/i);
    expect(html).toContain("&lt;script&gt;");
  });

  it("refuse une adresse déjà membre (409) et un doublon en attente (409), sans consommer de place", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const member = await addMember(owner, orgId, "MEMBER");
    const already = await owner.client.post(org(orgId, "/invitations"), { email: member.email, role: "MEMBER" });
    expect(already.status).toBe(409);
    expect(already.body.error.code).toBe("ALREADY_MEMBER");

    const { email } = await invite(owner, orgId);
    const duplicate = await owner.client.post(org(orgId, "/invitations"), { email, role: "MEMBER" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("INVITATION_ALREADY_PENDING");
    expect(await testDb().organizationInvitation.count({ where: { organizationId: orgId, email } })).toBe(1);
  });

  it("l'index unique de la base empêche aussi les doublons simultanés", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const email = uniqueEmail("course");
    const results = await Promise.all(Array.from({ length: 6 }, () => owner.client.clone("198.51.100.180").post(org(orgId, "/invitations"), { email, role: "MEMBER" })));
    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(await testDb().organizationInvitation.count({ where: { email, status: "PENDING" } })).toBe(1);
  });

  it("permet de réinviter après une révocation ou une expiration", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const first = await invite(owner, orgId);
    await owner.client.delete(org(orgId, `/invitations/${first.id}`));
    const second = await owner.client.post(org(orgId, "/invitations"), { email: first.email, role: "MEMBER" });
    expect(second.status).toBe(201);

    await testDb().organizationInvitation.updateMany({ where: { email: first.email, status: "PENDING" }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const third = await owner.client.post(org(orgId, "/invitations"), { email: first.email, role: "MEMBER" });
    expect(third.status).toBe(201);
    const statuses = (await testDb().organizationInvitation.findMany({ where: { email: first.email }, orderBy: { createdAt: "asc" } })).map((invitation) => invitation.status);
    expect(statuses).toEqual(["REVOKED", "EXPIRED", "PENDING"]);
  });

  it("limite les rôles : un ADMIN n'invite que des MEMBER, un MEMBER n'invite personne", async () => {
    const { owner, orgId } = await ownerWithOrg("PROFESSIONAL");
    const admin = await addMember(owner, orgId, "ADMIN");
    const member = await addMember(owner, orgId, "MEMBER");

    expect((await admin.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "ADMIN" })).status).toBe(403);
    expect((await admin.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" })).status).toBe(201);
    expect((await member.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" })).status).toBe(403);
    expect((await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "ADMIN" })).status).toBe(201);
  });

  it("valide les données (adresse, rôle) et refuse les propriétés en trop", async () => {
    const { owner, orgId } = await ownerWithOrg();
    for (const body of [{}, { email: "pas-un-email", role: "MEMBER" }, { email: uniqueEmail() }, { email: uniqueEmail(), role: "OWNER" }, { email: uniqueEmail(), role: "MEMBER", organizationId: orgId }, { email: ["a@b.fr"], role: "MEMBER" }]) {
      expect((await owner.client.post(org(orgId, "/invitations"), body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await testDb().organizationInvitation.count()).toBe(0);
  });

  it("répond 201 même si l'envoi de l'e-mail échoue : l'invitation existe et peut être renvoyée", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const { setEmailTransportForTests } = await import("@/server/modules/email/email.service");
    setEmailTransportForTests({ send: async () => { throw new Error("SMTP hors service pour smtp-secret-password"); } });
    try {
      const response = await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" });
      expect(response.status).toBe(201);
      expect(JSON.stringify(response.body)).not.toContain("smtp-secret-password");
    } finally {
      setEmailTransportForTests(mailbox);
    }
  });
});

describe("places disponibles (limite d'utilisateurs de l'offre)", () => {
  it("compte les membres ET les invitations en attente : Starter = 2 places", async () => {
    const { owner, orgId } = await ownerWithOrg("STARTER");
    const first = await invite(owner, orgId); // 1 membre + 1 invitation = 2
    const blocked = await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("SUBSCRIPTION_LIMIT_REACHED");
    expect(blocked.body.error.details).toEqual({ limit: 2, members: 1, pendingInvitations: 1 });

    // révoquer libère la place
    await owner.client.delete(org(orgId, `/invitations/${first.id}`));
    expect((await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" })).status).toBe(201);
  });

  it("une invitation expirée ne compte plus", async () => {
    const { owner, orgId } = await ownerWithOrg("STARTER");
    await invite(owner, orgId);
    await testDb().organizationInvitation.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" })).status).toBe(201);
  });

  it("ne dépasse jamais l'offre quand des invitations arrivent exactement en même temps", async () => {
    const { owner, orgId } = await ownerWithOrg("BUSINESS"); // 5 places, 1 prise
    const results = await Promise.all(Array.from({ length: 10 }, (_, index) => owner.client.clone(`198.51.100.${190 + index}`).post(org(orgId, "/invitations"), { email: uniqueEmail(`course${index}`), role: "MEMBER" })));
    expect(results.filter((result) => result.status === 201)).toHaveLength(4);
    expect(results.filter((result) => result.status === 403).every((result) => result.body.error.code === "SUBSCRIPTION_LIMIT_REACHED")).toBe(true);
    expect(await testDb().organizationInvitation.count({ where: { organizationId: orgId, status: "PENDING" } })).toBe(4);
  });

  it("à l'acceptation, refuse si les membres ont rempli l'offre entre-temps", async () => {
    const { owner, orgId } = await ownerWithOrg("STARTER");
    const invited = await createUser();
    await owner.client.post(org(orgId, "/invitations"), { email: invited.email, role: "MEMBER" });
    const token = lastInvitationToken(invited.email);
    // un membre est ajouté en base à côté (par exemple un SUPER_ADMIN qui change l'offre pour 1 place)
    await testDb().subscription.update({ where: { organizationId: orgId }, data: { maxUsers: 1 } });

    const response = await invited.client.post(ACCEPT, { token });
    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("SUBSCRIPTION_LIMIT_REACHED");
    expect(await testDb().organizationMember.count({ where: { organizationId: orgId } })).toBe(1);
    expect((await testDb().organizationInvitation.findFirstOrThrow({ where: { email: invited.email } })).status).toBe("PENDING"); // pas brûlée
  });

  it("refuse toute invitation quand l'abonnement est suspendu, expiré ou annulé", async () => {
    const { owner, orgId } = await ownerWithOrg("BUSINESS");
    for (const overrides of [{ status: "SUSPENDED" as const }, { status: "CANCELLED" as const }, { status: "EXPIRED" as const }, { status: "ACTIVE" as const, endsAt: new Date(Date.now() - 1000) }]) {
      await grantPlan(orgId, "BUSINESS", overrides);
      const response = await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" });
      expect(response.status, JSON.stringify(overrides)).toBe(403);
      expect(response.body.error.code).toBe("SUBSCRIPTION_INACTIVE");
    }
  });

  it("après une rétrogradation au-dessus de la limite : membres conservés, nouvelles invitations bloquées, dépassement signalé", async () => {
    const { owner, orgId } = await ownerWithOrg("BUSINESS");
    const member = await addMember(owner, orgId, "MEMBER");
    await addMember(owner, orgId, "MEMBER");
    await grantPlan(orgId, "STARTER"); // 2 places pour 3 membres

    expect(await testDb().organizationMember.count({ where: { organizationId: orgId } })).toBe(3); // rien n'est supprimé
    expect((await member.client.get(org(orgId))).status).toBe(200); // les accès restent
    const blocked = await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role: "MEMBER" });
    expect(blocked.body.error.code).toBe("SUBSCRIPTION_LIMIT_REACHED");
    const subscription = await owner.client.get(org(orgId, "/subscription"));
    expect(subscription.body.data.subscription.overLimits).toEqual({ users: true });
    expect(subscription.body.data.subscription.seats).toEqual({ members: 3, pendingInvitations: 0, limit: 2, planSeats: 2, extraSeats: 0 });
  });
});

describe("acceptation", () => {
  it("fait entrer l'invité avec le rôle prévu, marque l'invitation acceptée et prévient l'invitant", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser({ name: "Nina Invitée" });
    await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "ADMIN" });
    const token = lastInvitationToken(invitee.email);
    mailbox.clear();

    const response = await invitee.client.post(ACCEPT, { token });
    expect(response.status).toBe(200);
    expect(response.body.data.organization).toMatchObject({ id: orgId, name: "Atelier Lumière", role: "ADMIN" });

    const db = testDb();
    const invitation = await db.organizationInvitation.findFirstOrThrow({ where: { email: invitee.email } });
    expect(invitation).toMatchObject({ status: "ACCEPTED", acceptedById: invitee.id });
    expect(invitation.acceptedAt).not.toBeNull();
    expect(await db.organizationMember.count({ where: { organizationId: orgId, userId: invitee.id } })).toBe(1);
    expect((await db.session.findFirstOrThrow({ where: { userId: invitee.id } })).activeOrganizationId).toBe(orgId);
    expect(await db.activityLog.count({ where: { organizationId: orgId, action: "invitation.accepted", actorUserId: invitee.id } })).toBe(1);
    expect(mailbox.to(owner.email)[0]!.subject).toContain("Nina Invitée a rejoint");
    expect((await invitee.client.get(org(orgId))).status).toBe(200);
  });

  it("ne sert qu'UNE fois : un jeton réutilisé est refusé", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser();
    await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "MEMBER" });
    const token = lastInvitationToken(invitee.email);

    expect((await invitee.client.post(ACCEPT, { token })).status).toBe(200);
    const again = await invitee.client.post(ACCEPT, { token });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("INVALID_INVITATION");
  });

  it("ne peut pas être acceptée deux fois simultanément", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser();
    await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "MEMBER" });
    const token = lastInvitationToken(invitee.email);
    const clients = [1, 2, 3, 4, 5].map((n) => invitee.client.clone(`198.51.100.${200 + n}`));
    const results = await Promise.all(clients.map((client) => client.post(ACCEPT, { token })));
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(await testDb().organizationMember.count({ where: { organizationId: orgId, userId: invitee.id } })).toBe(1);
  });

  it("exige d'être connecté (401) ET avec l'adresse invitée : sinon la même erreur qu'un jeton inconnu", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const { token } = await invite(owner, orgId);
    expect((await new ApiClient("198.51.100.210").post(ACCEPT, { token })).status).toBe(401);

    const stranger = await createUser();
    const wrongPerson = await stranger.client.post(ACCEPT, { token });
    const unknown = await stranger.client.post(ACCEPT, { token: "x".repeat(43) });
    expect(wrongPerson.status).toBe(400);
    expect(wrongPerson.body).toEqual(unknown.body);
    expect(await testDb().organizationMember.count({ where: { userId: stranger.id } })).toBe(0);
    expect((await testDb().organizationInvitation.findFirstOrThrow({ where: { organizationId: orgId } })).status).toBe("PENDING");
  });

  it("refuse une invitation expirée (410) et la note comme expirée", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser();
    await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "MEMBER" });
    const token = lastInvitationToken(invitee.email);
    await testDb().organizationInvitation.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

    const response = await invitee.client.post(ACCEPT, { token });
    expect(response.status).toBe(410);
    expect(response.body.error.code).toBe("INVITATION_EXPIRED");
    expect((await testDb().organizationInvitation.findFirstOrThrow({ where: { email: invitee.email } })).status).toBe("EXPIRED");
    const list = await owner.client.get(org(orgId, "/invitations"));
    expect(list.body.data.invitations[0].status).toBe("EXPIRED");
  });

  it("refuse une invitation révoquée", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser();
    const created = await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "MEMBER" });
    const token = lastInvitationToken(invitee.email);
    expect((await owner.client.delete(org(orgId, `/invitations/${created.body.data.invitation.id}`))).status).toBe(200);

    const response = await invitee.client.post(ACCEPT, { token });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("INVALID_INVITATION");
  });

  it("refuse (409) quand on est déjà membre, et (403) quand l'organisation est suspendue", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser();
    await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "MEMBER" });
    const token = lastInvitationToken(invitee.email);

    await testDb().organization.update({ where: { id: orgId }, data: { status: "SUSPENDED" } });
    expect((await invitee.client.post(ACCEPT, { token })).body.error.code).toBe("ORGANIZATION_SUSPENDED");
    await testDb().organization.update({ where: { id: orgId }, data: { status: "ACTIVE" } });

    const role = await testDb().role.findUniqueOrThrow({ where: { key: "MEMBER" } });
    await testDb().organizationMember.create({ data: { organizationId: orgId, userId: invitee.id, roleId: role.id } });
    expect((await invitee.client.post(ACCEPT, { token })).body.error.code).toBe("ALREADY_MEMBER");
  });

  it("limite les essais de jetons (10 par 15 minutes et par utilisateur)", async () => {
    const user = await createUser();
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await user.client.post(ACCEPT, { token: `${i}`.repeat(30) })).status;
    expect(last).toBe(429);
  });

  it("valide la forme du jeton (422)", async () => {
    const user = await createUser();
    for (const body of [{}, { token: "court" }, { token: "x".repeat(101) }, { token: "x".repeat(43), extra: 1 }, { token: 12345678901234567890 }]) {
      expect((await user.client.post(ACCEPT, body)).status, JSON.stringify(body)).toBe(422);
    }
  });
});

describe("renvoi, révocation, historique", () => {
  it("renvoie l'invitation avec un NOUVEAU lien : l'ancien ne marche plus", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const invitee = await createUser();
    const created = await owner.client.post(org(orgId, "/invitations"), { email: invitee.email, role: "MEMBER" });
    const oldToken = lastInvitationToken(invitee.email);
    const id = created.body.data.invitation.id as string;

    const tooSoon = await owner.client.post(org(orgId, `/invitations/${id}/resend`));
    expect(tooSoon.status).toBe(429);
    expect(Number(tooSoon.headers.get("retry-after"))).toBeGreaterThan(0);

    await testDb().organizationInvitation.update({ where: { id }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
    const resent = await owner.client.post(org(orgId, `/invitations/${id}/resend`));
    expect(resent.status).toBe(200);
    expect(resent.body.data.invitation.sendCount).toBe(2);
    const newToken = lastInvitationToken(invitee.email);
    expect(newToken).not.toBe(oldToken);

    expect((await invitee.client.post(ACCEPT, { token: oldToken })).status).toBe(400);
    expect((await invitee.client.post(ACCEPT, { token: newToken })).status).toBe(200);
  });

  it("relance une invitation expirée, qui reprend une place, et plafonne à 5 envois", async () => {
    const { owner, orgId } = await ownerWithOrg("STARTER");
    const first = await invite(owner, orgId);
    await testDb().organizationInvitation.update({ where: { id: first.id }, data: { expiresAt: new Date(Date.now() - 1000), lastSentAt: new Date(Date.now() - 120_000) } });
    const resent = await owner.client.post(org(orgId, `/invitations/${first.id}/resend`));
    expect(resent.status).toBe(200);
    expect(resent.body.data.invitation.status).toBe("PENDING");

    await testDb().organizationInvitation.update({ where: { id: first.id }, data: { sendCount: 5, lastSentAt: new Date(Date.now() - 120_000) } });
    expect((await owner.client.post(org(orgId, `/invitations/${first.id}/resend`))).status).toBe(429);
  });

  it("ne renvoie pas une invitation acceptée ou révoquée (409)", async () => {
    const { owner, orgId } = await ownerWithOrg();
    const { id } = await invite(owner, orgId);
    await owner.client.delete(org(orgId, `/invitations/${id}`));
    await testDb().organizationInvitation.update({ where: { id }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
    const response = await owner.client.post(org(orgId, `/invitations/${id}/resend`));
    expect(response.status).toBe(409);
    expect((await owner.client.delete(org(orgId, `/invitations/${id}`))).status).toBe(409);
  });

  it("garde l'historique des invitations avec leur statut réel, et le réserve à ceux qui y ont droit", async () => {
    const { owner, orgId } = await ownerWithOrg("PROFESSIONAL");
    const member = await addMember(owner, orgId, "MEMBER");
    const admin = await addMember(owner, orgId, "ADMIN");
    const pending = await invite(owner, orgId);
    const revoked = await invite(owner, orgId);
    await owner.client.delete(org(orgId, `/invitations/${revoked.id}`));

    const list = await admin.client.get(org(orgId, "/invitations"));
    expect(list.status).toBe(200);
    const byEmail = Object.fromEntries(list.body.data.invitations.map((entry: { email: string; status: string }) => [entry.email, entry.status]));
    expect(byEmail[pending.email]).toBe("PENDING");
    expect(byEmail[revoked.email]).toBe("REVOKED");
    expect(Object.values(byEmail).filter((status) => status === "ACCEPTED")).toHaveLength(2);

    const filtered = await admin.client.get(org(orgId, "/invitations?status=REVOKED"));
    expect(filtered.body.data.invitations).toHaveLength(1);
    expect((await admin.client.get(org(orgId, "/invitations?status=NIMPORTEQUOI"))).status).toBe(422);
    expect((await admin.client.get(org(orgId, "/invitations?autre=1"))).status).toBe(422);
    expect((await member.client.get(org(orgId, "/invitations"))).status).toBe(403);
  });

  it("un ADMIN ne peut ni renvoyer ni révoquer l'invitation d'un ADMIN", async () => {
    const { owner, orgId } = await ownerWithOrg("PROFESSIONAL");
    const admin = await addMember(owner, orgId, "ADMIN");
    const adminInvitation = await invite(owner, orgId, "ADMIN");
    expect((await admin.client.delete(org(orgId, `/invitations/${adminInvitation.id}`))).status).toBe(403);
    await testDb().organizationInvitation.update({ where: { id: adminInvitation.id }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
    expect((await admin.client.post(org(orgId, `/invitations/${adminInvitation.id}/resend`))).status).toBe(403);
    expect((await owner.client.delete(org(orgId, `/invitations/${adminInvitation.id}`))).status).toBe(200);
    expect(await memberIdOf(orgId, admin.id)).toBeTruthy();
  });
});
