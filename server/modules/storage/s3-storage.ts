import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { ObjectStorage } from "./object-storage";
import { storageUnavailable } from "./storage-error";

/**
 * Le stockage réel : Amazon S3 par le kit officiel. Réglages de sécurité (cahier des charges §4) :
 *  - bucket privé, aucune adresse publique : tout passe par des adresses signées de courte durée ;
 *  - chiffrement SSE-S3 : c'est le réglage PAR DÉFAUT du bucket (toujours actif sur un bucket récent). On ne le demande pas dans l'adresse
 *    signée : un en-tête x-amz-server-side-encryption signé obligerait le navigateur à l'envoyer (et le CORS à l'autoriser). On le VÉRIFIE
 *    à la place, à la finalisation (HeadObject), et un objet non chiffré est signalé dans le journal ;
 *  - les identifiants AWS restent dans ce processus (variables d'environnement ou rôle IAM de la machine).
 */
export interface S3StorageOptions {
  region: string;
  bucket: string;
  /** Pour les tests seulement : un faux S3 local (adresse, identifiants de test). */
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
}

/**
 * Un nom de fichier pour l'en-tête Content-Disposition : une version ASCII sûre (filename) pour les vieux navigateurs
 * et la vraie (filename*, RFC 5987) pour les autres. Jamais de guillemet, de saut de ligne ni de barre dans la valeur.
 */
export function contentDispositionFor(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\/;]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function createS3Storage(options: S3StorageOptions): ObjectStorage {
  const client = new S3Client({
    region: options.region,
    ...(options.endpoint ? { endpoint: options.endpoint, forcePathStyle: true } : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
    maxAttempts: 3,
    // Les versions récentes du kit ajoutent une somme de contrôle (CRC32) du corps aux requêtes. Pour une adresse signée,
    // le corps n'existe pas encore : la somme serait celle d'un contenu vide et S3 refuserait tout envoi. On ne la calcule
    // donc que quand S3 l'exige.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    // Un appel qui se fige sans rien dire est pire qu'une erreur : on coupe au bout de quelques secondes.
    requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
  });
  const bucket = options.bucket;

  return {
    async presignUpload({ key, sizeBytes, contentType, expiresInSeconds }) {
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: sizeBytes,
      });
      // content-type et content-length entrent dans la signature : S3 refusera un envoi d'une autre taille ou d'un autre type.
      const url = await getSignedUrl(client, command, { expiresIn: expiresInSeconds, signableHeaders: new Set(["content-type", "content-length"]) });
      return { url, method: "PUT", headers: { "Content-Type": contentType }, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) };
    },

    async presignDownload({ key, filename, expiresInSeconds }) {
      const command = new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentDisposition: contentDispositionFor(filename) });
      const url = await getSignedUrl(client, command, { expiresIn: expiresInSeconds });
      return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) };
    },

    async head(key) {
      try {
        const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return { sizeBytes: result.ContentLength ?? 0, contentType: result.ContentType ?? null, serverSideEncryption: result.ServerSideEncryption ?? null };
      } catch (error) {
        // Une réponse HEAD n'a pas de corps : S3 ne donne que le code HTTP. 404 = l'objet n'existe pas.
        if (error instanceof S3ServiceException && (error.$metadata.httpStatusCode === 404 || error.name === "NotFound" || error.name === "NoSuchKey")) return null;
        throw storageUnavailable(error);
      }
    },

    async delete(key) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch (error) {
        throw storageUnavailable(error);
      }
    },

    async getStream(key) {
      try {
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!result.Body) throw new Error("réponse S3 sans corps");
        return (result.Body as unknown as { transformToWebStream(): ReadableStream<Uint8Array> }).transformToWebStream();
      } catch (error) {
        throw storageUnavailable(error);
      }
    },

    async copy(sourceKey, destinationKey) {
      try {
        // La copie se fait chez S3 (jusqu'à 5 Gio en une opération, la taille maximale d'un document) : le délai est plus long que pour les autres appels.
        await client.send(new CopyObjectCommand({ Bucket: bucket, Key: destinationKey, CopySource: `${bucket}/${sourceKey}`, MetadataDirective: "COPY" }), { requestTimeout: 10 * 60_000 });
      } catch (error) {
        throw storageUnavailable(error);
      }
    },
  };
}
