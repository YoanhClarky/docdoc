/**
 * Les erreurs que l'API sait expliquer. Chacune a un code stable (que le frontend peut tester), un
 * message pour l'utilisateur et un statut HTTP. Tout le reste est une erreur interne : le client n'en
 * voit jamais le détail.
 */
export type ErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "INVALID_REQUEST"
  | "PAYLOAD_TOO_LARGE"
  | "RATE_LIMIT_EXCEEDED"
  | "INVALID_CREDENTIALS"
  | "EMAIL_NOT_VERIFIED"
  | "ACCOUNT_SUSPENDED"
  | "INVALID_CODE"
  | "TWO_FACTOR_REQUIRED"
  | "TWO_FACTOR_ALREADY_ENABLED"
  | "TWO_FACTOR_NOT_ENABLED"
  | "TWO_FACTOR_MANDATORY"
  | "WEAK_PASSWORD"
  | "SESSION_NOT_FOUND"
  | "ORGANIZATION_NOT_FOUND"
  | "ORGANIZATION_SUSPENDED"
  | "ORGANIZATION_LIMIT_REACHED"
  | "MEMBER_NOT_FOUND"
  | "LAST_OWNER"
  | "INVALID_INVITATION"
  | "INVITATION_EXPIRED"
  | "INVITATION_ALREADY_PENDING"
  | "ALREADY_MEMBER"
  | "SUBSCRIPTION_LIMIT_REACHED"
  | "SUBSCRIPTION_INACTIVE"
  | "FEATURE_NOT_AVAILABLE"
  | "STORAGE_QUOTA_EXCEEDED"
  | "STORAGE_UNAVAILABLE"
  | "ARCHIVE_NOT_AVAILABLE"
  | "ARCHIVE_QUOTA_EXCEEDED"
  | "DOCUMENT_NOT_FOUND"
  | "FOLDER_NOT_FOUND"
  | "FOLDER_NOT_EMPTY"
  | "NAME_ALREADY_USED"
  | "INVALID_STATE"
  | "UPLOAD_INVALID"
  | "UPLOAD_EXPIRED"
  | "TOO_MANY_PENDING_UPLOADS"
  | "ARCHIVE_TOO_LARGE"
  | "RECIPIENT_NOT_FOUND"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "INTERNAL_SERVER_ERROR";

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;
  /** Secondes à attendre avant de réessayer (en-tête Retry-After). */
  readonly retryAfterSeconds?: number;

  constructor(code: ErrorCode, message: string, status: number, options: { details?: unknown; retryAfterSeconds?: number } = {}) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

/** Les erreurs les plus courantes, avec leur message : un même cas dit toujours la même chose. */
export const errors = {
  unauthorized: () => new AppError("UNAUTHORIZED", "Vous devez être connecté pour faire cela.", 401),
  forbidden: () => new AppError("FORBIDDEN", "Vous n'avez pas le droit de faire cela.", 403),
  notFound: () => new AppError("NOT_FOUND", "Ressource introuvable.", 404),
  invalidRequest: (message = "La requête est invalide.") => new AppError("INVALID_REQUEST", message, 400),
  rateLimited: (retryAfterSeconds: number) =>
    new AppError("RATE_LIMIT_EXCEEDED", "Trop de tentatives. Réessayez dans quelques instants.", 429, { retryAfterSeconds }),
  invalidCredentials: () => new AppError("INVALID_CREDENTIALS", "Adresse e-mail ou mot de passe incorrect.", 401),
  invalidCode: () => new AppError("INVALID_CODE", "Ce code est incorrect ou a expiré.", 400),
  /** L'organisation n'existe pas OU l'utilisateur n'en est pas membre : même réponse dans les deux cas. */
  organizationNotFound: () => new AppError("ORGANIZATION_NOT_FOUND", "Organisation introuvable.", 404),
  invalidInvitation: () => new AppError("INVALID_INVITATION", "Cette invitation n'est pas valide.", 400),
  /** Le document n'existe pas dans CETTE organisation (ou n'est pas encore disponible) : même réponse dans tous les cas. */
  documentNotFound: () => new AppError("DOCUMENT_NOT_FOUND", "Document introuvable.", 404),
  folderNotFound: () => new AppError("FOLDER_NOT_FOUND", "Dossier introuvable.", 404),
};
