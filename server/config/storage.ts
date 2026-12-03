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

/** Une sélection (fichiers et dossiers cochés) : au plus tant de fichiers et de dossiers choisis directement. */
export const MAX_SELECTION_DOCUMENTS = 200;
export const MAX_SELECTION_FOLDERS = 100;

/** Une opération groupée (déplacer, copier, supprimer) ne touche pas plus de fichiers, dossiers compris : une transaction reste courte. */
export const MAX_BULK_DOCUMENTS = 1_000;

/** Une archive ZIP : nombre et taille totale plafonnés (pas de Zip64, mémoire et bande passante du serveur protégées). */
export const MAX_ZIP_FILES = 500;
export const MAX_ZIP_BYTES = 2 * GIB;
/** Le billet de téléchargement groupé vaut deux minutes et un seul usage. */
export const ZIP_TICKET_SECONDS = 120;
/** Archives ZIP qu'une même personne peut recevoir en même temps. */
export const MAX_CONCURRENT_ZIPS_PER_USER = 2;

/** Les clés S3 sont toujours fabriquées ici, jamais reçues du client : tenants/<organisation>/files/<document>. */
export function documentKey(organizationId: string, documentId: string): string {
  return `tenants/${organizationId}/files/${documentId}`;
}

/** Vrai si cette clé est bien celle d'un document de cette organisation (dernier garde-fou avant de toucher à S3). */
export function isKeyOfDocument(key: string, organizationId: string, documentId: string): boolean {
  return key === documentKey(organizationId, documentId);
}
