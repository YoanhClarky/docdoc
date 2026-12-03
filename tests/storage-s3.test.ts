import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { clearPermissionCache } from "@/server/modules/permissions/authorization.service";
import { purgeDeletedDocuments } from "@/server/modules/documents/maintenance.service";
import { setObjectStorageForTests } from "@/server/modules/storage/object-storage";
import { contentDispositionFor, createS3Storage } from "@/server/modules/storage/s3-storage";

import { testDb } from "./helpers/db";
import { TEST_CREDENTIALS, startFakeS3 } from "./helpers/fake-s3-server";
import { createOrg, createUser, freshState, shutdown } from "./helpers/fixtures";

/**
 * La vraie implémentation S3 (kit AWS officiel), contre un faux serveur qui vérifie les signatures avec son propre calcul.
 * Ce que ces tests prouvent : les adresses signées par DocDoc sont acceptées pour l'envoi exact qui a été annoncé, et refusées pour
 * toute autre taille, type, clé ou date. Ce qu'ils ne prouvent pas : les droits IAM du compte AWS, ni le réglage réel du bucket.
 */
const BUCKET = "docdoc-test-bucket";
const REGION = "eu-north-1";

let fake: Awaited<ReturnType<typeof startFakeS3>>;
let storage: ReturnType<typeof createS3Storage>;

beforeAll(async () => {
  fake = await startFakeS3({ bucket: BUCKET, region: REGION });
  storage = createS3Storage({ region: REGION, bucket: BUCKET, endpoint: fake.url, credentials: TEST_CREDENTIALS });
});
afterAll(async () => {
  await fake.close();
  await shutdown();
});
beforeEach(async () => {
  await freshState();
  clearPermissionCache();
  fake.objects.clear();
  fake.requests.length = 0;
  fake.resetClock();
});
afterEach(() => setObjectStorageForTests(undefined));

const KEY = "tenants/11111111-1111-4111-8111-111111111111/files/22222222-2222-4222-8222-222222222222";

async function put(url: string, body: Buffer | string, headers: Record<string, string>) {
  return fetch(url, { method: "PUT", headers, body: typeof body === "string" ? body : new Uint8Array(body) });
}

describe("adresse d'envoi signée", () => {
  it("est liée à la clé, à la taille et au type, ne demande aucun en-tête supplémentaire au navigateur et n'embarque aucune somme de contrôle vide", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 11, contentType: "text/plain", expiresInSeconds: 900 });
    const url = new URL(signed.url);
    expect(url.origin).toBe(fake.url);
    expect(url.pathname).toBe(`/${BUCKET}/${KEY}`);
    expect(signed.method).toBe("PUT");
    expect(signed.headers).toEqual({ "Content-Type": "text/plain" });
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host"); // la taille et le type sont signés
    // Seuls les paramètres de signature : aucun en-tête supplémentaire (chiffrement, somme de contrôle...) que le navigateur devrait envoyer.
    expect([...url.searchParams.keys()].sort()).toEqual(["X-Amz-Algorithm", "X-Amz-Content-Sha256", "X-Amz-Credential", "X-Amz-Date", "X-Amz-Expires", "X-Amz-Signature", "X-Amz-SignedHeaders", "x-id"]);
    // Une somme de contrôle calculée sur un corps encore inexistant ferait refuser tout envoi par S3.
    expect([...url.searchParams.keys()].filter((name) => /checksum/i.test(name))).toEqual([]);
    expect(signed.url).not.toContain(TEST_CREDENTIALS.secretAccessKey);
    expect(signed.expiresAt.getTime()).toBeGreaterThan(Date.now() + 890_000);
  });

  it("est acceptée pour l'envoi exact qui a été annoncé", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 11, contentType: "text/plain", expiresInSeconds: 900 });
    const response = await put(signed.url, "hello world", signed.headers);
    expect(response.status).toBe(200);
    expect(fake.objects.get(KEY)).toMatchObject({ contentType: "text/plain" });
    expect(fake.objects.get(KEY)!.body.toString()).toBe("hello world");
    expect(fake.requests.at(-1)).toMatchObject({ method: "PUT", presigned: true, verdict: "ok" });
  });

  it("est refusée (403) pour une autre taille que celle annoncée", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 11, contentType: "text/plain", expiresInSeconds: 900 });
    for (const body of ["trop court", "bien trop long pour la taille annoncée"]) {
      const response = await put(signed.url, body, signed.headers);
      expect(response.status, body).toBe(403);
      expect(await response.text()).toContain("SignatureDoesNotMatch");
    }
    expect(fake.objects.size).toBe(0);
  });

  it("est refusée pour un autre type de contenu, et pour un type absent", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 11, contentType: "text/plain", expiresInSeconds: 900 });
    expect((await put(signed.url, "hello world", { "Content-Type": "text/html" })).status).toBe(403);
    expect((await put(signed.url, "hello world", {})).status).toBe(403);
    expect(fake.objects.size).toBe(0);
  });

  it("est refusée dès qu'on en change la clé, la durée ou la signature", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 11, contentType: "text/plain", expiresInSeconds: 900 });
    const otherKey = signed.url.replace("files/22222222", "files/33333333");
    const longer = signed.url.replace("X-Amz-Expires=900", "X-Amz-Expires=604800");
    const unsigned = signed.url.replace(/&X-Amz-Signature=[0-9a-f]+/, "");
    const otherSize = signed.url.replace("X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost", "X-Amz-SignedHeaders=content-type%3Bhost"); // on retire la taille des en-têtes signés
    for (const [label, url] of [["autre clé", otherKey], ["durée rallongée", longer], ["sans signature", unsigned], ["taille retirée de la signature", otherSize]] as const) {
      expect(url, label).not.toBe(signed.url);
      expect((await put(url, "hello world", signed.headers)).status, label).toBe(403);
    }
    expect(fake.objects.size).toBe(0);
  });

  it("expire : acceptée à l'heure, refusée une fois la durée passée", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 11, contentType: "text/plain", expiresInSeconds: 900 });
    fake.advanceTime(14 * 60 * 1000);
    expect((await put(signed.url, "hello world", signed.headers)).status).toBe(200);
    fake.advanceTime(2 * 60 * 1000);
    const late = await put(signed.url, "hello world", signed.headers);
    expect(late.status).toBe(403);
    expect(await late.text()).toContain("expired");
  });
});

describe("lecture, suppression et téléchargement", () => {
  it("head donne la taille et le type réels, et null pour un objet absent", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 5, contentType: "application/pdf", expiresInSeconds: 900 });
    await put(signed.url, "%PDF-", signed.headers);
    expect(await storage.head(KEY)).toEqual({ sizeBytes: 5, contentType: "application/pdf", serverSideEncryption: "AES256" }); // le chiffrement du bucket est visible
    expect(await storage.head(`${KEY}-absent`)).toBeNull();
  });

  it("une panne de S3 devient une erreur 503 sans détail, jamais une exception brute", async () => {
    fake.failNext(500, 3); // le kit réessaie : on fait échouer toutes les tentatives
    await expect(storage.head(KEY)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", status: 503 });
    fake.failNext(503, 3);
    await expect(storage.delete(KEY)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", status: 503 });
  });

  it("delete efface l'objet, et reste sans erreur s'il n'existe pas", async () => {
    const signed = await storage.presignUpload({ key: KEY, sizeBytes: 3, contentType: "text/plain", expiresInSeconds: 900 });
    await put(signed.url, "abc", signed.headers);
    await storage.delete(KEY);
    expect(fake.objects.has(KEY)).toBe(false);
    await expect(storage.delete(KEY)).resolves.toBeUndefined();
  });

  it("l'adresse de téléchargement est signée, courte, force l'enregistrement du fichier sous son vrai nom, et ne marche pas pour une autre clé", async () => {
    const up = await storage.presignUpload({ key: KEY, sizeBytes: 3, contentType: "text/plain", expiresInSeconds: 900 });
    await put(up.url, "abc", up.headers);

    const signed = await storage.presignDownload({ key: KEY, filename: "Relevé « mars ».txt", expiresInSeconds: 60 });
    expect(new URL(signed.url).searchParams.get("X-Amz-Expires")).toBe("60");
    const ok = await fetch(signed.url);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc");
    const disposition = ok.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment; /);
    expect(disposition).toContain("filename*=UTF-8''Relev%C3%A9%20%C2%AB%20mars%20%C2%BB.txt");

    expect((await fetch(signed.url.replace("files/22222222", "files/33333333"))).status).toBe(403); // autre clé
    expect((await fetch(signed.url.replace(/&X-Amz-Signature=[0-9a-f]+/, ""))).status).toBe(403); // sans signature
    expect((await fetch(signed.url.replace("response-content-disposition=", "response-content-disposition=inline%3B"))).status).toBe(403); // disposition modifiée
    fake.advanceTime(61_000);
    expect((await fetch(signed.url)).status).toBe(403); // expirée
  });

  it("getStream lit le contenu exact en flux, par une requête signée avec les identifiants du serveur", async () => {
    const content = Buffer.alloc(300_000, "ab"); // plusieurs morceaux
    const up = await storage.presignUpload({ key: KEY, sizeBytes: content.length, contentType: "application/octet-stream", expiresInSeconds: 900 });
    await put(up.url, content, up.headers);
    const stream = await storage.getStream(KEY);
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(chunk);
    expect(Buffer.concat(chunks).equals(content)).toBe(true);
    expect(fake.requests.at(-1)).toMatchObject({ method: "GET", presigned: false, verdict: "ok" });
  });

  it("getStream sur un objet absent, ou pendant une panne, devient une erreur 503 sans détail", async () => {
    await expect(storage.getStream(`${KEY}-absent`)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", status: 503 });
    fake.failNext(500, 3);
    await expect(storage.getStream(KEY)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", status: 503 });
  });

  it("copy duplique l'objet chez S3 sous une autre clé (contenu et type identiques), sans rien lire ni envoyer par le serveur", async () => {
    const up = await storage.presignUpload({ key: KEY, sizeBytes: 5, contentType: "application/pdf", expiresInSeconds: 900 });
    await put(up.url, "%PDF-", up.headers);
    const COPY = "tenants/11111111-1111-4111-8111-111111111111/files/44444444-4444-4444-8444-444444444444";
    await storage.copy(KEY, COPY);
    expect(await storage.head(COPY)).toMatchObject({ sizeBytes: 5, contentType: "application/pdf" });
    expect(fake.objects.get(COPY)?.body.toString()).toBe("%PDF-");
    expect(fake.objects.has(KEY)).toBe(true); // l'original reste
    const request = fake.requests.find((entry) => entry.method === "PUT" && entry.path.endsWith("44444444-4444-4444-8444-444444444444"));
    expect(request).toMatchObject({ presigned: false, verdict: "ok" });
  });

  it("copy d'un objet absent, ou pendant une panne, devient une erreur 503", async () => {
    await expect(storage.copy(`${KEY}-absent`, `${KEY}-copie`)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", status: 503 });
    const up = await storage.presignUpload({ key: KEY, sizeBytes: 3, contentType: "text/plain", expiresInSeconds: 900 });
    await put(up.url, "abc", up.headers);
    fake.failNext(503, 3);
    await expect(storage.copy(KEY, `${KEY}-copie`)).rejects.toMatchObject({ code: "STORAGE_UNAVAILABLE", status: 503 });
    expect(fake.objects.has(`${KEY}-copie`)).toBe(false);
  });

  it("le nom de téléchargement ne peut ni casser l'en-tête ni y injecter quoi que ce soit", () => {
    const header = contentDispositionFor('rapport"; filename="evil.exe\r\nSet-Cookie: x=1\\é/../.txt');
    expect(header).not.toMatch(/[\r\n]/);
    const [, ascii] = header.match(/^attachment; filename="([^"]*)"; filename\*=UTF-8''/) ?? [];
    expect(ascii).toBeDefined();
    expect(ascii).not.toMatch(/["\\/;]/);
    expect(header).toContain("filename*=UTF-8''rapport%22%3B%20filename%3D%22evil.exe");
    expect(contentDispositionFor("simple.pdf")).toBe(`attachment; filename="simple.pdf"; filename*=UTF-8''simple.pdf`);
  });
});

describe("parcours complet avec la vraie implémentation S3", () => {
  it("initiate, envoi par l'adresse signée, complete, téléchargement, suppression puis effacement : le contenu fait l'aller-retour", async () => {
    setObjectStorageForTests(storage);
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const content = Buffer.from("Contenu du contrat, avec accents : é à ü — fin.", "utf-8");
    const docs = `/api/v1/organizations/${orgId}/documents`;

    const initiated = await owner.client.post(`${docs}/upload/initiate`, { name: "Contrat été.pdf", size: content.length, contentType: "application/pdf" });
    expect(initiated.status).toBe(201);
    const { document, upload } = initiated.body.data;
    expect(new URL(upload.url).pathname).toBe(`/${BUCKET}/tenants/${orgId}/files/${document.id}`);

    // Avant l'envoi, finaliser échoue ; un envoi d'une autre taille est refusé par S3 lui-même.
    expect((await owner.client.post(`${docs}/upload/complete`, { documentId: document.id })).status).toBe(409);
    expect((await put(upload.url, Buffer.concat([content, Buffer.from("!")]), upload.headers)).status).toBe(403);
    expect((await put(upload.url, content, upload.headers)).status).toBe(200);

    const completed = await owner.client.post(`${docs}/upload/complete`, { documentId: document.id });
    expect(completed.status).toBe(200);
    expect(completed.body.data.document).toMatchObject({ status: "AVAILABLE", sizeBytes: content.length });
    expect(await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).toMatchObject({ usedBytes: BigInt(content.length), reservedBytes: BigInt(0) });

    const download = await owner.client.get(`${docs}/${document.id}/download`);
    expect(download.status).toBe(200);
    const file = await fetch(download.body.data.download.url);
    expect(Buffer.from(await file.arrayBuffer()).equals(content)).toBe(true);
    expect(file.headers.get("content-disposition")).toContain("filename*=UTF-8''Contrat%20%C3%A9t%C3%A9.pdf");

    expect((await owner.client.delete(`${docs}/${document.id}`)).status).toBe(200);
    expect(fake.objects.has(`tenants/${orgId}/files/${document.id}`)).toBe(true); // conservé le temps de la rétention
    expect(await purgeDeletedDocuments(new Date(Date.now() + 8 * 86_400_000))).toEqual({ purged: 1, failed: 0 });
    expect(fake.objects.size).toBe(0);
  });

  it("un objet envoyé avec une autre taille que celle annoncée (autre chemin que l'adresse signée) est refusé à la finalisation et effacé", async () => {
    setObjectStorageForTests(storage);
    const owner = await createUser();
    const orgId = await createOrg(owner);
    const docs = `/api/v1/organizations/${orgId}/documents`;
    const initiated = await owner.client.post(`${docs}/upload/initiate`, { name: "a.bin", size: 4, contentType: "application/octet-stream" });
    const key = `tenants/${orgId}/files/${initiated.body.data.document.id}`;
    fake.objects.set(key, { body: Buffer.alloc(4000), contentType: "application/octet-stream" }); // quelqu'un écrit un objet plus gros, hors adresse signée

    const refused = await owner.client.post(`${docs}/upload/complete`, { documentId: initiated.body.data.document.id });
    expect(refused.status).toBe(422);
    expect(fake.objects.has(key)).toBe(false);
    expect(await testDb().storageUsage.findUniqueOrThrow({ where: { organizationId: orgId } })).toMatchObject({ usedBytes: BigInt(0), reservedBytes: BigInt(0) });
  });
});
