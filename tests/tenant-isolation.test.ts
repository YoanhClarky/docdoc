import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, lastInvitationToken, mailbox, memberIdOf, shutdown, uniqueEmail, type TestUser } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

const UNKNOWN = "00000000-0000-4000-8000-0000000000aa";
const org = (id: string, rest = "") => `/api/v1/organizations/${id}${rest}`;

/**
 * Deux organisations étrangères l'une à l'autre. Tout ce que fait « alice » (propriétaire de A) sur B doit
 * échouer, et échouer de la MÊME façon que sur une organisation qui n'existe pas : 404, jamais 403 (un 403
 * confirmerait que B existe).
 */
async function twoTenants() {
  const alice = await createUser({ name: "Alice A" });
  const bob = await createUser({ name: "Bob B" });
  const orgA = await createOrg(alice, "Organisation A");
  const orgB = await createOrg(bob, "Organisation B");
  await grantPlan(orgA, "BUSINESS");
  await grantPlan(orgB, "BUSINESS");
  const bobMember = await addMember(bob, orgB, "MEMBER", { name: "Membre de B" });
  const bobAdmin = await addMember(bob, orgB, "ADMIN", { name: "Admin de B" });
  return { alice, bob, orgA, orgB, bobMember, bobAdmin };
}

describe("isolation entre organisations (IDOR)", () => {
  it("répond 404 à tout accès à une organisation dont on n'est pas membre, comme pour une organisation inexistante", async () => {
    const { alice, orgB, bob } = await twoTenants();
    const memberId = await memberIdOf(orgB, bob.id);

    const attempts: Array<[string, string, unknown?]> = [
      ["GET", org(orgB)],
      ["PATCH", org(orgB), { name: "Piratée" }],
      ["GET", org(orgB, "/members")],
      ["PATCH", org(orgB, `/members/${memberId}`), { role: "MEMBER" }],
      ["DELETE", org(orgB, `/members/${memberId}`)],
      ["GET", org(orgB, "/invitations")],
      ["POST", org(orgB, "/invitations"), { email: uniqueEmail("cible"), role: "MEMBER" }],
      ["POST", org(orgB, "/switch")],
      ["GET", org(orgB, "/subscription")],
    ];
    for (const [method, path, body] of attempts) {
      const real = await alice.client.call(method, path, { body });
      const fake = await alice.client.call(method, path.replace(orgB, UNKNOWN), { body });
      expect(real.status, `${method} ${path}`).toBe(404);
      expect(real.body.error.code, `${method} ${path}`).toBe("ORGANIZATION_NOT_FOUND");
      expect(real.body, `${method} ${path}`).toEqual(fake.body); // indiscernable d'une organisation qui n'existe pas
    }

    // et rien n'a bougé
    expect((await testDb().organization.findUniqueOrThrow({ where: { id: orgB } })).name).toBe("Organisation B");
    expect(await testDb().organizationMember.count({ where: { organizationId: orgB } })).toBe(3);
    expect(await testDb().organizationInvitation.count({ where: { organizationId: orgB, status: "PENDING" } })).toBe(0);
    expect(mailbox.outbox.some((message) => /cible/.test(message.to))).toBe(false);
  });

  it("ne laisse pas utiliser un identifiant de membre d'une AUTRE organisation dans l'adresse de la sienne", async () => {
    const { alice, orgA, orgB, bobMember } = await twoTenants();
    const foreignMemberId = await memberIdOf(orgB, bobMember.id);

    const role = await alice.client.patch(org(orgA, `/members/${foreignMemberId}`), { role: "ADMIN" });
    const remove = await alice.client.delete(org(orgA, `/members/${foreignMemberId}`));
    expect(role.status).toBe(404);
    expect(remove.status).toBe(404);
    expect(role.body.error.code).toBe("MEMBER_NOT_FOUND");

    const stillThere = await testDb().organizationMember.findUniqueOrThrow({ where: { id: foreignMemberId }, include: { role: true } });
    expect(stillThere.organizationId).toBe(orgB);
    expect(stillThere.role.key).toBe("MEMBER");
  });

  it("ne laisse pas utiliser une invitation d'une AUTRE organisation (renvoi, révocation)", async () => {
    const { alice, bob, orgA, orgB } = await twoTenants();
    const invited = await bob.client.post(org(orgB, "/invitations"), { email: uniqueEmail("invite"), role: "MEMBER" });
    expect(invited.status).toBe(201);
    const foreignInvitation = invited.body.data.invitation.id as string;

    expect((await alice.client.delete(org(orgA, `/invitations/${foreignInvitation}`))).status).toBe(404);
    expect((await alice.client.post(org(orgA, `/invitations/${foreignInvitation}/resend`))).status).toBe(404);
    expect((await testDb().organizationInvitation.findUniqueOrThrow({ where: { id: foreignInvitation } })).status).toBe("PENDING");
  });

  it("n'accepte pas, au nom d'Alice, une invitation destinée à une adresse d'une autre organisation", async () => {
    const { alice, bob, orgB } = await twoTenants();
    const target = uniqueEmail("cible");
    await bob.client.post(org(orgB, "/invitations"), { email: target, role: "MEMBER" });
    const token = lastInvitationToken(target);

    const attempt = await alice.client.post("/api/v1/invitations/accept", { token });
    const unknown = await alice.client.post("/api/v1/invitations/accept", { token: "x".repeat(43) });
    expect(attempt.status).toBe(400);
    expect(attempt.body.error.code).toBe("INVALID_INVITATION");
    expect(attempt.body).toEqual(unknown.body); // même réponse qu'un jeton inconnu
    expect(await testDb().organizationMember.count({ where: { userId: alice.id, organizationId: orgB } })).toBe(0);
  });

  it("refuse toute propriété de type tenant ou rôle envoyée par le client (422)", async () => {
    const { alice, orgA, orgB } = await twoTenants();
    const target = uniqueEmail("cible");
    for (const extra of [{ organizationId: orgB }, { tenantId: orgB }, { organization_id: orgB }, { role: "OWNER", extraRole: "SUPER_ADMIN" }]) {
      const response = await alice.client.post(org(orgA, "/invitations"), { email: target, role: "MEMBER", ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
    }
    for (const extra of [{ tenantId: orgB }, { plan: "ENTERPRISE" }, { storageLimit: 1 }, { ownerId: alice.id }, { permissions: ["*"] }, { slug: "autre" }, { status: "ACTIVE" }, { subscription: {} }]) {
      const response = await alice.client.patch(org(orgA), { name: "Nouveau nom", ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(422);
    }
    const created = await alice.client.post("/api/v1/organizations", { name: "Troisième", role: "OWNER", plan: "ENTERPRISE", storageLimit: 999 });
    expect(created.status).toBe(422);
    expect(mailbox.to(target)).toHaveLength(0);
  });

  it("traite pareil un identifiant deviné, un UUID d'une autre ressource et un identifiant bien formé mais inconnu", async () => {
    const { alice, orgB } = await twoTenants();
    const candidates = [UNKNOWN, "00000000-0000-4000-8000-000000000001", "11111111-1111-4111-8111-111111111111", orgB];
    const bodies = [];
    for (const id of candidates) {
      const response = await alice.client.get(org(id));
      expect(response.status, id).toBe(404);
      bodies.push(response.body);
    }
    for (const body of bodies) expect(body).toEqual(bodies[0]);
    expect((await alice.client.get(org("pas-un-uuid"))).status).toBe(422);
    expect((await alice.client.get(org("1"))).status).toBe(422);
  });

  it("ne laisse pas un membre de B voir les membres, l'abonnement ou les invitations de A", async () => {
    const { orgA, bobMember, bobAdmin } = await twoTenants();
    for (const outsider of [bobMember, bobAdmin]) {
      for (const path of [org(orgA), org(orgA, "/members"), org(orgA, "/invitations"), org(orgA, "/subscription")]) {
        expect((await outsider.client.get(path)).status, path).toBe(404);
      }
    }
  });

  it("coupe l'accès dès qu'un membre est retiré, et lui retire l'organisation active", async () => {
    const { bob, orgB, bobMember } = await twoTenants();
    expect((await bobMember.client.get(org(orgB))).status).toBe(200);
    const sessionBefore = await testDb().session.findFirstOrThrow({ where: { userId: bobMember.id, revokedAt: null } });
    expect(sessionBefore.activeOrganizationId).toBe(orgB);

    const removed = await bob.client.delete(org(orgB, `/members/${await memberIdOf(orgB, bobMember.id)}`));
    expect(removed.status).toBe(200);
    expect((await bobMember.client.get(org(orgB))).status).toBe(404);
    expect((await bobMember.client.post(org(orgB, "/switch"))).status).toBe(404);
    expect((await testDb().session.findUniqueOrThrow({ where: { id: sessionBefore.id } })).activeOrganizationId).toBeNull();
  });

  it("ne laisse pas choisir une organisation active dont on n'est pas membre", async () => {
    const { alice, orgB } = await twoTenants();
    expect((await alice.client.post(org(orgB, "/switch"))).status).toBe(404);
    const me = await alice.client.get("/api/v1/auth/me");
    expect(me.body.data.activeOrganizationId).not.toBe(orgB);
    expect(me.body.data.organizations.map((entry: { id: string }) => entry.id)).not.toContain(orgB);
  });

  it("liste uniquement les organisations de l'utilisateur", async () => {
    const { alice, orgA, orgB } = await twoTenants();
    const response = await alice.client.get("/api/v1/organizations");
    expect(response.body.data.organizations.map((entry: { id: string }) => entry.id)).toEqual([orgA]);
    expect(JSON.stringify(response.body)).not.toContain(orgB);
  });
});

describe("élévation de privilèges", () => {
  async function adminAndOwner(): Promise<{ owner: TestUser; admin: TestUser; member: TestUser; orgId: string }> {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    await grantPlan(orgId, "BUSINESS");
    return { owner, orgId, admin: await addMember(owner, orgId, "ADMIN"), member: await addMember(owner, orgId, "MEMBER") };
  }

  it("un ADMIN d'organisation ne peut jamais devenir SUPER_ADMIN, par aucune route", async () => {
    const { admin, owner, orgId } = await adminAndOwner();
    const adminMember = await memberIdOf(orgId, admin.id);

    const attempts: Array<[string, string, unknown]> = [
      ["PATCH", "/api/v1/auth/me", { name: "Alex", platformRole: "SUPER_ADMIN" }],
      ["PATCH", "/api/v1/auth/me", { role: "SUPER_ADMIN" }],
      ["PATCH", "/api/v1/auth/me", { isSuperAdmin: true }],
      ["PATCH", org(orgId, `/members/${adminMember}`), { role: "SUPER_ADMIN" }],
      ["PATCH", org(orgId, `/members/${adminMember}`), { role: "OWNER" }],
      ["POST", org(orgId, "/invitations"), { email: uniqueEmail(), role: "SUPER_ADMIN" }],
      ["POST", org(orgId, "/invitations"), { email: uniqueEmail(), role: "OWNER" }],
      ["PATCH", org(orgId), { name: "x y", platformRole: "SUPER_ADMIN" }],
    ];
    for (const [method, path, body] of attempts) {
      const client = path.includes("/members/") || path.includes("invitations") ? owner.client : admin.client;
      const response = await client.call(method, path, { body });
      expect(response.status, `${method} ${path} ${JSON.stringify(body)}`).toBeGreaterThanOrEqual(400);
    }
    for (const user of await testDb().user.findMany()) expect(user.platformRole).toBe("USER");
    const adminRole = await testDb().organizationMember.findUniqueOrThrow({ where: { id: adminMember }, include: { role: true } });
    expect(adminRole.role.key).toBe("ADMIN");
  });

  it("ne donne jamais le rôle OWNER par invitation, même demandé par le propriétaire", async () => {
    const { owner, orgId } = await adminAndOwner();
    for (const role of ["OWNER", "SUPER_ADMIN", "owner", "", null, 1]) {
      expect((await owner.client.post(org(orgId, "/invitations"), { email: uniqueEmail(), role })).status, String(role)).toBe(422);
    }
    expect(await testDb().organizationMember.count({ where: { organizationId: orgId, role: { key: "OWNER" } } })).toBe(1);
  });

  it("aucune route d'organisation ne modifie le rôle de plateforme, l'abonnement ou le quota ; l'administration modifie l'abonnement, jamais le rôle de plateforme", async () => {
    const root = join(process.cwd(), "app", "api", "v1");
    const adminRoot = join(root, "admin") + sep;
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (entry === "route.ts") files.push(path);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(20);
    const writes = /\b(platformRole|storageLimitBytes|maxUsers|subscription\.(create|update|upsert))\b/;
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      // Les routes d'administration (SUPER_ADMIN) attribuent les offres : elles passent par un service et sont gardées par le test ci-dessous.
      // Mais le rôle de plateforme ne s'attribue QUE par la commande du serveur : aucune route, d'administration ou non, ne l'écrit.
      if (file.startsWith(adminRoot)) expect(source, relative(process.cwd(), file)).not.toMatch(/\bplatformRole\b/);
      else expect(source, relative(process.cwd(), file)).not.toMatch(writes);
    }
  });
});

describe("garde-fous de structure : on ne peut pas oublier l'isolation dans une nouvelle route", () => {
  const root = join(process.cwd(), "app", "api", "v1");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry === "route.ts") files.push(path);
    }
  };
  walk(root);

  it("toute route est déclarée par publicRoute ou sessionRoute (refus par défaut : pas de handler brut)", () => {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      expect(source, relative(process.cwd(), file)).toMatch(/\b(publicRoute|sessionRoute)\(/);
      expect(source, relative(process.cwd(), file)).not.toMatch(/export\s+(async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)/);
    }
  });

  it("toute route sous /organizations/:id passe par requireMembership (ou switchOrganization, qui le fait)", () => {
    // Les routes d'administration (app/api/v1/admin/organizations/:id) ne sont pas celles d'un membre : elles ont leur propre garde-fou, plus bas.
    const adminRoot = join(root, "admin") + sep;
    const tenantRoutes = files.filter((file) => !file.startsWith(adminRoot) && (/organizations[\\/]\[id\][\\/]/.test(file) || /organizations[\\/]\[id\]\.ts$/.test(file)));
    expect(tenantRoutes.length).toBeGreaterThanOrEqual(8);
    for (const file of tenantRoutes) {
      expect(readFileSync(file, "utf8"), relative(process.cwd(), file)).toMatch(/requireMembership|switchOrganization/);
    }
  });

  it("toute route d'administration est réservée au SUPER_ADMIN : session, puis requireSuperAdmin avant tout le reste du gestionnaire", () => {
    const adminRoot = join(root, "admin") + sep;
    const adminRoutes = files.filter((file) => file.startsWith(adminRoot));
    expect(adminRoutes.length).toBeGreaterThanOrEqual(11);
    for (const file of adminRoutes) {
      const source = readFileSync(file, "utf8");
      const name = relative(process.cwd(), file);
      expect(source, name).toMatch(/\bsessionRoute\(/);
      expect(source, name).not.toMatch(/\bpublicRoute\(/);
      const handlers = [...source.matchAll(/\bhandler:/g)].length;
      const guarded = [...source.matchAll(/\bhandler:\s*async\s*\([^)]*\)\s*=>\s*\{\s*requireSuperAdmin\(auth\);/g)].length;
      expect(handlers, name).toBeGreaterThan(0);
      expect(guarded, `${name} : chaque gestionnaire doit commencer par requireSuperAdmin(auth)`).toBe(handlers);
      // Toute écriture exige une adresse vérifiée, et chaque route a sa limite de débit.
      if (/export const (POST|PUT|PATCH|DELETE)\b/.test(source)) expect(source, name).toMatch(/requireVerifiedEmail:\s*true/);
      expect(source, name).toMatch(/\blimits:/);
    }
  });

  it("le service d'administration ne lit jamais un document : seulement des compteurs", () => {
    const source = readFileSync(join(process.cwd(), "server", "modules", "admin", "admin.service.ts"), "utf8");
    expect(source).not.toMatch(/modules\/(documents|storage|shares)\//);
    expect(source).not.toMatch(/\.document\.(findMany|findFirst|findUnique|findUniqueOrThrow|aggregate|groupBy)\b/);
    expect(source).not.toMatch(/\b(storageKey|objectKey|presign|getObject)\b/);
  });

  it("toute route qui lit un identifiant d'organisation dans l'adresse valide son format (UUID)", () => {
    for (const file of files.filter((candidate) => /\[id\]/.test(candidate))) {
      expect(readFileSync(file, "utf8"), relative(process.cwd(), file)).toMatch(/params:\s*\w+Schema/);
    }
  });

  it("toute route qui lit un corps ou une requête a un schéma strict", () => {
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (/\bbody:\s*/.test(source) || /\bquery:\s*/.test(source)) expect(source, relative(process.cwd(), file)).toMatch(/(body|query):\s*\w+Schema/);
    }
  });

  it("aucun service n'interroge une ressource d'organisation par son seul identifiant", () => {
    const servicesDir = join(process.cwd(), "server", "modules");
    const offenders: string[] = [];
    const scan = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) scan(path);
        else if (/(invitation|member|organization)\.service\.ts$/.test(entry)) {
          const source = readFileSync(path, "utf8");
          // findUnique({ where: { id: ... } }) sur une ressource d'organisation, sans organizationId, serait un IDOR.
          for (const match of source.matchAll(/organization(Invitation|Member)\.(findUnique|findUniqueOrThrow|update|delete)\(\{\s*where:\s*\{\s*id:/g)) {
            // update/delete par id sont tolérés seulement s'ils suivent un contrôle par organisation, ce qui est revu à la main : on les signale
            offenders.push(`${relative(process.cwd(), path)}: ${match[0]}`);
          }
        }
      }
    };
    scan(servicesDir);
    // Les écritures par id (update d'une invitation déjà chargée AVEC son organisationId) sont connues et revues : voir le commentaire du service.
    const reviewed = offenders.filter((offender) => !/invitation\.service\.ts: organizationInvitation\.update\(\{\s*where:\s*\{\s*id:/.test(offender));
    expect(reviewed).toEqual([]);
  });
});
