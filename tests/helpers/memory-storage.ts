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
  /** Le contenu des objets dont un test a besoin (archives ZIP, copies) ; sans contenu, un objet se lit comme des octets à zéro. */
  readonly bodies = new Map<string, Buffer>();
  readonly copies: Array<{ from: string; to: string }> = [];
  readonly deleted: string[] = [];
  readonly uploadRequests: Signed[] = [];
  readonly downloads: Array<{ key: string; filename: string; expiresInSeconds: number }> = [];
  private readonly signed = new Map<string, Signed>();
  /** Fait échouer la prochaine opération de ce type (simule une panne de S3). */
  failNext: "head" | "delete" | "get" | "copy" | null = null;
  /** Fait échouer la copie de cet objet (simule une panne de S3 au milieu d'une copie groupée). */
  failCopyOf: string | null = null;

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
    this.bodies.delete(key);
    this.deleted.push(key);
  }

  /** Le navigateur envoie un fichier à une adresse signée. Comme S3 : refus si la taille ou le type diffèrent de ce qui a été signé. */
  clientPut(url: string, file: { size: number; contentType: string; body?: Buffer }): { status: 200 | 403 } {
    const entry = this.signed.get(url.split("/").pop() ?? "");
    if (!entry || entry.expiresAt.getTime() < Date.now()) return { status: 403 };
    if (file.size !== entry.sizeBytes || file.contentType !== entry.contentType) return { status: 403 };
    this.objects.set(entry.key, { sizeBytes: file.size, contentType: file.contentType, serverSideEncryption: "AES256" });
    if (file.body) this.bodies.set(entry.key, file.body);
    return { status: 200 };
  }

  async getStream(key: string): Promise<ReadableStream<Uint8Array>> {
    if (this.failNext === "get") {
      this.failNext = null;
      throw storageUnavailable(new Error("S3 indisponible (test)"));
    }
    const object = this.objects.get(key);
    if (!object) throw storageUnavailable(new Error("objet absent (test)"));
    const body = this.bodies.get(key) ?? Buffer.alloc(object.sizeBytes);
    // Par morceaux de 64 Kio, comme un vrai flux : l'archive ne doit pas dépendre de la taille des morceaux.
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= body.length) return controller.close();
        controller.enqueue(new Uint8Array(body.subarray(offset, offset + 65_536)));
        offset += 65_536;
      },
    });
  }

  async copy(sourceKey: string, destinationKey: string): Promise<void> {
    if (this.failNext === "copy" || this.failCopyOf === sourceKey) {
      if (this.failNext === "copy") this.failNext = null;
      throw storageUnavailable(new Error("S3 indisponible (test)"));
    }
    const object = this.objects.get(sourceKey);
    if (!object) throw storageUnavailable(new Error("objet absent (test)"));
    this.objects.set(destinationKey, { ...object });
    const body = this.bodies.get(sourceKey);
    if (body) this.bodies.set(destinationKey, body);
    this.copies.push({ from: sourceKey, to: destinationKey });
  }

  /** Triche : place directement un objet sous cette clé, sans passer par une adresse signée. */
  put(key: string, object: StoredObject): void {
    this.objects.set(key, object);
  }
}
