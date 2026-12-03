import { NextRequest } from "next/server";

import type { RouteHandler } from "@/server/http/define-route";
import { sessionCookieName } from "@/server/http/session-cookie";

/**
 * Un « navigateur » de test : il appelle les VRAIS Route Handlers (les fichiers app/api/v1/**\/route.ts),
 * avec de vraies NextRequest, un vrai cookie de session et la vraie base. Il retient les cookies comme
 * le ferait un navigateur. Aucun mock : un test qui passe ici passerait derrière un serveur HTTP.
 */
const loaders = import.meta.glob<Record<string, RouteHandler>>("../../app/api/v1/**/route.ts");

interface RouteMatcher {
  regex: RegExp;
  names: string[];
  load: () => Promise<Record<string, RouteHandler>>;
}

const matchers: RouteMatcher[] = Object.entries(loaders).map(([file, load]) => {
  const path = file.replace("../../app/api", "/api").replace(/\/route\.ts$/, "");
  const names: string[] = [];
  const pattern = path
    .split("/")
    .map((segment) => {
      const dynamic = segment.match(/^\[(.+)\]$/);
      if (dynamic?.[1]) {
        names.push(dynamic[1]);
        return "([^/]+)";
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { regex: new RegExp(`^${pattern}$`), names, load };
});

export interface ApiResult {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Headers;
  setCookies: string[];
  /** Le corps tel quel (octets), pour une réponse qui n'est pas du JSON (une archive ZIP). Seulement avec `binary: true`. */
  bytes?: Buffer;
}

export interface CallOptions {
  body?: unknown;
  /** Corps envoyé tel quel (pour tester un JSON invalide ou un corps énorme). */
  rawBody?: string;
  headers?: Record<string, string>;
  /** L'en-tête Origin. Par défaut l'origine de l'application ; null pour ne pas en envoyer. */
  origin?: string | null;
  /** Envoyer les cookies du « navigateur » (oui par défaut). */
  withCookies?: boolean;
  /** Lire le corps comme des octets (`bytes`) au lieu de JSON. */
  binary?: boolean;
}

export const APP_ORIGIN = "http://localhost:3000";

export class ApiClient {
  private readonly jar = new Map<string, string>();

  constructor(
    readonly ip = "203.0.113.10",
    readonly userAgent = "vitest-browser/1.0",
  ) {}

  /** Le jeton de session que ce « navigateur » détient (undefined s'il n'est pas connecté). */
  get sessionToken(): string | undefined {
    return this.jar.get(sessionCookieName());
  }

  set sessionToken(value: string | undefined) {
    if (value === undefined) this.jar.delete(sessionCookieName());
    else this.jar.set(sessionCookieName(), value);
  }

  /** Un autre « navigateur » qui a les mêmes cookies (même session). */
  clone(ip = this.ip): ApiClient {
    const copy = new ApiClient(ip, this.userAgent);
    for (const [name, value] of this.jar) copy.jar.set(name, value);
    return copy;
  }

  async call(method: string, path: string, options: CallOptions = {}): Promise<ApiResult> {
    const url = new URL(path, APP_ORIGIN);
    const matcher = matchers.find((candidate) => candidate.regex.test(url.pathname));
    if (!matcher) throw new Error(`Aucune route ne correspond à ${method} ${url.pathname}`);

    const match = url.pathname.match(matcher.regex)!;
    const params = Object.fromEntries(matcher.names.map((name, index) => [name, decodeURIComponent(match[index + 1] ?? "")]));

    const headers = new Headers({ "x-real-ip": this.ip, "user-agent": this.userAgent, ...options.headers });
    const sendsBody = options.body !== undefined || options.rawBody !== undefined;
    if (sendsBody && !headers.has("content-type")) headers.set("content-type", "application/json");
    const origin = options.origin === undefined ? APP_ORIGIN : options.origin;
    if (origin && !headers.has("origin")) headers.set("origin", origin);
    if (options.withCookies !== false && this.jar.size > 0) {
      headers.set("cookie", [...this.jar].map(([name, value]) => `${name}=${value}`).join("; "));
    }

    const request = new NextRequest(url, {
      method,
      headers,
      body: options.rawBody ?? (options.body !== undefined ? JSON.stringify(options.body) : undefined),
    });

    const routeModule = await matcher.load();
    const handler = routeModule[method.toUpperCase()];
    if (!handler) return { status: 405, body: null, headers: new Headers(), setCookies: [] };

    const response = await handler(request, { params: Promise.resolve(params) });
    const setCookies = response.headers.getSetCookie();
    this.absorb(setCookies);

    if (options.binary) return { status: response.status, body: null, headers: response.headers, setCookies, bytes: Buffer.from(await response.arrayBuffer()) };
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers, setCookies };
  }

  private absorb(setCookies: string[]): void {
    for (const line of setCookies) {
      const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const expired = attributes.some((attribute) => /^max-age=0$/i.test(attribute)) || value === "";
      if (expired) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }

  get = (path: string, options?: CallOptions) => this.call("GET", path, options);
  post = (path: string, body?: unknown, options: CallOptions = {}) => this.call("POST", path, { ...options, body });
  put = (path: string, body?: unknown, options: CallOptions = {}) => this.call("PUT", path, { ...options, body });
  patch = (path: string, body?: unknown, options: CallOptions = {}) => this.call("PATCH", path, { ...options, body });
  delete = (path: string, options?: CallOptions) => this.call("DELETE", path, options);
}
