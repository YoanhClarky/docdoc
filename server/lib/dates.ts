/**
 * Ajoute des mois civils à une date (en UTC), sans déborder sur le mois suivant : le 31 janvier plus un mois donne le dernier jour de
 * février (28 ou 29), pas le 3 mars comme le ferait `setMonth` tout seul. L'heure est conservée.
 */
export function addMonths(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1); // évite le débordement pendant le changement de mois
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDayOfMonth = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDayOfMonth));
  return result;
}
