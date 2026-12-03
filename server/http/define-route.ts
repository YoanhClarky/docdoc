import { randomUUID } from "node:crypto";

import { unstable_rethrow } from "next/navigation";
import type { NextRequest, NextResponse } from "next/server";
import { z, ZodError } from "zod";

import { AppError, errors } from "@/server/lib/errors";
import { logger } from "@/server/lib/logger";
import { getRateLimiter } from "@/server/lib/rate-limit";
import { authenticateToken, type AuthContext } from "@/server/modules/auth/session.service";

import { assertSameOrigin, clientIp, DEFAULT_MAX_BODY_BYTES, ipRateKey, readJsonBody } from "./request";
import { errorResponse, successResponse } from "./respond";
import { clearSessionCookie, readSessionToken, setSessionCookie } from "./session-cookie";

// Messages de validation en français.
z.config(z.locales.fr());

/**
 * Le « contrôleur » HTTP, écrit une seule fois. Une route déclare ce qu'elle accepte (schémas Zod),
 * si elle exige une session, et ses limites de débit ; le reste est fait ici, toujours dans le même ordre :
 *
 *   1. origine de la requête (CSRF)            5. validation des paramètres, de la requête et du corps
 *   2. limites par adresse IP                  6. session (et e-mail vérifié si la route l'exige)
 *   3. lecture bornée du corps                 7. limites par clé métier (une adresse e-mail...)
 *   4. ...                                     8. appel du service, puis réponse uniforme
 *
 * Refus par défaut : une route sans `auth` explicite n'existe pas. Les erreurs inconnues deviennent
 * un 500 sans détail ; la cause est dans le journal, avec l'identifiant de requête.
 */

export interface Limit {
  /** Nom du compteur, pour le message de journal. */
  name: string;
  /** La clé comptée (adresse, adresse+IP...). Déjà normalisée par l'appelant. */
  key: string;
  limit: number;
  windowSeconds: number;
}

export interface IpLimit {
  name: string;
  limit: number;
  windowSeconds: number;
}

export type CookieOperation = { type: "set-session"; token: string; expiresAt: Date } | { type: "clear-session" };

export interface HandlerResult {
  status?: number;
  data: unknown;
  meta?: unknown;
  cookies?: CookieOperation[];
  /** Une réponse déjà prête, envoyée telle quelle (un fichier ou une archive en flux) au lieu de l'enveloppe JSON habituelle. */
  raw?: Response;
}

/** Réponse de succès. `ok({...}, { cookies })` pour poser ou effacer le cookie de session. */
export function ok(data: unknown, extra: Omit<HandlerResult, "data"> = {}): HandlerResult {
  return { data, ...extra };
}

/** Une réponse en flux (téléchargement d'une archive) : le contrôleur applique les mêmes contrôles qu'ailleurs, puis la renvoie telle quelle. */
export function stream(response: Response): HandlerResult {
  return { data: null, raw: response };
}

export interface RouteContext<P, Q, B, A> {
  request: NextRequest;
  params: P;
  query: Q;
  body: B;
  auth: A;
  ip: string | null;
  userAgent: string | null;
  requestId: string;
}

interface RouteConfig<P, Q, B, A> {
  params?: z.ZodType<P>;
  query?: z.ZodType<Q>;
  body?: z.ZodType<B>;
  /** Limites par adresse IP, appliquées avant même de lire le corps. */
  ipLimits?: IpLimit[];
  /** Limites par clé métier, calculées une fois la requête validée. */
  limits?: (input: { params: P; query: Q; body: B; ip: string | null; auth: A }) => Limit[];
  /** Pour une route à session : exige un e-mail vérifié (opérations sensibles). */
  requireVerifiedEmail?: boolean;
  maxBodyBytes?: number;
  handler: (ctx: RouteContext<P, Q, B, A>) => Promise<HandlerResult>;
}

type NextRouteContext = { params: Promise<Record<string, string | string[]>> };
export type RouteHandler = (request: NextRequest, context: NextRouteContext) => Promise<Response>;

function zodToAppError(error: ZodError): AppError {
  const details = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  return new AppError("VALIDATION_ERROR", "Certaines informations sont invalides.", 422, { details });
}

function applyCookies(response: NextResponse, operations: CookieOperation[] = []): void {
  for (const operation of operations) {
    if (operation.type === "set-session") setSessionCookie(response, operation.token, operation.expiresAt);
    else clearSessionCookie(response);
  }
}

function build<P, Q, B, A>(config: RouteConfig<P, Q, B, A>, needsSession: boolean): RouteHandler {
  return async (request, routeContext) => {
    const requestId = randomUUID();
    const startedAt = Date.now();
    const limiter = getRateLimiter();
    let userId: string | undefined;

    const enforce = (limits: Limit[]) => {
      for (const rule of limits) {
        const decision = limiter.consume(`${rule.name}:${rule.key}`, rule.limit, rule.windowSeconds);
        if (!decision.allowed) {
          logger.warn({ requestId, limit: rule.name }, "limite de débit atteinte");
          throw errors.rateLimited(decision.retryAfterSeconds);
        }
      }
    };

    try {
      assertSameOrigin(request);

      const ip = clientIp(request.headers);
      const userAgent = request.headers.get("user-agent");
      if (ip) enforce((config.ipLimits ?? []).map((rule) => ({ ...rule, key: ipRateKey(ip) })));

      const rawParams = await routeContext.params;
      const params = config.params ? config.params.parse(rawParams) : (rawParams as unknown as P);
      const query = config.query ? config.query.parse(Object.fromEntries(request.nextUrl.searchParams)) : (undefined as Q);
      const body = config.body ? config.body.parse(await readJsonBody(request, config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES)) : (undefined as B);

      let auth = null as A;
      if (needsSession) {
        const context = await authenticateToken(readSessionToken(request));
        if (!context) throw errors.unauthorized();
        userId = context.user.id;
        if (config.requireVerifiedEmail && !context.user.emailVerifiedAt) {
          throw new AppError("EMAIL_NOT_VERIFIED", "Vérifiez votre adresse e-mail pour faire cela.", 403);
        }
        auth = context as unknown as A;
      }

      enforce(config.limits?.({ params, query, body, ip, auth }) ?? []);

      const result = await config.handler({ request, params, query, body, auth, ip, userAgent, requestId });
      let response: Response;
      if (result.raw) {
        response = result.raw;
        response.headers.set("X-Request-Id", requestId);
      } else {
        const json = successResponse(result.data, requestId, { status: result.status, meta: result.meta });
        applyCookies(json, result.cookies);
        response = json;
      }
      logger.info({ requestId, method: request.method, path: request.nextUrl.pathname, status: response.status, durationMs: Date.now() - startedAt, userId }, "requête");
      return response;
    } catch (caught) {
      // Les interruptions internes de Next.js (arrêt du pré-rendu, notFound, redirect...) ne sont pas des erreurs de
      // l'application : les avaler ferait croire à Next qu'une route dynamique est statique, ou renverrait un 500 à tort.
      unstable_rethrow(caught);

      const error =
        caught instanceof AppError
          ? caught
          : caught instanceof ZodError
            ? zodToAppError(caught)
            : new AppError("INTERNAL_SERVER_ERROR", "Une erreur interne est survenue. Réessayez plus tard.", 500);

      if (error.code === "INTERNAL_SERVER_ERROR") {
        // La cause (inconnue du client) va au journal avec l'identifiant de requête, que le client reçoit dans X-Request-Id.
        logger.error({ requestId, method: request.method, path: request.nextUrl.pathname, error: caught instanceof Error ? { name: caught.name, message: caught.message, stack: caught.stack } : String(caught) }, "erreur interne");
      } else {
        logger.info({ requestId, method: request.method, path: request.nextUrl.pathname, status: error.status, code: error.code, durationMs: Date.now() - startedAt, userId }, "requête refusée");
      }
      return errorResponse(error, requestId);
    }
  };
}

/** Une route ouverte à tous (inscription, connexion...). Elle n'a quand même rien de plus permissif : mêmes contrôles d'origine et de validation. */
export function publicRoute<P = undefined, Q = undefined, B = undefined>(config: RouteConfig<P, Q, B, null>): RouteHandler {
  return build(config, false);
}

/** Une route qui exige une session valide. */
export function sessionRoute<P = undefined, Q = undefined, B = undefined>(config: RouteConfig<P, Q, B, AuthContext>): RouteHandler {
  return build(config, true);
}
