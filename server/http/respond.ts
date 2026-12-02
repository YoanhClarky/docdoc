import { NextResponse } from "next/server";

import { AppError } from "@/server/lib/errors";

/**
 * Le format unique des réponses de l'API :
 *   succès : { "success": true,  "data": ..., "meta": ... }
 *   erreur : { "success": false, "error": { "code": "...", "message": "..." } }
 * Jamais de trace d'appels, de requête SQL ni de secret dans une erreur.
 */

/** En-têtes de toutes les réponses de l'API : rien ne doit être mis en cache ni interprété comme une page. */
const API_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/** Les tailles sont des BigInt en base : JSON ne les connaît pas. Un nombre tant qu'il est sûr (jusqu'à 9 Po), sinon du texte. */
function replacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(value) : value.toString();
  return value;
}

function json(body: unknown, status: number, requestId: string, extraHeaders: Record<string, string> = {}): NextResponse {
  return new NextResponse(JSON.stringify(body, replacer), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "X-Request-Id": requestId, ...API_HEADERS, ...extraHeaders },
  });
}

export function successResponse(data: unknown, requestId: string, options: { status?: number; meta?: unknown; headers?: Record<string, string> } = {}): NextResponse {
  return json({ success: true, data, meta: options.meta ?? {} }, options.status ?? 200, requestId, options.headers);
}

export function errorResponse(error: AppError, requestId: string): NextResponse {
  const headers: Record<string, string> = {};
  if (error.retryAfterSeconds) headers["Retry-After"] = String(error.retryAfterSeconds);
  const body: { success: false; error: { code: string; message: string; details?: unknown } } = {
    success: false,
    error: { code: error.code, message: error.message },
  };
  if (error.details !== undefined) body.error.details = error.details;
  return json(body, error.status, requestId, headers);
}
