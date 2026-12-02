/**
 * Les données de test des écrans. Rien n'est lu ni écrit ailleurs : quand il y aura un serveur,
 * ce fichier est remplacé par de vrais appels et les composants ne changent pas.
 * Les dates sont déjà écrites en français pour que le rendu soit identique partout.
 */

export const currentUser = {
  firstName: "Camille",
  lastName: "Martin",
  email: "camille.martin@exemple.fr",
  phone: "+33 6 12 34 56 78",
  initials: "CM",
  plan: "Gratuit",
} as const;

export const storage = {
  usedGb: 1.4,
  totalGb: 5,
  breakdown: [
    { label: "Documents", gb: 0.9 },
    { label: "Images", gb: 0.4 },
    { label: "Autres", gb: 0.1 },
  ],
} as const;

export type FileKind = "PDF" | "Tableur" | "Archive" | "Image";
export type Access = "Lecture seule" | "Peut commenter" | "Peut modifier";

export interface SharedFile {
  id: string;
  name: string;
  kind: FileKind;
  size: string;
  sharedBy: { name: string; email: string };
  access: Access;
  sharedOn: { date: string; time: string };
  isNew: boolean;
}

/** Fichiers que d'autres personnes ont partagés avec l'utilisateur. */
export const sharedWithMe: SharedFile[] = [
  {
    id: "f1",
    name: "Contrat-prestation-2026.pdf",
    kind: "PDF",
    size: "2,4 Mo",
    sharedBy: { name: "Lucas Bernard", email: "lucas.bernard@exemple.fr" },
    access: "Lecture seule",
    sharedOn: { date: "8 nov. 2026", time: "16:56" },
    isNew: false,
  },
  {
    id: "f2",
    name: "Budget-previsionnel.xlsx",
    kind: "Tableur",
    size: "86 Ko",
    sharedBy: { name: "Sophie Laurent", email: "sophie.laurent@exemple.fr" },
    access: "Peut modifier",
    sharedOn: { date: "12 nov. 2026", time: "14:43" },
    isNew: false,
  },
  {
    id: "f3",
    name: "Photos-chantier.zip",
    kind: "Archive",
    size: "18,7 Mo",
    sharedBy: { name: "Lucas Bernard", email: "lucas.bernard@exemple.fr" },
    access: "Lecture seule",
    sharedOn: { date: "2 déc. 2026", time: "09:12" },
    isNew: true,
  },
];

export const stats = [
  { label: "Partagés avec moi", value: "3", detail: "dont 1 nouveau cette semaine" },
  { label: "Partagés par moi", value: "2", detail: "avec 4 personnes" },
  { label: "Espace utilisé", value: "1,4 Go", detail: "sur 5 Go" },
  { label: "Invitations en attente", value: "1", detail: "de Sophie Laurent" },
] as const;
