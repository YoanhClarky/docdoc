import { GIB } from "./plans";

/**
 * Règles du stockage des documents. Les durées réglables sans redéployer le code sont des variables
 * d'environnement (UPLOAD_URL_TTL_SECONDS, DOWNLOAD_URL_TTL_SECONDS) ; le reste est ici, versionné avec le code.
 */

/** La taille maximale d'un document : la limite d'un envoi simple vers S3 (5 Gio). Au-delà, il faudrait un envoi en plusieurs parties. */
export const MAX_DOCUMENT_BYTES = 5 * GIB;

/** Combien de temps une réservation de place garde le volume d'un envoi en cours. Passé ce délai, l'envoi est abandonné et la place rendue. */
export const UPLOAD_RESERVATION_SECONDS = 2 * 60 * 60;

/** Envois non terminés qu'une organisation peut avoir en même temps : sans plafond, des réservations en rafale bloqueraient tout le quota. */
export const MAX_PENDING_UPLOADS_PER_ORGANIZATION = 50;

/** Un document supprimé reste sur S3 pendant ce délai (récupération par le support) avant la suppression physique. */
export const DELETED_DOCUMENT_RETENTION_DAYS = 7;

/** Profondeur maximale des dossiers (la racine n'est pas comptée). */
export const MAX_FOLDER_DEPTH = 8;

/** Nombre de dossiers par organisation. */
export const MAX_FOLDERS_PER_ORGANIZATION = 2_000;

/** Les clés S3 sont toujours fabriquées ici, jamais reçues du client : tenants/<organisation>/files/<document>. */
export function documentKey(organizationId: string, documentId: string): string {
  return `tenants/${organizationId}/files/${documentId}`;
}

/** Vrai si cette clé est bien celle d'un document de cette organisation (dernier garde-fou avant de toucher à S3). */
export function isKeyOfDocument(key: string, organizationId: string, documentId: string): boolean {
  return key === documentKey(organizationId, documentId);
}
