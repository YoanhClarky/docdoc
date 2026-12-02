import { randomUUID } from "node:crypto";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { DOCUMENT_KINDS, kindOf, type DocumentKind } from "@/lib/document-kinds";
import { sortKey } from "@/server/lib/text";
import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";

import type { ApiResult } from "./helpers/api-client";
import { testDb } from "./helpers/db";
import { addMember, createOrg, createUser, freshState, grantPlan, shutdown, uploadDocument } from "./helpers/fixtures";

beforeEach(async () => {
  await freshState();
  clearPermissionCache();
});
afterAll(shutdown);

const docs = (orgId: string) => `/api/v1/organizations/${orgId}/documents`;

async function setup() {
  const owner = await createUser();
  const orgId = await createOrg(owner);
  return { owner, orgId };
}

interface Seed {
  name: string;
  contentType?: string;
  size?: number;
  createdAt?: Date;
  createdById?: string | null;
  archived?: boolean;
}

/** Insère des documents DISPONIBLES directement en base (la liste ne touche jamais à S3) : rapide, et la date est maîtrisée. */
async function seed(organizationId: string, createdById: string, items: Seed[]): Promise<Array<{ id: string; name: string }>> {
  const created = [];
  for (const item of items) {
    const id = randomUUID();
    const createdAt = item.createdAt ?? new Date();
    await testDb().document.create({
      data: {
        id,
        organizationId,
        name: item.name,
        sortName: sortKey(item.name),
        contentType: item.contentType ?? "application/octet-stream",
        sizeBytes: BigInt(item.size ?? 100),
        storageKey: `tenants/${organizationId}/files/${id}`,
        status: "AVAILABLE",
        availableAt: createdAt,
        createdAt,
        createdById: item.createdById === undefined ? createdById : item.createdById,
        ...(item.archived ? { archivedAt: createdAt } : {}),
      },
    });
    created.push({ id, name: item.name });
  }
  return created;
}

const names = (response: ApiResult): string[] => (response.body.data.documents as Array<{ name: string }>).map((document) => document.name);

describe("pagination", () => {
  it("découpe en pages et dit combien il y en a en tout (page, pageSize, total, totalPages)", async () => {
    const { owner, orgId } = await setup();
    const base = Date.now() - 100_000_000;
    await seed(orgId, owner.id, Array.from({ length: 55 }, (_, i) => ({ name: `doc-${String(i).padStart(2, "0")}.txt`, createdAt: new Date(base + i * 1000) })));

    const first = await owner.client.get(docs(orgId));
    expect(first.status).toBe(200);
    expect(first.body.meta).toEqual({ page: 1, pageSize: 25, total: 55, totalPages: 3 }); // 25 par page par défaut
    expect(first.body.data.documents).toHaveLength(25);
    expect(names(first)[0]).toBe("doc-54.txt"); // du plus récent au plus ancien

    const last = await owner.client.get(`${docs(orgId)}?page=3`);
    expect(last.body.data.documents).toHaveLength(5);
    expect(last.body.meta.page).toBe(3);

    const beyond = await owner.client.get(`${docs(orgId)}?page=4`);
    expect(beyond.status).toBe(200);
    expect(beyond.body.data.documents).toEqual([]);
    expect(beyond.body.meta).toMatchObject({ total: 55, totalPages: 3 }); // l'écran sait ainsi revenir à la dernière page

    expect((await owner.client.get(`${docs(orgId)}?pageSize=10`)).body.meta).toMatchObject({ pageSize: 10, totalPages: 6 });
    expect((await owner.client.get(`${docs(orgId)}?pageSize=100`)).body.data.documents).toHaveLength(55);
  });

  it("parcourir toutes les pages donne chaque document une fois et une seule, même avec des dates identiques", async () => {
    const { owner, orgId } = await setup();
    const same = new Date(Date.now() - 1_000_000);
    await seed(orgId, owner.id, Array.from({ length: 23 }, (_, i) => ({ name: `meme-date-${i}.txt`, createdAt: same, size: i % 3 })).map((item) => ({ ...item, size: item.size + 1 })));

    for (const sort of ["date", "name", "size"]) {
      const seen: string[] = [];
      for (let page = 1; page <= 5; page++) {
        const response = await owner.client.get(`${docs(orgId)}?pageSize=5&sort=${sort}&page=${page}`);
        seen.push(...response.body.data.documents.map((document: { id: string }) => document.id));
      }
      expect(seen, sort).toHaveLength(23);
      expect(new Set(seen).size, `${sort} : doublons`).toBe(23);
    }
  });

  it("refuse les paramètres invalides ou inconnus", async () => {
    const { owner, orgId } = await setup();
    for (const query of [
      "page=0", "page=-1", "page=1.5", "page=abc", "page=100001",
      "pageSize=0", "pageSize=101", "pageSize=abc",
      "sort=type", "order=up", "kind=video2", "kind=",
      "uploadedBy=pas-un-uuid", "from=hier", "to=2026-13-45", "from=2026-12-10T00:00:00Z&to=2026-12-01T00:00:00Z",
      "limit=10", "cursor=abc", "organizationId=x", "createdById=x",
    ]) {
      expect((await owner.client.get(`${docs(orgId)}?${query}`)).status, query).toBe(422);
    }
  });
});

describe("tri", () => {
  it("par nom : sans tenir compte des accents ni de la casse, et « fichier2 » avant « fichier10 »", async () => {
    const { owner, orgId } = await setup();
    await seed(orgId, owner.id, [{ name: "éclair.txt" }, { name: "Zèbre.txt" }, { name: "apple.txt" }, { name: "file10.txt" }, { name: "file2.txt" }, { name: "File1.txt" }]);
    expect(names(await owner.client.get(`${docs(orgId)}?sort=name&order=asc`))).toEqual(["apple.txt", "éclair.txt", "File1.txt", "file2.txt", "file10.txt", "Zèbre.txt"]);
    expect(names(await owner.client.get(`${docs(orgId)}?sort=name&order=desc`))).toEqual(["Zèbre.txt", "file10.txt", "file2.txt", "File1.txt", "éclair.txt", "apple.txt"]);
  });

  it("par taille et par date, dans les deux sens", async () => {
    const { owner, orgId } = await setup();
    const t = Date.now() - 10_000_000;
    await seed(orgId, owner.id, [
      { name: "moyen.bin", size: 500, createdAt: new Date(t + 2000) },
      { name: "petit.bin", size: 5, createdAt: new Date(t + 3000) },
      { name: "gros.bin", size: 90_000, createdAt: new Date(t + 1000) },
    ]);
    expect(names(await owner.client.get(`${docs(orgId)}?sort=size&order=asc`))).toEqual(["petit.bin", "moyen.bin", "gros.bin"]);
    expect(names(await owner.client.get(`${docs(orgId)}?sort=size&order=desc`))).toEqual(["gros.bin", "moyen.bin", "petit.bin"]);
    expect(names(await owner.client.get(`${docs(orgId)}?sort=date&order=asc`))).toEqual(["gros.bin", "moyen.bin", "petit.bin"]);
    expect(names(await owner.client.get(`${docs(orgId)}`))).toEqual(["petit.bin", "moyen.bin", "gros.bin"]); // défaut : date décroissante
  });

  it("renommer met aussi à jour la clé de tri", async () => {
    const { owner, orgId } = await setup();
    const zebra = await uploadDocument(owner, orgId, { name: "zzz.txt", contentType: "text/plain" });
    await uploadDocument(owner, orgId, { name: "mmm.txt", contentType: "text/plain" });
    expect(names(await owner.client.get(`${docs(orgId)}?sort=name&order=asc`))).toEqual(["mmm.txt", "zzz.txt"]);
    await owner.client.patch(`${docs(orgId)}/${zebra.id}`, { name: "Àaa.txt" });
    expect(names(await owner.client.get(`${docs(orgId)}?sort=name&order=asc`))).toEqual(["Àaa.txt", "mmm.txt"]);
    expect((await testDb().document.findUniqueOrThrow({ where: { id: zebra.id } })).sortName).toBe(sortKey("Àaa.txt"));
  });

  it("la clé de tri retire les accents, met en minuscules et complète les nombres", () => {
    expect(sortKey("Éléphant 7.PDF")).toBe("elephant 000000000007.pdf");
    expect(sortKey("a".repeat(300))).toHaveLength(255);
  });
});

describe("filtres", () => {
  const SAMPLES: Array<{ name: string; contentType: string }> = [
    { name: "contrat.pdf", contentType: "application/pdf" },
    { name: "scan.PDF", contentType: "application/octet-stream" }, // type inconnu du navigateur : l'extension décide
    { name: "photo.png", contentType: "image/png" },
    { name: "photo2.JPG", contentType: "application/octet-stream" },
    { name: "film.mp4", contentType: "video/mp4" },
    { name: "musique.mp3", contentType: "audio/mpeg" },
    { name: "budget.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    { name: "export.CSV", contentType: "text/csv" }, // un tableur, pas du texte
    { name: "calc.ods", contentType: "application/vnd.oasis.opendocument.spreadsheet" }, // tableur avant « document »
    { name: "lettre.docx", contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    { name: "expose.pptx", contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
    { name: "notes.txt", contentType: "text/plain" },
    { name: "config.json", contentType: "application/json" },
    { name: "sauvegarde.zip", contentType: "application/zip" },
    { name: "sources.tar.gz", contentType: "application/octet-stream" },
    { name: "mystere", contentType: "application/octet-stream" },
    { name: "programme.exe", contentType: "application/x-msdownload" },
  ];

  it("chaque type renvoie exactement les fichiers que l'écran appelle ainsi (mêmes règles des deux côtés)", async () => {
    const { owner, orgId } = await setup();
    await seed(orgId, owner.id, SAMPLES);

    for (const kind of DOCUMENT_KINDS) {
      const expected = SAMPLES.filter((sample) => kindOf(sample.contentType, sample.name) === kind).map((sample) => sample.name).sort();
      const response = await owner.client.get(`${docs(orgId)}?kind=${kind}&pageSize=100`);
      expect(response.status, kind).toBe(200);
      expect(names(response).sort(), kind).toEqual(expected);
      expect(response.body.meta.total, kind).toBe(expected.length);
    }
    // Chaque fichier est d'un seul type : la somme des filtres retrouve la liste entière.
    let sum = 0;
    for (const kind of DOCUMENT_KINDS) sum += (await owner.client.get(`${docs(orgId)}?kind=${kind}&pageSize=100`)).body.meta.total;
    expect(sum).toBe(SAMPLES.length);
  });

  it("les règles de classement donnent ceux qu'on attend", () => {
    const expected: Record<string, DocumentKind> = {
      "contrat.pdf": "pdf",
      "scan.PDF": "pdf",
      "photo2.JPG": "image",
      "export.CSV": "spreadsheet",
      "calc.ods": "spreadsheet",
      "lettre.docx": "document",
      "notes.txt": "text",
      "sources.tar.gz": "archive",
      mystere: "other",
      "programme.exe": "other",
    };
    for (const sample of SAMPLES) if (expected[sample.name]) expect(kindOf(sample.contentType, sample.name), sample.name).toBe(expected[sample.name]);
  });

  it("par auteur : seuls les fichiers de cette personne ; un identifiant d'ailleurs ne renvoie rien", async () => {
    const { owner, orgId } = await setup();
    await grantPlan(orgId, "BUSINESS");
    const alex = await addMember(owner, orgId, "ADMIN");
    await seed(orgId, owner.id, [{ name: "du-proprio-1.txt" }, { name: "du-proprio-2.txt" }]);
    await seed(orgId, alex.id, [{ name: "d-alex.txt" }]);

    expect(names(await owner.client.get(`${docs(orgId)}?uploadedBy=${alex.id}`))).toEqual(["d-alex.txt"]);
    expect((await owner.client.get(`${docs(orgId)}?uploadedBy=${owner.id}`)).body.meta.total).toBe(2);

    const stranger = await createUser();
    const strangerOrg = await createOrg(stranger);
    await seed(strangerOrg, stranger.id, [{ name: "chez-l-autre.txt" }]);
    const leak = await owner.client.get(`${docs(orgId)}?uploadedBy=${stranger.id}`);
    expect(leak.status).toBe(200);
    expect(leak.body.data.documents).toEqual([]);
    expect(leak.body.meta.total).toBe(0);
    expect(names(await stranger.client.get(docs(strangerOrg)))).toEqual(["chez-l-autre.txt"]);
  });

  it("par période : les bornes sont incluses, et un décalage horaire est accepté", async () => {
    const { owner, orgId } = await setup();
    const day = (n: number) => new Date(Date.UTC(2026, 10, n, 12, 0, 0));
    await seed(orgId, owner.id, [{ name: "n10.txt", createdAt: day(10) }, { name: "n15.txt", createdAt: day(15) }, { name: "n20.txt", createdAt: day(20) }]);
    const get = async (query: string) => names(await owner.client.get(`${docs(orgId)}?sort=date&order=asc&${query}`));

    expect(await get(`from=${encodeURIComponent(day(15).toISOString())}`)).toEqual(["n15.txt", "n20.txt"]);
    expect(await get(`to=${encodeURIComponent(day(15).toISOString())}`)).toEqual(["n10.txt", "n15.txt"]);
    expect(await get(`from=${encodeURIComponent(day(11).toISOString())}&to=${encodeURIComponent(day(19).toISOString())}`)).toEqual(["n15.txt"]);
    expect(await get(`from=${encodeURIComponent("2026-11-15T13:00:00+01:00")}&to=${encodeURIComponent("2026-11-15T13:00:00+01:00")}`)).toEqual(["n15.txt"]); // même instant que 12:00 UTC
    expect(await get(`from=${encodeURIComponent(day(25).toISOString())}`)).toEqual([]);
  });

  it("les filtres, la recherche et le tri se combinent, et le total ne compte que ce qui correspond", async () => {
    const { owner, orgId } = await setup();
    const t = Date.now() - 5_000_000;
    await seed(orgId, owner.id, [
      { name: "rapport-2025.pdf", contentType: "application/pdf", size: 300, createdAt: new Date(t + 1000) },
      { name: "rapport-2026.pdf", contentType: "application/pdf", size: 900, createdAt: new Date(t + 2000) },
      { name: "rapport-2026.xlsx", contentType: "application/vnd.ms-excel", size: 50, createdAt: new Date(t + 3000) },
      { name: "facture.pdf", contentType: "application/pdf", size: 100, createdAt: new Date(t + 4000) },
      { name: "rapport-archive.pdf", contentType: "application/pdf", archived: true },
    ]);
    const response = await owner.client.get(`${docs(orgId)}?q=rapport&kind=pdf&sort=size&order=desc&pageSize=1&page=2`);
    expect(response.body.meta).toEqual({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
    expect(names(response)).toEqual(["rapport-2025.pdf"]); // 2e plus gros des deux ; l'archivé n'est pas compté
    expect(names(await owner.client.get(`${docs(orgId)}?archived=true&kind=pdf`))).toEqual(["rapport-archive.pdf"]);
  });
});

describe("isolation de la liste", () => {
  it("la liste ne montre jamais les documents d'une autre organisation, quels que soient les filtres", async () => {
    const a = await setup();
    const b = await setup();
    await seed(a.orgId, a.owner.id, [{ name: "secret-A.pdf", contentType: "application/pdf" }]);
    await seed(b.orgId, b.owner.id, [{ name: "public-B.pdf", contentType: "application/pdf" }]);
    for (const query of ["", "?kind=pdf", "?q=secret", `?uploadedBy=${a.owner.id}`, "?sort=name&pageSize=100"]) {
      expect(names(await b.owner.client.get(`${docs(b.orgId)}${query}`)), query).not.toContain("secret-A.pdf");
    }
    expect((await b.owner.client.get(`${docs(a.orgId)}`)).status).toBe(404);
  });
});
