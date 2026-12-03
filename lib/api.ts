/**
 * Le client de l'API DocDoc pour le navigateur. Tout passe par `api()` : même origine, cookie de session envoyé tout seul,
 * réponses au format `{ success, data, meta }`. Une erreur de l'API (ou du réseau) devient une `ApiError` avec un code stable
 * que l'écran peut tester, et un message déjà écrit en français que l'écran peut montrer tel quel.
 */

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Le texte d'une erreur de l'API. Pour une erreur de validation, le message général (« Certaines informations sont invalides ») ne dit rien :
 * on montre plutôt ce que le serveur reproche précisément (« Le nom doit faire au moins 2 caractères »).
 */
function errorText(error: { code?: string; message?: string; details?: unknown } | undefined): string {
  if (error?.code === "VALIDATION_ERROR" && Array.isArray(error.details)) {
    const reasons = error.details.map((detail) => (typeof detail === "object" && detail !== null && "message" in detail ? String((detail as { message: unknown }).message) : "")).filter(Boolean);
    if (reasons.length > 0) return [...new Set(reasons)].join(" ");
  }
  return error?.message ?? "Une erreur est survenue. Réessayez.";
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<{ data: T; meta: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: options.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError("NETWORK", "Impossible de joindre le serveur. Vérifiez votre connexion.", 0);
  }

  let payload: { success?: boolean; data?: T; meta?: Record<string, unknown>; error?: { code?: string; message?: string; details?: unknown } } | null = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || !payload?.success) {
    throw new ApiError(payload?.error?.code ?? "UNKNOWN", errorText(payload?.error), response.status, payload?.error?.details);
  }
  return { data: payload.data as T, meta: payload.meta ?? {} };
}

// ------------------------------------------------------------------ ce que l'API renvoie

export interface UserView {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  platformRole: "USER" | "SUPER_ADMIN";
}

/** Un appareil connecté : une session ouverte (jamais son jeton). */
export interface DeviceItem {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

/** « Chrome sur Windows » à partir de l'en-tête User-Agent : assez pour reconnaître son appareil, sans prétendre à l'exactitude. */
export function describeAgent(userAgent: string | null): string {
  if (!userAgent) return "Appareil inconnu";
  const browser = /Edg\//.test(userAgent) ? "Edge" : /OPR\/|Opera/.test(userAgent) ? "Opera" : /Firefox\//.test(userAgent) ? "Firefox" : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : null;
  const system = /Windows/.test(userAgent) ? "Windows" : /iPhone|iPad/.test(userAgent) ? "iOS" : /Android/.test(userAgent) ? "Android" : /Mac OS X|Macintosh/.test(userAgent) ? "macOS" : /Linux/.test(userAgent) ? "Linux" : null;
  if (browser && system) return `${browser} sur ${system}`;
  return browser ?? system ?? userAgent.slice(0, 40);
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  status: "ACTIVE" | "SUSPENDED";
  role: "OWNER" | "ADMIN" | "MEMBER" | string;
}

export interface MeResponse {
  user: UserView;
  activeOrganizationId: string | null;
  organizations: OrganizationSummary[];
}

export interface DocumentItem {
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
  status: "PENDING" | "AVAILABLE";
  folderId: string | null;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string } | null;
  /** Avec combien de personnes il est partagé un à un (jamais lesquelles). Seulement dans la liste, et seulement pour son auteur et ceux qui gèrent les documents. */
  shareCount?: number;
}

/** Le forfait de l'organisation, tel que l'affiche l'écran. */
export interface PlanInfo {
  code: string;
  name: string;
  status: "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";
}

export interface Usage {
  storage: { limitBytes: number; usedBytes: number; reservedBytes: number; availableBytes: number };
  archive: { status: string; limitBytes: number; usedBytes: number; availableBytes: number } | null;
  documents: { available: number; archived: number };
}

// ------------------------------------------------------------------ présentation

const PLAN_STATUS_LABELS = { ACTIVE: "actif", EXPIRED: "expiré", SUSPENDED: "suspendu", CANCELLED: "annulé" } as const;

/** « Forfait Starter », ou « Forfait Starter (expiré) » quand l'abonnement n'est plus actif. */
export function planLabel(plan: PlanInfo): string {
  return plan.status === "ACTIVE" ? `Forfait ${plan.name}` : `Forfait ${plan.name} (${PLAN_STATUS_LABELS[plan.status]})`;
}

const UNITS = ["octets", "Ko", "Mo", "Go", "To"] as const;

/** « 1,4 Go », « 523 Mo », « 12 Ko » : en base 1024, comme les offres (1 Go = 1024 Mo). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "octet" : "octets"}`;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded.toString().replace(".", ",")} ${UNITS[unit]}`;
}

const DATE = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : DATE.format(date);
}

const DAY_ONLY = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric" });

/** « 8 décembre 2026 », sans l'heure. */
export function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : DAY_ONLY.format(date);
}

export { DOCUMENT_KINDS, KIND_LABELS, kindOf, type DocumentKind } from "./document-kinds";

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]![0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

// ------------------------------------------------------------------ pagination, membres, partages, notifications

export interface PageMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/** Un dossier : un nom et un parent (null : la racine). L'arborescence se reconstruit avec `parentId`. */
export interface FolderItem {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Avec combien de personnes ce dossier est partagé directement (jamais lesquelles). Absent dans la réponse d'une création ou d'un renommage. */
  shareCount?: number;
  /** Ce dossier, ou un dossier qui le contient, est partagé AVEC moi : j'en vois le contenu. */
  sharedWithMe?: boolean;
}

/** Un dossier que d'autres ont partagé avec moi (directement). */
export interface SharedFolderItem {
  share: { id: string; sharedAt: string; message: string | null; sharedBy: { id: string; name: string } | null };
  folder: { id: string; name: string; parentId: string | null };
}

/** Une ligne de l'historique des opérations de l'organisation. */
export interface ActivityItem {
  id: string;
  action: string;
  actor: { id: string; name: string } | null;
  resourceType: string | null;
  resourceId: string | null;
  metadata: Record<string, string | number | boolean | null> | null;
  createdAt: string;
}

export interface MemberItem {
  id: string;
  userId: string;
  name: string;
  /** Visible seulement pour le propriétaire et les administrateurs. */
  email: string | null;
  role: string;
  joinedAt: string;
}

export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export interface InvitationItem {
  id: string;
  email: string;
  role: string;
  status: InvitationStatus;
  expiresAt: string;
  createdAt: string;
  lastSentAt: string;
  sendCount: number;
  invitedBy: string | null;
}

/** Les places de l'offre : membres plus invitations en attente, sur la limite. */
export interface SeatsInfo {
  members: number;
  pendingInvitations: number;
  limit: number;
}

export interface ShareItem {
  id: string;
  recipient: { id: string; name: string };
  sharedBy: { id: string; name: string } | null;
  message: string | null;
  createdAt: string;
}

export interface SharedItem {
  share: { id: string; sharedAt: string; message: string | null; sharedBy: { id: string; name: string } | null };
  document: DocumentItem;
}

export interface NotificationItem {
  id: string;
  type: "DOCUMENT_SHARED" | "SHARE_REVOKED" | "FOLDER_SHARED" | "FOLDER_SHARE_REVOKED" | "EXTERNAL_SHARE_REQUESTED" | "EXTERNAL_SHARE_ACCEPTED" | "EXTERNAL_SHARE_REJECTED" | "EXTERNAL_SHARE_REVOKED";
  text: string;
  message: string | null;
  read: boolean;
  createdAt: string;
  organizationId: string | null;
  resource: { type: string; id: string } | null;
}

// ------------------------------------------------------------------ partages entre organisations

export type ExternalShareStatus = "PENDING" | "ACCEPTED" | "REJECTED" | "REVOKED" | "EXPIRED";

/** Un partage avec une AUTRE organisation, vu d'un côté (`direction`). `counterpart` est l'autre organisation. */
export interface ExternalShareItem {
  id: string;
  direction: "sent" | "received";
  status: ExternalShareStatus;
  audience: "ADMINS" | "ALL_MEMBERS";
  message: string | null;
  expiresAt: string;
  createdAt: string;
  respondedAt: string | null;
  lastAccessAt: string | null;
  resource: { type: "folder" | "document"; name: string };
  counterpart: { name: string | null; slug: string | null };
  createdBy: string | null;
}

/** Ce que contient un partage reçu : le dossier courant (sous-dossiers et fichiers), ou le fichier partagé seul. Lecture seule. */
export interface ExternalContent {
  share: { id: string; ownerName: string; resource: { type: "folder" | "document"; name: string }; expiresAt: string };
  path: Array<{ id: string; name: string }>;
  folders: Array<{ id: string; name: string }>;
  documents: Array<{ id: string; name: string; contentType: string; sizeBytes: number; createdAt: string }>;
}

export const EXTERNAL_STATUS_LABELS: Record<ExternalShareStatus, string> = {
  PENDING: "En attente",
  ACCEPTED: "Actif",
  REJECTED: "Refusé",
  REVOKED: "Retiré",
  EXPIRED: "Expiré",
};

/** Les durées proposées à l'envoi : le serveur accepte de 1 à 90 jours, jamais davantage. */
export const EXTERNAL_DURATIONS = [
  { days: 1, label: "1 jour" },
  { days: 7, label: "7 jours" },
  { days: 14, label: "14 jours" },
  { days: 30, label: "30 jours" },
  { days: 60, label: "60 jours" },
  { days: 90, label: "90 jours (maximum)" },
] as const;

const ROLE_LABELS: Record<string, string> = { OWNER: "Propriétaire", ADMIN: "Administrateur", MEMBER: "Membre" };

/** Le rôle de l'utilisateur dans l'organisation, en français. */
export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

// ------------------------------------------------------------------ l'abonnement vu par l'organisation

/** Ce que voit TOUT membre : l'état et la date de fin. `expiringSoon` : actif, et fin dans 7 jours ou moins. */
export interface SubscriptionSummary {
  status: PlanInfo["status"];
  endsAt: string | null;
  daysRemaining: number | null;
  expiringSoon: boolean;
}

/** Ce que voient le propriétaire et les administrateurs (`GET /subscription`). Jamais les notes internes de la plateforme. */
export interface SubscriptionDetails {
  plan: { code: string; name: string };
  status: PlanInfo["status"];
  startsAt: string;
  endsAt: string | null;
  storageLimitBytes: number;
  maxUsers: number;
  seats: { members: number; pendingInvitations: number; limit: number; planSeats: number; extraSeats: number };
  archive: { status: string; tierCode: string | null; storageLimitBytes: number; endsAt: string | null } | null;
  overLimits: { users: boolean };
}

export interface SubscriptionHistoryEntry {
  id: string;
  kind: "PLAN" | "SEATS" | "ARCHIVE";
  createdAt: string;
  /** AUTOMATIC : attribuée à la création de l'organisation ; PLATFORM : décidée par DocDoc. */
  source: "AUTOMATIC" | "PLATFORM";
  previous: Record<string, string | number | null> | null;
  next: Record<string, string | number | null>;
}

/** « dans 3 jours », « demain », « aujourd'hui » : la fin d'un abonnement actif, en mots. */
export function endsInWords(daysRemaining: number): string {
  if (daysRemaining <= 0) return "aujourd'hui";
  if (daysRemaining === 1) return "demain";
  return `dans ${daysRemaining} jours`;
}

/** La phrase d'avertissement à montrer, ou null si tout va bien. `audience` : les administrateurs savent quoi faire, les autres préviennent. */
export function subscriptionWarning(summary: SubscriptionSummary, canManage: boolean): { tone: "warn" | "bad"; text: string } | null {
  const end = summary.endsAt ? formatDay(summary.endsAt) : "";
  if (summary.status === "EXPIRED") return { tone: "bad", text: `L'abonnement de votre organisation a expiré${end ? ` le ${end}` : ""} : les envois et les invitations sont bloqués, vos fichiers restent là. ${canManage ? "Contactez DocDoc pour le renouveler." : "Prévenez un administrateur de votre organisation."}` };
  if (summary.status === "SUSPENDED") return { tone: "bad", text: `L'abonnement de votre organisation est suspendu : les envois et les invitations sont bloqués, vos fichiers restent là. ${canManage ? "Contactez DocDoc pour le réactiver." : "Prévenez un administrateur de votre organisation."}` };
  if (summary.status === "CANCELLED") return { tone: "bad", text: `L'abonnement de votre organisation est annulé : les envois et les invitations sont bloqués, vos fichiers restent là. ${canManage ? "Contactez DocDoc pour le rétablir." : "Prévenez un administrateur de votre organisation."}` };
  if (summary.expiringSoon && summary.daysRemaining !== null) return { tone: "warn", text: `L'abonnement de votre organisation se termine ${endsInWords(summary.daysRemaining)}${end ? ` (le ${end})` : ""}. ${canManage ? "Contactez DocDoc pour le renouveler." : "Prévenez un administrateur pour qu'il soit renouvelé."}` };
  return null;
}

// ------------------------------------------------------------------ administration de la plateforme (SUPER_ADMIN)

export type SubscriptionStatus = "ACTIVE" | "EXPIRED" | "SUSPENDED" | "CANCELLED";

export interface AdminDashboard {
  organizations: { total: number; active: number; suspended: number };
  users: { total: number; verified: number; superAdmins: number };
  documents: { available: number; archived: number };
  storage: { usedBytes: number; archiveUsedBytes: number };
  plans: Array<{ code: string; name: string; organizations: number }>;
  expiringSoon: number;
  archives: number;
}

export interface AdminOrganizationRow {
  id: string;
  name: string;
  slug: string;
  contactEmail: string;
  status: "ACTIVE" | "SUSPENDED";
  createdAt: string;
  owner: { name: string; email: string } | null;
  members: number;
  plan: { code: string; name: string } | null;
  subscriptionStatus: SubscriptionStatus | null;
  endsAt: string | null;
  storageLimitBytes: number | null;
  storageUsedBytes: number;
  maxUsers: number | null;
  hasArchive: boolean;
}

export interface AdminSeatPack {
  id: string;
  packCode: string;
  seats: number;
  price: number;
  status: string;
  startsAt: string;
  endsAt: string | null;
  adminNotes: string | null;
}

export interface AdminOrganizationDetail {
  organization: { id: string; name: string; slug: string; contactEmail: string; status: "ACTIVE" | "SUSPENDED"; createdAt: string };
  owners: Array<{ name: string; email: string }>;
  counts: { members: number; pendingInvitations: number; documents: number; archivedDocuments: number };
  usage: { usedBytes: number; reservedBytes: number; archiveUsedBytes: number };
  subscription: {
    plan: { code: string; name: string };
    status: SubscriptionStatus;
    startsAt: string;
    endsAt: string | null;
    storageLimitBytes: number;
    maxUsers: number;
    features: string[];
    adminNotes: string | null;
  } | null;
  effective: { maxUsers: number; extraSeats: number; archiveActive: boolean; archiveLimitBytes: number };
  seatPacks: AdminSeatPack[];
  archive: { tierCode: string | null; status: string; storageLimitBytes: number; startsAt: string; endsAt: string | null; adminNotes: string | null } | null;
}

export interface AdminHistoryItem {
  id: string;
  kind: string;
  previous: Record<string, unknown> | null;
  next: Record<string, unknown> | null;
  reason: string | null;
  changedBy: string | null;
  createdAt: string;
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  status: string;
  platformRole: "USER" | "SUPER_ADMIN";
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  organizations: number;
}

export interface AdminAuditItem {
  id: string;
  action: string;
  admin: { id: string; name: string };
  targetType: string | null;
  targetId: string | null;
  organizationName: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = { ACTIVE: "Actif", EXPIRED: "Expiré", SUSPENDED: "Suspendu", CANCELLED: "Annulé" };
export const subscriptionStatusLabel = (status: string | null) => (status ? (SUBSCRIPTION_STATUS_LABELS[status] ?? status) : "Aucun abonnement");

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "organization.status_changed": "Statut de l'organisation",
  "subscription.assigned": "Offre attribuée",
  "subscription.updated": "Abonnement modifié",
  "seat_pack.granted": "Lot d'utilisateurs ajouté",
  "seat_pack.cancelled": "Lot d'utilisateurs annulé",
  "archive.set": "Archive modifiée",
};

/** Les prix sont des francs CFA entiers : « 15 000 FCFA ». */
export function formatFcfa(amount: number): string {
  return `${new Intl.NumberFormat("fr-FR").format(amount)} FCFA`;
}

const SIZE_UNITS = { Mo: 1024 ** 2, Go: 1024 ** 3, To: 1024 ** 4 } as const;
export type SizeUnit = keyof typeof SIZE_UNITS;

/** « 20 » + « Go » donne des octets entiers ; null si la saisie n'est pas un nombre positif. Virgule ou point acceptés. */
export function sizeToBytes(value: string, unit: SizeUnit): number | null {
  const number = Number(value.trim().replace(",", "."));
  if (!value.trim() || !Number.isFinite(number) || number <= 0) return null;
  const bytes = Math.round(number * SIZE_UNITS[unit]);
  return Number.isSafeInteger(bytes) ? bytes : null;
}

/** Lit `meta` d'une réponse paginée. */
export function pageMeta(meta: Record<string, unknown>): PageMeta {
  return { page: Number(meta["page"] ?? 1), pageSize: Number(meta["pageSize"] ?? 25), total: Number(meta["total"] ?? 0), totalPages: Math.max(1, Number(meta["totalPages"] ?? 1)) };
}
