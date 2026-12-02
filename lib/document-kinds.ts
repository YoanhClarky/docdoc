/**
 * Les types de fichiers (PDF, image, tableur...), définis UNE fois et utilisés des deux côtés : l'écran s'en sert pour écrire le type
 * d'un fichier dans la colonne « Type », le serveur pour filtrer la liste (`?kind=`). Une même règle des deux côtés garantit que
 * le filtre « Image » renvoie exactement les fichiers que l'écran appelle « Image » (un test le vérifie sur la vraie base).
 *
 * Pas d'importation de Prisma ni de code serveur ici : ce fichier est aussi chargé par le navigateur.
 */
export const DOCUMENT_KINDS = ["pdf", "image", "video", "audio", "spreadsheet", "document", "text", "archive", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const KIND_LABELS: Record<DocumentKind, string> = {
  pdf: "PDF",
  image: "Image",
  video: "Vidéo",
  audio: "Audio",
  spreadsheet: "Tableur",
  document: "Document",
  text: "Texte",
  archive: "Archive",
  other: "Autre",
};

export type TypeMatch = { startsWith: string } | { contains: string } | { equals: string };

export interface KindRule {
  /** Sur le type de contenu (en minuscules). */
  types: readonly TypeMatch[];
  /** Sur l'extension du nom, sans le point. Sert quand le navigateur n'a pas su donner le type. */
  extensions: readonly string[];
}

/**
 * Les règles, dans l'ordre de priorité : un fichier est du PREMIER type qui lui correspond (un `.csv` est un tableur, pas du
 * texte). « autre » est tout ce qui ne correspond à aucun des autres.
 */
export const KIND_ORDER = ["pdf", "image", "video", "audio", "spreadsheet", "document", "text", "archive"] as const;
export type RuledKind = (typeof KIND_ORDER)[number];

export const KIND_RULES: Record<RuledKind, KindRule> = {
  pdf: { types: [{ equals: "application/pdf" }], extensions: ["pdf"] },
  image: { types: [{ startsWith: "image/" }], extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "heic"] },
  video: { types: [{ startsWith: "video/" }], extensions: ["mp4", "mov", "avi", "mkv", "webm"] },
  audio: { types: [{ startsWith: "audio/" }], extensions: ["mp3", "wav", "ogg", "m4a", "flac"] },
  spreadsheet: { types: [{ contains: "spreadsheet" }, { contains: "excel" }, { equals: "text/csv" }], extensions: ["xls", "xlsx", "ods", "csv"] },
  document: {
    types: [{ contains: "word" }, { contains: "presentation" }, { contains: "powerpoint" }, { contains: "opendocument" }],
    extensions: ["doc", "docx", "odt", "ppt", "pptx", "odp", "rtf"],
  },
  text: { types: [{ startsWith: "text/" }], extensions: ["txt", "md", "json", "xml"] },
  archive: { types: [{ contains: "zip" }, { contains: "compressed" }, { contains: "x-tar" }, { contains: "x-rar" }], extensions: ["zip", "rar", "7z", "gz", "tgz", "tar"] },
};

function typeMatches(contentType: string, match: TypeMatch): boolean {
  if ("startsWith" in match) return contentType.startsWith(match.startsWith);
  if ("contains" in match) return contentType.includes(match.contains);
  return contentType === match.equals;
}

const extensionOf = (name: string): string => (name.includes(".") ? (name.split(".").pop() ?? "").toLowerCase() : "");

/** Le fichier correspond-il aux règles de ce type, sans tenir compte de la priorité ? */
export function matchesRule(kind: RuledKind, contentType: string, name: string): boolean {
  const rule = KIND_RULES[kind];
  const type = contentType.toLowerCase();
  return rule.types.some((match) => typeMatches(type, match)) || rule.extensions.includes(extensionOf(name));
}

/** Le type d'un fichier : le premier de KIND_ORDER qui lui correspond, sinon « other ». */
export function kindOf(contentType: string, name: string): DocumentKind {
  return KIND_ORDER.find((kind) => matchesRule(kind, contentType, name)) ?? "other";
}

export function isDocumentKind(value: string): value is DocumentKind {
  return (DOCUMENT_KINDS as readonly string[]).includes(value);
}
