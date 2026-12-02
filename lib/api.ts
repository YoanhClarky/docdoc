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
  type: "DOCUMENT_SHARED" | "SHARE_REVOKED";
  text: string;
  message: string | null;
  read: boolean;
  createdAt: string;
  organizationId: string | null;
  resource: { type: string; id: string } | null;
}

const ROLE_LABELS: Record<string, string> = { OWNER: "Propriétaire", ADMIN: "Administrateur", MEMBER: "Membre" };

/** Le rôle de l'utilisateur dans l'organisation, en français. */
export function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

/** Lit `meta` d'une réponse paginée. */
export function pageMeta(meta: Record<string, unknown>): PageMeta {
  return { page: Number(meta["page"] ?? 1), pageSize: Number(meta["pageSize"] ?? 25), total: Number(meta["total"] ?? 0), totalPages: Math.max(1, Number(meta["totalPages"] ?? 1)) };
}
