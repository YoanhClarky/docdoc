/**
 * Exécuté une fois au démarrage du serveur Next.js. On y valide la configuration : un serveur mal configuré
 * (AUTH_SECRET trop court, APP_URL en http en production, e-mails non configurés en production...) doit refuser
 * de démarrer avec un message clair, pas échouer à la première inscription d'un utilisateur.
 *
 * Seuls les NOMS des variables fautives sont écrits, jamais leurs valeurs.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getEnv } = await import("@/server/config/env");
  getEnv();
}
