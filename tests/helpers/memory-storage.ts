import { randomUUID } from "node:crypto";

import type { ObjectStorage, PresignedUpload, StoredObject } from "@/server/modules/storage/object-storage";
import { storageUnavailable } from "@/server/modules/storage/storage-error";

/**
 * Un faux stockage en mémoire, pour tester la logique des documents sans Internet. Il se comporte comme S3 là où cela compte :
 *  - une adresse d'envoi n'accepte QUE la taille et le type pour lesquels elle a été signée (`clientPut` renvoie 403 sinon) ;
 *  - HeadObject renvoie la taille et le type réellement reçus ;
 *  - la suppression d'un objet absent est sans erreur.
 * `put` permet de tricher (placer un objet de n'importe quelle taille) pour tester les défenses du serveur.
 *
 * La vraie implémentation S3 (signatures comprises) est testée à part, contre un faux serveur S3 : tests/storage-s3.test.ts.
 */
interface Signed {
  key: string;
  sizeBytes: number;
  contentType: string;
  expiresAt: Date;
}

export class MemoryObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, StoredObject>();
  readonly deleted: string[] = [];
  readonly uploadRequests: Signed[] = [];
  readonly downloads: Array<{ key: string; filename: string; expiresInSeconds: number }> = [];
  private readonly signed = new Map<string, Signed>();
  /** Fait échouer la prochaine opération de ce type (simule une panne de S3). */
  failNext: "head" | "delete" | null = null;

  async presignUpload(input: { key: string; sizeBytes: number; contentType: string; expiresInSeconds: number }): Promise<PresignedUpload> {
    const token = randomUUID();
    const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
    const entry = { key: input.key, sizeBytes: input.sizeBytes, contentType: input.contentType, expiresAt };
    this.signed.set(token, entry);
    this.uploadRequests.push(entry);
    return { url: `https://s3.test/upload/${token}`, method: "PUT", headers: { "Content-Type": input.contentType }, expiresAt };
  }

  async presignDownload(input: { key: string; filename: string; expiresInSeconds: number }): Promise<{ url: string; expiresAt: Date }> {
    this.downloads.push(input);
    return { url: `https://s3.test/download/${randomUUID()}`, expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000) };
  }

  async head(key: string): Promise<StoredObject | null> {
    if (this.failNext === "head") {
      this.failNext = null;
      throw storageUnavailable(new Error("S3 indisponible (test)")); // comme le vrai stockage : une AppError 503, la cause au journal
    }
    return this.objects.get(key) ?? null;
  }

  async delete(key: string): Promise<void> {
    if (this.failNext === "delete") {
      this.failNext = null;
      throw storageUnavailable(new Error("S3 indisponible (test)")); // comme le vrai stockage : une AppError 503, la cause au journal
    }
    this.objects.delete(key);
    this.deleted.push(key);
  }

  /** Le navigateur envoie un fichier à une adresse signée. Comme S3 : refus si la taille ou le type diffèrent de ce qui a été signé. */
  clientPut(url: string, file: { size: number; contentType: string }): { status: 200 | 403 } {
    const entry = this.signed.get(url.split("/").pop() ?? "");
    if (!entry || entry.expiresAt.getTime() < Date.now()) return { status: 403 };
    if (file.size !== entry.sizeBytes || file.contentType !== entry.contentType) return { status: 403 };
    this.objects.set(entry.key, { sizeBytes: file.size, contentType: file.contentType, serverSideEncryption: "AES256" });
    return { status: 200 };
  }

  /** Triche : place directement un objet sous cette clé, sans passer par une adresse signée. */
  put(key: string, object: StoredObject): void {
    this.objects.set(key, object);
  }
}
