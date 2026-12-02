/**
 * La base des tests : celle de DATABASE_URL (lue dans .env), avec « _test » ajouté au nom. Les tests
 * ne touchent donc jamais à la base de développement, et refusent de tourner sur une base dont le nom
 * ne finit pas par _test.
 */
export function testDatabaseUrl(): string {
  try {
    process.loadEnvFile(".env");
  } catch {
    // pas de .env (intégration continue) : DATABASE_URL vient de l'environnement
  }
  const base = process.env["TEST_DATABASE_URL"] ?? process.env["DATABASE_URL"];
  if (!base) throw new Error("DATABASE_URL (ou TEST_DATABASE_URL) n'est pas défini : impossible de préparer la base de test.");

  const url = new URL(base);
  const name = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!name.endsWith("_test")) url.pathname = `/${name}_test`;
  return url.toString();
}
