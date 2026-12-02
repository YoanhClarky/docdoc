import { KIND_ORDER, KIND_RULES, type DocumentKind, type RuledKind } from "@/lib/document-kinds";
import type { Prisma } from "@/server/generated/prisma/client";

/** Les règles d'un type, écrites comme une condition de recherche (les mêmes règles que `kindOf`, voir lib/document-kinds.ts). */
function matchOf(kind: RuledKind): Prisma.DocumentWhereInput {
  const rule = KIND_RULES[kind];
  return {
    OR: [
      ...rule.types.map((match): Prisma.DocumentWhereInput => ({ contentType: match })), // le type est stocké en minuscules
      ...rule.extensions.map((extension): Prisma.DocumentWhereInput => ({ name: { endsWith: `.${extension}`, mode: "insensitive" } })),
    ],
  };
}

/**
 * La condition « ce document est de ce type ». Même priorité que `kindOf` : un document est du premier type qui lui correspond, donc
 * « texte » exclut ce qui est déjà un tableur (.csv), et « autre » est tout ce qui ne correspond à aucun type.
 */
export function kindWhere(kind: DocumentKind): Prisma.DocumentWhereInput {
  if (kind === "other") return { NOT: { OR: KIND_ORDER.map(matchOf) } };
  const earlier = KIND_ORDER.slice(0, KIND_ORDER.indexOf(kind));
  return earlier.length === 0 ? matchOf(kind) : { AND: [matchOf(kind), { NOT: { OR: earlier.map(matchOf) } }] };
}
