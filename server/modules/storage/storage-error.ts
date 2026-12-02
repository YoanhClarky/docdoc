import { AppError } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";

/** Le stockage ne répond pas (S3 en panne, identifiants refusés, configuration absente). La cause va au journal, jamais au client. */
export function storageUnavailable(cause?: unknown): AppError {
  if (cause !== undefined) logger.error({ error: cause instanceof Error ? { name: cause.name, message: cause.message } : String(cause) }, "stockage S3 indisponible");
  return new AppError("STORAGE_UNAVAILABLE", "Le stockage des documents est momentanément indisponible. Réessayez dans quelques instants.", 503);
}
