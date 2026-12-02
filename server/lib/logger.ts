import pino from "pino";

/**
 * Journal structuré (une ligne JSON par événement). On y met des identifiants et des faits : jamais
 * de mot de passe, de code, de jeton, de cookie ni de clé AWS. Le masquage ci-dessous est un filet de
 * sécurité si une telle valeur s'y glisse malgré tout, pas une permission d'en mettre.
 */
export const REDACTED_PATHS = [
  "password",
  "newPassword",
  "currentPassword",
  "token",
  "code",
  "secret",
  "passwordHash",
  "authorization",
  "cookie",
  "*.password",
  "*.newPassword",
  "*.currentPassword",
  "*.token",
  "*.code",
  "*.secret",
  "*.passwordHash",
  "*.authorization",
  "*.cookie",
  "headers.authorization",
  "headers.cookie",
  "req.headers.authorization",
  "req.headers.cookie",
];

export const logger = pino({
  level: process.env["LOG_LEVEL"] || (process.env["NODE_ENV"] === "test" ? "silent" : "info"),
  base: { service: "docdoc" },
  redact: { paths: REDACTED_PATHS, censor: "[masqué]" },
  timestamp: pino.stdTimeFunctions.isoTime,
});

export type Logger = typeof logger;
