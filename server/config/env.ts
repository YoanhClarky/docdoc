import { z } from "zod";

/**
 * Les variables d'environnement, validées une fois. Une variable absente ou invalide fait échouer
 * le démarrage avec un message clair, plutôt que de laisser le serveur tourner à moitié configuré.
 *
 * Aucun secret n'a de valeur par défaut, et aucune variable NEXT_PUBLIC_ ne porte un secret.
 */

/** Une variable laissée vide dans .env (« MAIL_PORT= ») compte comme absente. */
const emptyToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const optionalString = z.preprocess(emptyToUndefined, z.string().optional());

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z.string().min(1, "DATABASE_URL est obligatoire"),

    /** Sert à signer (HMAC) les codes courts et à chiffrer les secrets TOTP. En changer invalide les codes en cours et les secrets TOTP enregistrés. */
    AUTH_SECRET: z.string().min(32, "AUTH_SECRET doit faire au moins 32 caractères (openssl rand -hex 32)"),
    /** Adresse publique du site. Sert à vérifier l'origine des requêtes et à écrire les liens des e-mails. */
    APP_URL: z.url("APP_URL doit être une adresse complète, par exemple https://docdoc.codigone.com"),
    /** En-tête où le serveur web (nginx) met l'adresse IP du visiteur. Jamais x-forwarded-for, qui se falsifie. */
    CLIENT_IP_HEADER: z.preprocess(emptyToUndefined, z.string().default("x-real-ip")),
    LOG_LEVEL: z.preprocess(emptyToUndefined, z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional()),

    /** Durée de validité d'une invitation, en jours. */
    INVITATION_TTL_DAYS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(30).default(7)),

    /**
     * Stockage des documents (Amazon S3). Les identifiants AWS (AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) sont lus
     * par le kit AWS lui-même, qui sait aussi prendre ceux du rôle IAM de la machine : ils ne passent pas par ici.
     */
    AWS_REGION: optionalString,
    AWS_S3_BUCKET: optionalString,
    /** Adresse d'un stockage compatible S3 (MinIO, LocalStack, faux S3 de test). Absente : le vrai Amazon S3. En production : https obligatoire. */
    AWS_S3_ENDPOINT: z.preprocess(emptyToUndefined, z.url("AWS_S3_ENDPOINT doit être une adresse complète").optional()),
    AWS_ACCESS_KEY_ID: optionalString,
    AWS_SECRET_ACCESS_KEY: optionalString,
    /** Durée de validité de l'adresse d'envoi d'un document vers S3, en secondes. */
    UPLOAD_URL_TTL_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(60).max(3600).default(900)),
    /** Durée de validité de l'adresse de téléchargement d'un document, en secondes : courte, on la redemande à chaque téléchargement. */
    DOWNLOAD_URL_TTL_SECONDS: z.preprocess(emptyToUndefined, z.coerce.number().int().min(10).max(600).default(60)),

    EMAIL_FROM: z.preprocess(emptyToUndefined, z.string().default("DocDoc")),
    MAIL_HOST: optionalString,
    MAIL_PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).optional()),
    MAIL_SECURE: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).optional()),
    MAIL_USER: optionalString,
    MAIL_PASSWORD: optionalString,
    MAIL_FROM: optionalString,
  })
  .superRefine((env, context) => {
    // En production, un serveur qui ne peut pas envoyer d'e-mails ne peut ni vérifier un compte ni réinitialiser un mot de passe.
    if (env.NODE_ENV === "production") {
      for (const name of ["MAIL_HOST", "MAIL_USER", "MAIL_PASSWORD", "MAIL_FROM"] as const) {
        if (!env[name]) context.addIssue({ code: "custom", path: [name], message: `${name} est obligatoire en production` });
      }
      if (!env.APP_URL.startsWith("https://")) context.addIssue({ code: "custom", path: ["APP_URL"], message: "APP_URL doit être en https en production" });
      if (env.AWS_S3_ENDPOINT && !env.AWS_S3_ENDPOINT.startsWith("https://")) context.addIssue({ code: "custom", path: ["AWS_S3_ENDPOINT"], message: "AWS_S3_ENDPOINT doit être en https en production" });
      for (const name of ["AWS_REGION", "AWS_S3_BUCKET"] as const) {
        if (!env[name]) context.addIssue({ code: "custom", path: [name], message: `${name} est obligatoire en production (stockage des documents)` });
      }
    }
    // Une clé d'accès sans son secret (ou l'inverse) est une erreur de copie : on la dit tout de suite.
    if (Boolean(env.AWS_ACCESS_KEY_ID) !== Boolean(env.AWS_SECRET_ACCESS_KEY)) {
      context.addIssue({ code: "custom", path: ["AWS_ACCESS_KEY_ID"], message: "AWS_ACCESS_KEY_ID et AWS_SECRET_ACCESS_KEY vont ensemble" });
    }
  });

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Les variables validées. Lues à la première utilisation puis gardées. */
export function getEnv(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    // Les noms et les messages seulement : jamais les valeurs, qui peuvent être des secrets.
    const problems = parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`).join("\n");
    throw new Error(`Configuration invalide :\n${problems}`);
  }
  cached = parsed.data;
  return cached;
}

/** Pour les tests : oublie la configuration lue, afin d'en relire une autre. */
export function resetEnvForTests(): void {
  cached = undefined;
}

/** L'origine (https://hôte:port) de APP_URL, celle que doit porter l'en-tête Origin des requêtes qui modifient quelque chose. */
export function appOrigin(): string {
  return new URL(getEnv().APP_URL).origin;
}

export const isProduction = (): boolean => getEnv().NODE_ENV === "production";
