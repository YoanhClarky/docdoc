import { isIP } from "node:net";

import { appOrigin, getEnv } from "@/server/config/env";
import { AppError, errors } from "@/server/lib/errors";

/** L'adresse IP du visiteur, telle que la transmet le serveur web (CLIENT_IP_HEADER). Null si absente ou invalide. */
export function clientIp(headers: Headers): string | null {
  const raw = headers.get(getEnv().CLIENT_IP_HEADER);
  if (!raw) return null;
  const candidate = (raw.split(",")[0] ?? "").trim();
  return isIP(candidate) ? candidate : null;
}

/**
 * La clé sous laquelle on compte les requêtes d'un visiteur. Une IPv6 est ramenée à son préfixe /64 :
 * un visiteur reçoit en général tout un /64, et compter chaque adresse laisserait tourner autour de la limite.
 */
export function ipRateKey(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const groups = ip.split(":");
  if (ip.includes("::")) {
    // Développe « :: » pour retrouver les quatre premiers groupes.
    const [head = "", tail = ""] = ip.split("::");
    const headGroups = head ? head.split(":") : [];
    const tailGroups = tail ? tail.split(":") : [];
    const full = [...headGroups, ...Array(8 - headGroups.length - tailGroups.length).fill("0"), ...tailGroups];
    return `${full.slice(0, 4).join(":")}::/64`;
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * Protection CSRF : une requête qui modifie quelque chose doit venir de notre propre site. Les
 * navigateurs envoient toujours l'en-tête Origin sur ces requêtes ; il doit être exactement
 * l'origine de APP_URL. (En plus du cookie SameSite=Lax.) Les clients qui ne sont pas des
 * navigateurs doivent donc envoyer cet en-tête eux-mêmes.
 */
export function assertSameOrigin(request: Request): void {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
  const origin = request.headers.get("origin");
  if (origin !== appOrigin()) {
    throw new AppError("FORBIDDEN", "Cette requête ne provient pas de l'application.", 403);
  }
}

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

/**
 * Lit le corps JSON d'une requête sans jamais en charger plus que `maxBytes` en mémoire : le contrôle
 * se fait pendant la lecture, pas seulement sur l'en-tête Content-Length, que l'on peut mentir ou omettre.
 */
export async function readJsonBody(request: Request, maxBytes = DEFAULT_MAX_BODY_BYTES): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(\s*;|$)/i.test(contentType)) {
    throw errors.invalidRequest("Le corps de la requête doit être du JSON (Content-Type: application/json).");
  }
  const tooLarge = () => new AppError("PAYLOAD_TOO_LARGE", "La requête est trop volumineuse.", 413);

  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();

  const reader = request.body?.getReader();
  if (!reader) throw errors.invalidRequest("Le corps de la requête est vide.");

  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  if (received === 0) throw errors.invalidRequest("Le corps de la requête est vide.");

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw errors.invalidRequest("Le corps de la requête n'est pas du JSON valide.");
  }
}
