"use client";

import { useState } from "react";

import type { PageMeta } from "@/lib/api";

import { ChevronLeftIcon, ChevronRightIcon, FirstPageIcon, LastPageIcon } from "./icons";

const PAGER_BUTTON = "grid size-10 place-items-center rounded-full text-ink-2 enabled:hover:bg-hover disabled:text-line";
export const PAGE_SIZES = [10, 25, 50, 100] as const;

/**
 * Le pied d'un tableau, comme celui de la maquette : « Accéder à la page », « Afficher les lignes », « 1 à 25 sur 134 » et les
 * quatre boutons première, précédente, suivante, dernière page. Les chiffres viennent du serveur (`meta`), jamais comptés ici.
 */
export function Pagination({ meta, onPage, onPageSize, idPrefix }: { meta: PageMeta; onPage: (page: number) => void; onPageSize: (size: number) => void; idPrefix: string }) {
  const { page, pageSize, total, totalPages } = meta;
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  // Le numéro tapé n'est appliqué qu'à la validation : on ne recharge pas la liste à chaque chiffre.
  const [typed, setTyped] = useState<{ forPage: number; value: string } | null>(null);
  const shown = typed && typed.forPage === page ? typed.value : String(page);

  function go(value: string) {
    const wanted = Math.min(totalPages, Math.max(1, Number.parseInt(value, 10) || page));
    setTyped(null);
    if (wanted !== page) onPage(wanted);
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-6 gap-y-2 border-t border-line px-4 py-2 text-sm text-ink">
      <div className="hidden items-center gap-2 md:flex">
        <label htmlFor={`${idPrefix}-go`}>Accéder à la page :</label>
        <input
          id={`${idPrefix}-go`}
          type="number"
          min={1}
          max={totalPages}
          value={shown}
          onChange={(event) => setTyped({ forPage: page, value: event.target.value })}
          onBlur={(event) => go(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") go(event.currentTarget.value);
          }}
          className="h-10 w-16 rounded border border-line px-2 text-center"
        />
        <span>sur {totalPages}</span>
      </div>
      <div className="hidden items-center gap-2 sm:flex">
        <label htmlFor={`${idPrefix}-size`}>Afficher les lignes :</label>
        <select id={`${idPrefix}-size`} value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))} className="h-10 rounded border border-line bg-white px-2">
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </div>
      <p aria-live="polite" data-testid={`${idPrefix}-range`}>
        {total === 0 ? "0 sur 0" : `${first} à ${last} sur ${total}`}
      </p>
      <div className="flex items-center">
        <button type="button" disabled={page <= 1} onClick={() => onPage(1)} aria-label="Première page" className={PAGER_BUTTON}>
          <FirstPageIcon />
        </button>
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Page précédente" className={PAGER_BUTTON}>
          <ChevronLeftIcon />
        </button>
        <button type="button" disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Page suivante" className={PAGER_BUTTON}>
          <ChevronRightIcon />
        </button>
        <button type="button" disabled={page >= totalPages} onClick={() => onPage(totalPages)} aria-label="Dernière page" className={PAGER_BUTTON}>
          <LastPageIcon />
        </button>
      </div>
    </div>
  );
}
