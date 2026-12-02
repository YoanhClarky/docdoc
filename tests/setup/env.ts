import { testDatabaseUrl } from "./test-database";

/**
 * L'environnement des tests, fixé avant que le moindre module du serveur soit chargé. Les valeurs
 * sont fixes et fausses : aucun secret réel n'entre dans un test.
 */
// NODE_ENV est déclaré en lecture seule par Next.js : on l'écrit par Reflect.
Reflect.set(process.env, "NODE_ENV", "test");
process.env["DATABASE_URL"] = testDatabaseUrl();
process.env["AUTH_SECRET"] = "test-secret-test-secret-test-secret-test-secret-0123456789";
process.env["APP_URL"] = "http://localhost:3000";
process.env["CLIENT_IP_HEADER"] = "x-real-ip";
// Silencieux par défaut ; pour déboguer : LOG_LEVEL=error npm test
process.env["LOG_LEVEL"] ??= "silent";
for (const name of ["MAIL_HOST", "MAIL_PORT", "MAIL_SECURE", "MAIL_USER", "MAIL_PASSWORD", "MAIL_FROM"]) delete process.env[name];
// Le .env du développeur est lu pour retrouver l'adresse de la base : on retire de l'environnement des tests tout ce qui touche à
// AWS, pour qu'aucun test ne puisse jamais parler au vrai S3 avec de vrais identifiants. Les tests utilisent un faux stockage.
for (const name of ["AWS_REGION", "AWS_S3_BUCKET", "AWS_S3_ENDPOINT", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_PROFILE", "UPLOAD_URL_TTL_SECONDS", "DOWNLOAD_URL_TTL_SECONDS"]) delete process.env[name];
