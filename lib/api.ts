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
    throw new ApiError(payload?.error?.code ?? "UNKNOWN", payload?.error?.message ?? "Une erreur est survenue. Réessayez.", response.status, payload?.error?.details);
  }
  return { data: payload.data as T, meta: payload.meta ?? {} };
}

// ------------------------------------------------------------------ ce que l'API renvoie

export interface UserView {
  id: string;
  email: string;
  name: string;
  twoFactorEnabled: boolean;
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

/** Un libellé court pour la colonne « Type ». */
export function kindOf(contentType: string, name: string): string {
  const type = contentType.toLowerCase();
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (type === "application/pdf" || extension === "pdf") return "PDF";
  if (type.startsWith("image/")) return "Image";
  if (type.startsWith("video/")) return "Vidéo";
  if (type.startsWith("audio/")) return "Audio";
  if (type.includes("spreadsheet") || type.includes("excel") || type === "text/csv" || ["xls", "xlsx", "ods", "csv"].includes(extension)) return "Tableur";
  if (type.includes("word") || type.includes("presentation") || type.includes("powerpoint") || type.includes("opendocument") || ["doc", "docx", "odt", "ppt", "pptx", "odp", "rtf"].includes(extension)) return "Document";
  if (type.startsWith("text/") || ["txt", "md", "json", "xml"].includes(extension)) return "Texte";
  if (type.includes("zip") || type.includes("compressed") || type.includes("tar") || ["zip", "rar", "7z", "gz", "tar"].includes(extension)) return "Archive";
  return "Fichier";
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]![0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]![0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}
