/**
 * Un nom de fichier sur une seule ligne : s'il est trop long, le début est coupé avec « … » et l'extension reste toujours visible
 * (« rapport-trimestriel-d…-2026.pdf » se lit mieux que « rapport-trimestriel-d… »). Le nom complet est dans l'info-bulle, et reste
 * dans la page pour les lecteurs d'écran. À placer dans un parent qui peut rétrécir (`min-w-0`, ou une cellule `max-w-0`).
 */
export function FileName({ name, className = "" }: { name: string; className?: string }) {
  const dot = name.lastIndexOf(".");
  // Une « extension » = un point suivi de 1 à 8 caractères, qui n'est ni le premier ni le dernier : « .gitignore » ou « fin. » n'en ont pas.
  const hasExtension = dot > 0 && dot < name.length - 1 && name.length - dot <= 9;
  const base = hasExtension ? name.slice(0, dot) : name;
  const extension = hasExtension ? name.slice(dot) : "";
  // Les deux morceaux visibles sont cachés des lecteurs d'écran, qui lisent le nom complet d'une seule pièce (sinon « notes » puis « .txt »).
  return (
    <span className={`relative flex min-w-0 max-w-full ${className}`} title={name}>
      <span className="sr-only">{name}</span>
      <span aria-hidden="true" className="min-w-0 truncate">
        {base}
      </span>
      {extension ? (
        <span aria-hidden="true" className="shrink-0 whitespace-pre">
          {extension}
        </span>
      ) : null}
    </span>
  );
}
