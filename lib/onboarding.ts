/**
 * Le souvenir « cette personne a vu la visite de bienvenue », gardé dans le navigateur (une clé par compte : deux personnes qui se
 * partagent un ordinateur voient chacune la visite). Ce n'est qu'un confort : si le navigateur refuse de stocker (navigation privée,
 * stockage bloqué), on ne montre PAS la visite d'office, pour ne pas la répéter à chaque page. Elle reste ouvrable par le bouton d'aide.
 */
const key = (userId: string) => `docdoc:onboarding:v1:${userId}`;

/** Vrai si la visite a déjà été vue, ou si on ne peut pas le savoir (on ne force alors rien). */
export function hasSeenOnboarding(userId: string): boolean {
  try {
    return window.localStorage.getItem(key(userId)) !== null;
  } catch {
    return true;
  }
}

export function markOnboardingSeen(userId: string): void {
  try {
    window.localStorage.setItem(key(userId), new Date().toISOString());
  } catch {
    // stockage indisponible : tant pis, la visite se rouvrira par le bouton d'aide
  }
}
