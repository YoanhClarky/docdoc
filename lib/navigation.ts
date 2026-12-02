/**
 * La page où renvoyer après une connexion ou une inscription (`?next=/invitations/accept?token=...`). Seuls les chemins de CE site sont
 * acceptés : une adresse complète (`https://autre-site`), un chemin qui commence par `//` ou par une barre oblique inverse mènerait
 * l'utilisateur ailleurs, ce qui est la porte d'entrée classique de l'hameçonnage.
 */
export function safeNextPath(search: string): string | null {
  const next = new URLSearchParams(search).get("next");
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || /[\r\n]/.test(next)) return null;
  return next;
}
