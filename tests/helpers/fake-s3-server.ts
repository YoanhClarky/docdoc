import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

/**
 * Un faux serveur Amazon S3 qui VÉRIFIE LES SIGNATURES des adresses signées (AWS Signature V4, paramètres dans l'adresse), avec sa
 * propre implémentation du calcul (node:crypto), indépendante de celle du kit AWS. Si le kit signe autre chose que ce que DocDoc croit
 * signer (en-têtes, taille, type, chemin, expiration), ce serveur répond 403 SignatureDoesNotMatch comme le ferait S3.
 *
 * Il comprend, en adressage par chemin (/bucket/clé) : PUT et GET par adresse signée, HEAD et DELETE (reconnus, mais leur en-tête
 * Authorization n'est pas vérifié : ils ne sont pas signés dans l'adresse).
 * Il ne remplace pas AWS : il ne vérifie ni les droits IAM ni le chiffrement réel.
 */
export const TEST_CREDENTIALS = { accessKeyId: "AKIATESTTESTTESTTEST", secretAccessKey: "secret-de-test-qui-nest-pas-un-vrai-secret" };

const sha256Hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
const awsEncode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

export interface FakeObject {
  body: Buffer;
  contentType: string;
}

export interface FakeRequestLog {
  method: string;
  path: string;
  query: Record<string, string>;
  presigned: boolean;
  verdict: "ok" | "signature-mismatch" | "expired" | "no-signature" | "not-found" | "other";
}

export async function startFakeS3(options: { bucket: string; region: string; /** Port fixe (sinon un port libre au hasard). */ port?: number; /** Répond comme un bucket dont le CORS autorise ces origines, pour tester un navigateur réel. */ corsOrigins?: string[] }) {
  const objects = new Map<string, FakeObject>();
  const requests: FakeRequestLog[] = [];
  const failures: number[] = [];
  let clockOffsetMs = 0;
  const now = () => Date.now() + clockOffsetMs;

  const xml = (res: ServerResponse, status: number, code: string, message: string) => {
    res.writeHead(status, { "Content-Type": "application/xml" });
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message><RequestId>FAKE</RequestId></Error>`);
  };

  /** Recalcule la signature d'une adresse signée à partir de la requête reçue. Renvoie null si elle est bonne, sinon la raison du refus. */
  function verifyPresigned(req: IncomingMessage, url: URL): "ok" | "signature-mismatch" | "expired" | "no-signature" {
    const query = url.searchParams;
    const signature = query.get("X-Amz-Signature");
    if (!signature) return "no-signature";
    const credential = query.get("X-Amz-Credential") ?? "";
    const amzDate = query.get("X-Amz-Date") ?? "";
    const expires = Number(query.get("X-Amz-Expires") ?? "0");
    const signedHeaders = (query.get("X-Amz-SignedHeaders") ?? "").split(";");
    const [accessKeyId, date, region, service, terminator] = credential.split("/");
    if (accessKeyId !== TEST_CREDENTIALS.accessKeyId || service !== "s3" || terminator !== "aws4_request" || region !== options.region || query.get("X-Amz-Algorithm") !== "AWS4-HMAC-SHA256") return "signature-mismatch";

    const signedAt = Date.UTC(+amzDate.slice(0, 4), +amzDate.slice(4, 6) - 1, +amzDate.slice(6, 8), +amzDate.slice(9, 11), +amzDate.slice(11, 13), +amzDate.slice(13, 15));
    if (now() > signedAt + expires * 1000) return "expired";

    const canonicalUri = url.pathname.split("/").map((segment) => awsEncode(decodeURIComponent(segment))).join("/");
    const canonicalQuery = [...query.entries()]
      .filter(([name]) => name !== "X-Amz-Signature")
      .map(([name, value]) => [awsEncode(name), awsEncode(value)] as const)
      .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
      .map(([name, value]) => `${name}=${value}`)
      .join("&");
    const canonicalHeaders = signedHeaders.map((name) => `${name}:${String(req.headers[name] ?? "").trim().replace(/\s+/g, " ")}\n`).join("");
    const canonicalRequest = [req.method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
    const scope = `${date}/${region}/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
    const key = hmac(hmac(hmac(hmac(`AWS4${TEST_CREDENTIALS.secretAccessKey}`, date ?? ""), region ?? ""), "s3"), "aws4_request");
    const expected = createHmac("sha256", key).update(stringToSign).digest("hex");
    return expected === signature ? "ok" : "signature-mismatch";
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");

    // CORS d'un bucket réel : la demande préalable (OPTIONS) du navigateur, puis les en-têtes sur chaque réponse.
    const origin = String(req.headers.origin ?? "");
    if (options.corsOrigins && origin) {
      if (!options.corsOrigins.includes(origin)) {
        res.writeHead(403);
        return res.end();
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Expose-Headers", "ETag");
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.writeHead(200, { "Access-Control-Allow-Methods": "PUT, GET", "Access-Control-Allow-Headers": String(req.headers["access-control-request-headers"] ?? "Content-Type"), "Access-Control-Max-Age": "3000" });
        return res.end();
      }
    }
    const [bucket, ...rest] = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    const key = rest.join("/");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const query = Object.fromEntries(url.searchParams);
    const presigned = url.searchParams.has("X-Amz-Signature");
    const log = (verdict: FakeRequestLog["verdict"]) => requests.push({ method: req.method ?? "", path: url.pathname, query, presigned, verdict });

    const failure = failures.shift();
    if (failure) {
      log("other");
      res.writeHead(failure);
      return res.end();
    }
    if (bucket !== options.bucket || !key) {
      log("other");
      return xml(res, 404, "NoSuchBucket", "The specified bucket does not exist");
    }

    // Les appels du serveur lui-même (kit AWS) sont signés par en-tête (Authorization), pas par une adresse : lecture en flux et copie.
    // On vérifie la portée des identifiants (clé d'accès, région, service), pas le calcul de la signature (les adresses signées, elles, le sont).
    const headerSigned = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/\d{8}\/([^/]+)\/s3\/aws4_request/.exec(String(req.headers.authorization ?? ""));
    const headerAuthorized = headerSigned?.[1] === TEST_CREDENTIALS.accessKeyId && headerSigned?.[2] === options.region;
    const copySource = req.headers["x-amz-copy-source"];
    if (req.method === "PUT" && copySource) {
      if (!headerAuthorized) {
        log("no-signature");
        return xml(res, 403, "AccessDenied", "Access Denied");
      }
      const [sourceBucket, ...sourceRest] = decodeURIComponent(String(copySource)).replace(/^\//, "").split("/");
      const source = sourceBucket === options.bucket ? objects.get(sourceRest.join("/")) : undefined;
      if (!source) {
        log("not-found");
        return xml(res, 404, "NoSuchKey", "The specified key does not exist.");
      }
      objects.set(key, { body: Buffer.from(source.body), contentType: source.contentType });
      log("ok");
      res.writeHead(200, { "Content-Type": "application/xml" });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><CopyObjectResult><ETag>"fake"</ETag><LastModified>${new Date(now()).toISOString()}</LastModified></CopyObjectResult>`);
    }
    if (req.method === "GET" && !presigned && headerAuthorized) {
      const found = objects.get(key);
      if (!found) {
        log("not-found");
        return xml(res, 404, "NoSuchKey", "The specified key does not exist.");
      }
      log("ok");
      res.writeHead(200, { "Content-Type": found.contentType, "Content-Length": found.body.length });
      return res.end(found.body);
    }

    // PUT et GET d'un navigateur passent par une adresse signée : sans signature valide, refus. HEAD et DELETE sont reconnus tels quels.
    if (req.method === "PUT" || req.method === "GET") {
      const verdict = verifyPresigned(req, url);
      if (verdict !== "ok") {
        log(verdict);
        return xml(res, 403, verdict === "expired" ? "AccessDenied" : "SignatureDoesNotMatch", verdict === "expired" ? "Request has expired" : "The request signature we calculated does not match the signature you provided.");
      }
    }

    if (req.method === "PUT") {
      objects.set(key, { body, contentType: String(req.headers["content-type"] ?? "binary/octet-stream") });
      log("ok");
      res.writeHead(200, { ETag: '"fake"' });
      return res.end();
    }
    const object = objects.get(key);
    if (req.method === "GET") {
      if (!object) {
        log("not-found");
        return xml(res, 404, "NoSuchKey", "The specified key does not exist.");
      }
      log("ok");
      const headers: Record<string, string | number> = { "Content-Type": object.contentType, "Content-Length": object.body.length };
      const disposition = url.searchParams.get("response-content-disposition");
      if (disposition) headers["Content-Disposition"] = disposition;
      res.writeHead(200, headers);
      return res.end(object.body);
    }
    if (req.method === "HEAD") {
      if (!object) {
        log("not-found");
        res.writeHead(404);
        return res.end();
      }
      log("ok");
      // Le chiffrement par défaut du bucket (SSE-S3) s'applique à tout objet : HeadObject le déclare.
      res.writeHead(200, { "Content-Type": object.contentType, "Content-Length": object.body.length, "x-amz-server-side-encryption": "AES256" });
      return res.end();
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      log("ok");
      res.writeHead(204);
      return res.end();
    }
    log("other");
    return xml(res, 405, "MethodNotAllowed", "The specified method is not allowed against this resource.");
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("le faux S3 n'a pas démarré");

  return {
    url: `http://127.0.0.1:${address.port}`,
    objects,
    requests,
    /** Fait échouer les N prochaines requêtes avec ce code HTTP (500, 503...). */
    failNext(status: number, times = 1) {
      for (let i = 0; i < times; i++) failures.push(status);
    },
    /** Avance l'horloge du faux serveur (pour tester l'expiration des adresses sans attendre). */
    advanceTime(ms: number) {
      clockOffsetMs += ms;
    },
    /** Remet l'horloge du faux serveur à l'heure réelle (à appeler entre deux tests). */
    resetClock() {
      clockOffsetMs = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
