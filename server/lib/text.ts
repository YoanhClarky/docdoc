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
