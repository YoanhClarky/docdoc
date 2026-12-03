import { getEnv } from "@/server/config/env";
import { logger } from "@/server/lib/logger";

import { createS3Storage } from "./s3-storage";
import { storageUnavailable } from "./storage-error";

/**
 * Le stockage physique des fichiers, derrière une interface étroite : le reste de l'application ne parle jamais
 * à AWS directement. Cela donne deux choses : un seul endroit où se trouvent les règles de sécurité S3 (adresses
 * signées courtes, clés fabriquées par le serveur, aucun accès public), et des tests qui n'ont pas besoin d'Internet.
 *
 * Aucune méthode ne prend une clé « brute » venue du client : l'appelant fabrique la clé avec `documentKey()` à partir
 * de l'organisation et du document déjà vérifiés en base.
 */
export interface PresignedUpload {
  url: string;
  method: "PUT";
  /** Les en-têtes que le navigateur doit envoyer tels quels (la signature les couvre). La taille doit être exactement celle déclarée. */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface StoredObject {
  sizeBytes: number;
  contentType: string | null;
  /** Le chiffrement au repos que S3 déclare pour l'objet (« AES256 » pour SSE-S3), ou null s'il n'en déclare aucun. */
  serverSideEncryption?: string | null;
}

export interface ObjectStorage {
  /** Une adresse d'envoi (PUT) valable peu de temps, liée à CETTE clé, CETTE taille et CE type de contenu. */
  presignUpload(input: { key: string; sizeBytes: number; contentType: string; expiresInSeconds: number }): Promise<PresignedUpload>;
  /** Une adresse de téléchargement (GET) valable peu de temps, qui force l'enregistrement du fichier sous ce nom. */
  presignDownload(input: { key: string; filename: string; expiresInSeconds: number }): Promise<{ url: string; expiresAt: Date }>;
  /** Les caractéristiques RÉELLES de l'objet (HeadObject), ou null s'il n'existe pas. */
  head(key: string): Promise<StoredObject | null>;
  /** Supprime l'objet. Sans effet (et sans erreur) s'il n'existe pas. */
  delete(key: string): Promise<void>;
  /** Lit l'objet en flux (archives ZIP) : le serveur ne le garde jamais en entier en mémoire. Lève 503 si l'objet est illisible ou absent. */
  getStream(key: string): Promise<ReadableStream<Uint8Array>>;
  /** Copie l'objet vers une autre clé du même bucket, côté S3 (rien ne transite par le serveur). Lève 503 en cas d'échec. */
  copy(sourceKey: string, destinationKey: string): Promise<void>;
}

const scope = globalThis as unknown as { __docdocStorage?: ObjectStorage; __docdocStorageOverride?: ObjectStorage };

/** Le stockage de l'application (S3), créé à la première utilisation. */
export function getObjectStorage(): ObjectStorage {
  if (scope.__docdocStorageOverride) return scope.__docdocStorageOverride;
  if (scope.__docdocStorage) return scope.__docdocStorage;
  const env = getEnv();
  if (!env.AWS_REGION || !env.AWS_S3_BUCKET) {
    logger.error("AWS_REGION ou AWS_S3_BUCKET n'est pas défini : le stockage des documents est désactivé");
    throw storageUnavailable();
  }
  scope.__docdocStorage = createS3Storage({ region: env.AWS_REGION, bucket: env.AWS_S3_BUCKET, ...(env.AWS_S3_ENDPOINT ? { endpoint: env.AWS_S3_ENDPOINT } : {}) });
  return scope.__docdocStorage;
}

/** Pour les tests : remplace le stockage (undefined pour revenir à S3). */
export function setObjectStorageForTests(storage: ObjectStorage | undefined): void {
  scope.__docdocStorageOverride = storage;
}
