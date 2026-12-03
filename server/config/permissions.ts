/**
 * Rôles d'organisation et permissions. C'est la SEULE définition : `prisma/seed.ts` la copie dans les
 * tables Role, Permission et RolePermission, et le contrôle d'accès lit ces tables (pas ce fichier),
 * si bien que ce qui est appliqué est toujours ce qui est en base.
 *
 * Les règles qui dépendent de la personne visée (un ADMIN ne retire pas un autre ADMIN ou un OWNER, le
 * dernier OWNER ne peut ni partir ni être rétrogradé) sont dans le service des membres : une permission
 * dit « peut agir sur des membres », pas « peut agir sur n'importe lequel ».
 */

export const ROLE_KEYS = ["OWNER", "ADMIN", "MEMBER"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const PERMISSIONS = {
  "organization.read": "Voir l'organisation",
  "organization.update": "Modifier le nom, le contact et les paramètres de l'organisation",
  "subscription.read": "Consulter l'abonnement, ses limites et son historique (le résumé : statut et date de fin, est visible de tous les membres)",
  "members.read": "Voir les membres de l'organisation",
  "members.invite": "Inviter des personnes dans l'organisation",
  "members.update_role": "Changer le rôle d'un membre",
  "members.remove": "Retirer un membre de l'organisation",
  "invitations.read": "Voir les invitations de l'organisation",
  "invitations.manage": "Renvoyer ou révoquer une invitation",
  "activity.read": "Consulter l'historique d'activité de l'organisation",
  "documents.read": "Voir la liste et le détail des documents et des dossiers",
  "documents.upload": "Téléverser des documents, et renommer, déplacer ou supprimer les siens",
  "documents.download": "Télécharger des documents",
  "documents.manage": "Renommer, déplacer et supprimer les documents des autres membres",
  "documents.archive": "Archiver des documents et les restaurer",
  "folders.manage": "Créer, renommer et supprimer des dossiers",
  "external_sharing.manage": "Envoyer, accepter, refuser et retirer des partages avec d'autres organisations",
} as const;

export type PermissionKey = keyof typeof PERMISSIONS;

export const ROLES: Record<RoleKey, { name: string; description: string; permissions: readonly PermissionKey[] }> = {
  OWNER: {
    name: "Propriétaire",
    description: "Contrôle complet de l'organisation.",
    permissions: Object.keys(PERMISSIONS) as PermissionKey[],
  },
  ADMIN: {
    name: "Administrateur",
    description: "Gère les membres, les invitations et les documents, consulte l'abonnement et l'historique.",
    permissions: [
      "organization.read",
      "subscription.read",
      "members.read",
      "members.invite",
      "members.remove",
      "invitations.read",
      "invitations.manage",
      "activity.read",
      "documents.read",
      "documents.upload",
      "documents.download",
      "documents.manage",
      "documents.archive",
      "folders.manage",
      "external_sharing.manage",
    ],
  },
  MEMBER: {
    name: "Membre",
    description: "Dépose et télécharge des documents ; ne modifie que les siens.",
    permissions: ["organization.read", "members.read", "documents.read", "documents.upload", "documents.download"],
  },
};

/** Les rôles qu'une invitation peut accorder. OWNER ne s'accorde jamais par invitation : il naît avec l'organisation. */
export const INVITABLE_ROLES = ["ADMIN", "MEMBER"] as const satisfies readonly RoleKey[];
export type InvitableRole = (typeof INVITABLE_ROLES)[number];
