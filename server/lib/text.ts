/** Une adresse e-mail sous sa forme unique : sans espaces autour, en minuscules, en NFKC. C'est celle qu'on stocke et qu'on compare. */
export function normalizeEmail(email: string): string {
  return email.normalize("NFKC").trim().toLowerCase();
}

/** Un nom saisi par l'utilisateur : espaces nettoyés, caractères de contrôle retirés. */
export function cleanName(name: string): string {
  return name
    .normalize("NFC")
    .replace(/[\t\n\r\v\f]/g, " ") // un retour à la ligne sépare deux mots, il ne les colle pas
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "") // caractères de contrôle et marques d'inversion du sens d'écriture
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * La clé de tri d'un nom de fichier : sans accents, en minuscules, et chaque nombre complété de zéros pour que « fichier2 » vienne avant
 * « fichier10 » (tri « naturel »). Stockée dans Document.sortName : la base trie sur cette colonne, partout pareil quelle que soit la
 * collation de PostgreSQL (qui change d'une machine à l'autre).
 */
export function sortKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\d+/g, (digits) => digits.padStart(12, "0"))
    .slice(0, 255);
}

/** Un identifiant lisible tiré d'un nom : « Société Générale & Fils » devient « societe-generale-fils ». */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " et ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Masque une adresse e-mail pour un journal ou un message : « ca****@exemple.fr ». */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 2)}${"*".repeat(Math.max(2, local.length - 2))}@${domain}`;
}

/** Dans une recherche, % et _ sont des caractères ordinaires : sans cela « % » trouverait tous les documents. */
export const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (char) => "\\" + char);
