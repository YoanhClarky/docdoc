/** La marque de DocDoc : une feuille bleue au coin plié, avec deux lignes de texte. */
export function LogoMark({ className = "size-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <path d="M8 3h11l7 7v17a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" fill="#1a73e8" />
      <path d="M19 3l7 7h-5a2 2 0 0 1-2-2V3z" fill="#8ab4f8" />
      <rect x="10" y="16" width="12" height="2" rx="1" fill="#fff" />
      <rect x="10" y="21" width="8" height="2" rx="1" fill="#fff" />
    </svg>
  );
}

/** La marque suivie du nom, en gris comme « Google AdSense » dans la maquette. */
export function Logo({ showName = true }: { showName?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark />
      {showName ? <span className="text-[22px] leading-none font-medium tracking-tight text-ink-2">DocDoc</span> : <span className="sr-only">DocDoc</span>}
    </span>
  );
}
