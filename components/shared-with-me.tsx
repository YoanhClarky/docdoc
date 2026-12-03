"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { ApiError, KIND_LABELS, api, formatBytes, formatDate, formatDay, kindOf, pageMeta, type ExternalShareItem, type PageMeta, type SharedFolderItem, type SharedItem } from "@/lib/api";

import { FileName } from "./file-name";
import { ArrowUpwardIcon, DescriptionIcon, FolderIcon, SearchIcon } from "./icons";
import { Pagination } from "./pagination";
import { useSession } from "./session-provider";
import { LINK, TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Button, ButtonLink, Card } from "./ui";

type Sort = "date" | "name" | "size";
const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";

/**
 * « Partagés avec moi » : les documents que d'autres membres de l'organisation ont partagés avec l'utilisateur. On peut les chercher,
 * les trier (nom, taille, date), les télécharger, et se retirer d'un partage (le document de l'autre n'est pas touché).
 */
export function SharedWithMe() {
  const { session } = useSession();
  if (session.status === "loading") return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Chargement…</div>;
  if (session.status === "error") return <div className="px-4 py-6 sm:px-6 lg:px-12">{session.message}</div>;
  if (!session.organization) return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Vous n&apos;avez pas encore d&apos;organisation.</div>;
  return (
    <>
      <ExternalReceived organizationId={session.organization.id} />
      <SharedFolders organizationId={session.organization.id} />
      <SharedTable organizationId={session.organization.id} />
    </>
  );
}

/**
 * Ce que d'AUTRES organisations partagent avec la nôtre, une fois accepté (et encore valable). Les membres n'y voient que ce que les administrateurs
 * ont ouvert à tous ; les administrateurs voient tout ce qui est accepté, et gèrent les demandes dans « Partages externes ». Rien n'est affiché s'il n'y en a pas.
 */
function ExternalReceived({ organizationId }: Readonly<{ organizationId: string }>) {
  const [shares, setShares] = useState<ExternalShareItem[]>([]);

  useEffect(() => {
    let alive = true;
    api<{ shares: ExternalShareItem[] }>(`/organizations/${organizationId}/external-shares?direction=received`)
      .then(({ data }) => alive && setShares(data.shares.filter((share) => share.status === "ACCEPTED")))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [organizationId]);

  if (shares.length === 0) return null;
  return (
    <div className="px-4 pt-6 sm:px-6 lg:px-12 lg:pt-8">
      <Card aria-labelledby="external-received-title">
        <h2 id="external-received-title" className="px-4 py-3 text-base font-medium text-ink">
          Partagés par d&apos;autres organisations
        </h2>
        <ul className="divide-y divide-line border-t border-line">
          {shares.map((share) => (
            <li key={share.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              {share.resource.type === "folder" ? <FolderIcon className="shrink-0 text-ink-2" /> : <DescriptionIcon className="shrink-0 text-ink-2" />}
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-ink" title={share.resource.name}>
                  {share.resource.name}
                </p>
                <p className="text-xs text-ink-2">
                  De {share.counterpart.name ?? "—"} · lecture seule · jusqu&apos;au {formatDay(share.expiresAt)}
                </p>
                {share.message ? (
                  <p className="mt-0.5 line-clamp-2 text-sm break-words text-ink-2 italic" title={share.message}>
                    « {share.message} »
                  </p>
                ) : null}
              </div>
              <ButtonLink href={`/external/view?share=${share.id}`} variant="secondary" aria-label={`Ouvrir ${share.resource.name}`}>
                Ouvrir
              </ButtonLink>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

/** Les dossiers que d'autres ont partagés avec la personne : on les ouvre dans le tableau de bord, et on peut s'en retirer. Rien n'est affiché s'il n'y en a pas. */
function SharedFolders({ organizationId }: Readonly<{ organizationId: string }>) {
  const base = `/organizations/${organizationId}`;
  const [folders, setFolders] = useState<SharedFolderItem[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api<{ folders: SharedFolderItem[] }>(`${base}/shared-folders-with-me`)
      .then(({ data }) => alive && setFolders(data.folders))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [base, reloadKey]);

  if (folders.length === 0 && !error) return null;
  return (
    <div className="px-4 pt-6 sm:px-6 lg:px-12 lg:pt-8">
      <Card aria-labelledby="shared-folders-title">
        <h2 id="shared-folders-title" className="px-4 py-3 text-base font-medium text-ink">
          Dossiers partagés avec moi
        </h2>
        {error ? (
          <p role="alert" className={`${ALERT} mx-4 mb-3`}>
            {error}
          </p>
        ) : null}
        <ul className="divide-y divide-line border-t border-line">
          {folders.map(({ share, folder }) => (
            <li key={share.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <FolderIcon className="shrink-0 text-ink-2" />
              <div className="min-w-0 flex-1">
                <Link href={`/dashboard?folder=${folder.id}`} className="block max-w-full truncate font-medium text-brand underline underline-offset-2 hover:text-brand-hover" title={`Ouvrir le dossier ${folder.name}`}>
                  {folder.name}
                </Link>
                <p className="text-xs text-ink-2">
                  Partagé par {share.sharedBy?.name ?? "—"} · {formatDate(share.sharedAt)}
                </p>
                {share.message ? (
                  <p className="mt-0.5 line-clamp-2 text-sm break-words text-ink-2 italic" title={share.message}>
                    « {share.message} »
                  </p>
                ) : null}
              </div>
              <Button
                variant="text"
                aria-label={`Retirer le dossier ${folder.name} de ma liste`}
                onClick={() => {
                  setError(null);
                  api(`${base}/folders/${folder.id}/shares/${share.id}`, { method: "DELETE" })
                    .then(() => setReloadKey((key) => key + 1))
                    .catch((caught: unknown) => setError(caught instanceof ApiError ? caught.message : "Impossible de retirer ce dossier."));
                }}
              >
                Retirer
              </Button>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function SharedTable({ organizationId }: { organizationId: string }) {
  const base = `/organizations/${organizationId}`;
  const [items, setItems] = useState<SharedItem[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [params, setParams] = useState<{ q: string; sort: Sort; order: "asc" | "desc"; page: number; pageSize: number }>({ q: "", sort: "date", order: "desc", page: 1, pageSize: 25 });
  const [reloadKey, setReloadKey] = useState(0);
  const [busyId, setBusyId] = useState<string | null>(null);

  const update = useCallback((patch: Partial<typeof params>) => setParams((current) => ({ ...current, ...patch, page: patch.page ?? 1 })), []);

  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize), sort: params.sort, order: params.order });
    if (params.q) qs.set("q", params.q);
    api<{ items: SharedItem[] }>(`${base}/shared-with-me?${qs}`)
      .then(({ data, meta: raw }) => {
        if (!alive) return;
        const next = pageMeta(raw);
        if (data.items.length === 0 && params.page > next.totalPages) {
          setParams((current) => ({ ...current, page: next.totalPages })); // la page n'existe plus (retrait d'un partage) : on revient à la dernière
          return;
        }
        setItems(data.items);
        setMeta(next);
        setError(null);
        setStatus("ready");
      })
      .catch((caught: unknown) => {
        if (!alive) return;
        setError(caught instanceof ApiError ? caught.message : "Impossible de charger les fichiers partagés.");
        setStatus("error");
      });
    return () => {
      alive = false;
    };
  }, [base, params, reloadKey]);

  useEffect(() => {
    const timer = setTimeout(() => update({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
  }, [search, update]);

  async function download(item: SharedItem) {
    setBusyId(item.share.id);
    setActionError(null);
    try {
      const { data } = await api<{ download: { url: string; filename: string } }>(`${base}/documents/${item.document.id}/download`);
      const link = document.createElement("a");
      link.href = data.download.url;
      link.download = data.download.filename;
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "Téléchargement impossible.");
    } finally {
      setBusyId(null);
    }
  }

  async function leave(item: SharedItem) {
    setActionError(null);
    try {
      await api(`${base}/documents/${item.document.id}/shares/${item.share.id}`, { method: "DELETE" });
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "Impossible de retirer ce partage.");
    }
  }

  const sortHeader = (sort: Sort, label: string, defaultOrder: "asc" | "desc", className = "") => {
    const active = params.sort === sort;
    return (
      <th scope="col" aria-sort={active ? (params.order === "asc" ? "ascending" : "descending") : "none"} className={`${TH} ${className}`}>
        <button type="button" onClick={() => update({ sort, order: active ? (params.order === "asc" ? "desc" : "asc") : defaultOrder })} className="inline-flex items-center gap-1 rounded font-medium hover:text-brand">
          {label}
          <ArrowUpwardIcon width={18} height={18} className={`transition-transform ${active ? "text-brand" : "text-line"} ${active && params.order === "desc" ? "rotate-180" : ""}`} />
        </button>
      </th>
    );
  };

  return (
    <div className="space-y-4 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Partagés avec moi</h2>
        <p className="mt-1 text-ink-2">Les fichiers que d&apos;autres membres de votre organisation ont partagés avec vous.</p>
      </div>

      {actionError ? (
        <p role="alert" className={ALERT}>
          {actionError}
        </p>
      ) : null}

      <Card>
        <div className="flex h-14 items-center gap-3 border-b border-line px-4">
          <SearchIcon className="shrink-0 text-ink-2" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Rechercher un fichier"
            aria-label="Rechercher un fichier partagé"
            maxLength={100}
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-2 focus-visible:outline-none"
          />
        </div>

        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Fichiers partagés avec moi</caption>
            <thead>
              <tr>
                {sortHeader("name", "Nom du fichier", "asc", "w-full")}
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  Partagé par
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Type
                </th>
                {sortHeader("size", "Taille", "desc", "hidden lg:table-cell")}
                {sortHeader("date", "Partagé le", "desc", "hidden md:table-cell")}
                <th scope="col" className="w-px px-4 py-3.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {status === "loading" ? (
                <tr className={TR}>
                  <td colSpan={6} className={`${TD} text-ink-2`}>
                    Chargement…
                  </td>
                </tr>
              ) : null}
              {status === "error" ? (
                <tr className={TR}>
                  <td colSpan={6} className={TD}>
                    <p role="alert" className="text-bad">
                      {error}
                    </p>
                    <Button
                      variant="secondary"
                      className="mt-3"
                      onClick={() => {
                        setStatus("loading");
                        setReloadKey((key) => key + 1);
                      }}
                    >
                      Réessayer
                    </Button>
                  </td>
                </tr>
              ) : null}
              {status === "ready" && items.length === 0 ? (
                <tr className={TR}>
                  <td colSpan={6} className="px-4 py-10 text-center text-ink-2">
                    {params.q ? `Aucun fichier partagé ne correspond à « ${params.q} ».` : "Personne n’a encore partagé de fichier avec vous."}
                  </td>
                </tr>
              ) : null}
              {status === "ready"
                ? items.map((item) => (
                    <tr key={item.share.id} className={TR}>
                      <td className={`${TD} max-w-0`}>
                        <button type="button" onClick={() => void download(item)} disabled={busyId === item.share.id} className={`${LINK} block max-w-full py-1.5 text-left disabled:opacity-50`} title={`${item.document.name} : cliquer pour télécharger`}>
                          <FileName name={item.document.name} />
                        </button>
                        {item.share.message ? <p className="mt-0.5 line-clamp-2 text-sm break-words text-ink-2 italic" title={item.share.message}>« {item.share.message} »</p> : null}
                        <p className="mt-0.5 text-xs text-ink-2 sm:hidden">
                          {item.share.sharedBy?.name ?? "—"} · {formatBytes(item.document.sizeBytes)}
                        </p>
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{item.share.sharedBy?.name ?? "—"}</td>
                      <td className={`${TD} hidden md:table-cell`}>
                        <Badge>{KIND_LABELS[kindOf(item.document.contentType, item.document.name)]}</Badge>
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{formatBytes(item.document.sizeBytes)}</td>
                      <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>{formatDate(item.share.sharedAt)}</td>
                      <td className={`${TD} whitespace-nowrap`}>
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="text" onClick={() => void download(item)} disabled={busyId === item.share.id} aria-label={`Télécharger ${item.document.name}`}>
                            Télécharger
                          </Button>
                          <Button variant="text" onClick={() => void leave(item)} aria-label={`Retirer ${item.document.name} de ma liste`}>
                            Retirer
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                : null}
            </tbody>
          </table>
        </div>

        <Pagination meta={meta} idPrefix="shared" onPage={(page) => update({ page })} onPageSize={(pageSize) => update({ pageSize })} />
      </Card>
    </div>
  );
}
