import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { testDb } from "./helpers/db";
import { createOrg, createUser, freshState, shutdown } from "./helpers/fixtures";

beforeEach(freshState);
afterAll(shutdown);

/**
 * Les dates doivent être les mêmes pour l'application et pour la base, quel que soit le fuseau horaire du serveur PostgreSQL. Sans réglage,
 * le pilote écrit l'heure UTC SANS fuseau dans une colonne `timestamptz` : sur un serveur réglé sur une autre heure que UTC, l'instant
 * enregistré est décalé de l'écart (une heure à Paris), puis relu avec le même décalage, si bien que l'application ne voit rien mais que
 * `now()` et le SQL direct se trompent. Chaque connexion est donc ouverte en UTC (server/db/client.ts).
 */
describe("heures enregistrées dans la base", () => {
  it("chaque connexion est en UTC", async () => {
    const [row] = await testDb().$queryRaw<Array<{ tz: string }>>`SELECT current_setting('TimeZone') AS tz`;
    expect(row!.tz).toBe("UTC");
  });

  it("un instant écrit par l'application est exactement le même instant pour la base (et se relit à l'identique)", async () => {
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const instant = new Date("2026-12-05T23:16:23.775Z");
    await testDb().subscription.update({ where: { organizationId: orgId }, data: { endsAt: instant } });

    const [row] = await testDb().$queryRaw<Array<{ epoch: number }>>`SELECT (extract(epoch from "endsAt") * 1000)::float8 AS epoch FROM "Subscription" WHERE "organizationId" = ${orgId}::uuid`;
    expect(Math.round(row!.epoch)).toBe(instant.getTime());
    expect((await testDb().subscription.findUniqueOrThrow({ where: { organizationId: orgId } })).endsAt!.getTime()).toBe(instant.getTime());
  });

  it("un instant écrit par la base (valeur par défaut now()) est lu à la bonne heure par l'application", async () => {
    const owner = await createUser();
    const before = Date.now();
    const orgId = await createOrg(owner);
    const created = (await testDb().organization.findUniqueOrThrow({ where: { id: orgId } })).createdAt.getTime();
    expect(created).toBeGreaterThanOrEqual(before - 2000);
    expect(created).toBeLessThanOrEqual(Date.now() + 2000);
  });
});
