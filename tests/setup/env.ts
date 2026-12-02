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
