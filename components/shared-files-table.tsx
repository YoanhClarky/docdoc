"use client";

import { useState } from "react";

import { ArrowUpwardIcon, ChevronLeftIcon, ChevronRightIcon, DownloadIcon, FilterIcon, FirstPageIcon, LastPageIcon, SearchIcon } from "./icons";
import { LINK, TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Card } from "./ui";
import type { Access, FileKind, SharedFile } from "@/lib/data";

const ACCESS_TONE = { "Lecture seule": "neutral", "Peut commenter": "info", "Peut modifier": "ok" } as const satisfies Record<Access, "neutral" | "info" | "ok">;

const matches = (file: SharedFile, query: string) => {
  const needle = query.trim().toLowerCase();
  return needle === "" || [file.name, file.sharedBy.name, file.sharedBy.email].some((text) => text.toLowerCase().includes(needle));
};

const PAGER_BUTTON = "grid size-10 place-items-center rounded-full text-ink-2 enabled:hover:bg-hover disabled:text-line";

/**
 * La liste des fichiers partagés avec l'utilisateur, construite comme le tableau de la maquette :
 * recherche, filtres, tableau, pagination. La recherche, les filtres et le tri de la date marchent
 * sur les données de test ; la pagination est en place mais il n'y a qu'une page.
 */
export function SharedFilesTable({ files }: { files: SharedFile[] }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<FileKind | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [newestFirst, setNewestFirst] = useState(true);

  // Les types proposés sont ceux qui existent dans la liste.
  const kinds = [...new Set(files.map((file) => file.kind))];
  const filtered = files.filter((file) => (kind === null || file.kind === kind) && matches(file, query));
  const rows = newestFirst ? [...filtered].reverse() : filtered; // la liste d'origine est du plus ancien au plus récent

  return (
    <Card>
      <div className="flex h-14 items-center gap-3 border-b border-line px-4">
        <SearchIcon className="shrink-0 text-ink-2" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Rechercher"
          aria-label="Rechercher un fichier ou une personne"
          className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-2 focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={() => setFiltersOpen((open) => !open)}
          aria-label="Afficher ou masquer les filtres"
          aria-expanded={filtersOpen}
          className="grid size-10 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-hover"
        >
          <FilterIcon />
        </button>
      </div>

      {filtersOpen ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <span className="mr-1 text-sm text-ink-2" id="filters-label">
            Filtres :
          </span>
          <div role="group" aria-labelledby="filters-label" className="flex flex-wrap gap-2">
            {kinds.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={kind === item}
                onClick={() => setKind(kind === item ? null : item)}
                className="h-8 rounded-lg border border-line px-3.5 text-sm font-medium text-ink hover:bg-hover aria-pressed:border-brand-soft aria-pressed:bg-brand-soft aria-pressed:text-brand-ink"
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <table className={TABLE}>
          <caption className="sr-only">Fichiers partagés avec moi</caption>
          <thead>
            <tr>
              <th scope="col" className={`${TH} w-full`}>
                Nom du fichier
              </th>
              <th scope="col" className={`${TH} hidden sm:table-cell`}>
                Partagé par
              </th>
              <th scope="col" className={`${TH} hidden md:table-cell`}>
                Accès
              </th>
              <th scope="col" className={`${TH} hidden lg:table-cell`}>
                Taille
              </th>
              <th scope="col" aria-sort={newestFirst ? "descending" : "ascending"} className={`${TH} hidden md:table-cell`}>
                <button type="button" onClick={() => setNewestFirst((value) => !value)} className="inline-flex items-center gap-1 rounded font-medium hover:text-brand">
                  Partagé le
                  <ArrowUpwardIcon width={18} height={18} className={`text-ink-2 transition-transform ${newestFirst ? "rotate-180" : ""}`} />
                  <span className="sr-only">{newestFirst ? ", du plus récent au plus ancien" : ", du plus ancien au plus récent"}</span>
                </button>
              </th>
              <th scope="col" className="w-16 px-4 py-3.5">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((file) => (
              <tr key={file.id} className={TR}>
                <td className={`${TD} max-w-0`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <a href="#" onClick={(event) => event.preventDefault()} className={`${LINK} inline-block py-1.5 break-all`}>
                      {file.name}
                    </a>
                    {file.isNew ? <Badge tone="info">Nouveau</Badge> : null}
                  </div>
                  <p className="mt-0.5 text-xs text-ink-2 sm:hidden">
                    {file.sharedBy.name} · {file.size}
                  </p>
                </td>
                <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                  <p>{file.sharedBy.name}</p>
                  <p className="text-xs text-ink-2">{file.sharedBy.email}</p>
                </td>
                <td className={`${TD} hidden md:table-cell`}>
                  <Badge tone={ACCESS_TONE[file.access]}>{file.access}</Badge>
                </td>
                <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{file.size}</td>
                <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>
                  <p>{file.sharedOn.date}</p>
                  <p className="text-xs text-ink-2">{file.sharedOn.time} | CET</p>
                </td>
                <td className={`${TD} text-right`}>
                  <button type="button" aria-label={`Télécharger ${file.name}`} className="grid size-10 place-items-center rounded-full text-ink-2 hover:bg-hover">
                    <DownloadIcon />
                  </button>
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr className={TR}>
                <td colSpan={6} className="px-4 py-10 text-center text-ink-2">
                  Aucun fichier ne correspond à votre recherche.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-x-6 gap-y-2 border-t border-line px-4 py-2 text-sm text-ink">
        <div className="hidden items-center gap-2 md:flex">
          <label htmlFor="go-to-page">Accéder à la page :</label>
          <input id="go-to-page" type="number" min={1} max={1} className="h-10 w-14 rounded border border-line px-2 text-center" />
          <span>sur 1</span>
        </div>
        <div className="hidden items-center gap-2 sm:flex">
          <label htmlFor="rows-per-page">Afficher les lignes :</label>
          <select id="rows-per-page" defaultValue="50" className="h-10 rounded border border-line bg-white px-2">
            <option value="10">10</option>
            <option value="25">25</option>
            <option value="50">50</option>
          </select>
        </div>
        <p aria-live="polite">{rows.length === 0 ? "0 sur 0" : `1 à ${rows.length} sur ${rows.length}`}</p>
        <div className="flex items-center">
          <button type="button" disabled aria-label="Première page" className={PAGER_BUTTON}>
            <FirstPageIcon />
          </button>
          <button type="button" disabled aria-label="Page précédente" className={PAGER_BUTTON}>
            <ChevronLeftIcon />
          </button>
          <button type="button" disabled aria-label="Page suivante" className={PAGER_BUTTON}>
            <ChevronRightIcon />
          </button>
          <button type="button" disabled aria-label="Dernière page" className={PAGER_BUTTON}>
            <LastPageIcon />
          </button>
        </div>
      </div>
    </Card>
  );
}
