"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { ApiError, KIND_LABELS, api, formatBytes, formatDate, kindOf, pageMeta, type DocumentItem, type PageMeta } from "@/lib/api";

import { FileName } from "./file-name";
import { DeleteSelectionDialog } from "./folder-dialogs";
import { ArrowUpwardIcon, DeleteIcon, DownloadIcon, SearchIcon, UnarchiveIcon } from "./icons";
import { Pagination } from "./pagination";
import { useSession } from "./session-provider";
import { LINK, TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Button, Card } from "./ui";

type Sort = "date" | "name" | "size";
const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const CHECKBOX = "size-[18px] cursor-pointer accent-brand";
const EMPTY: ReadonlySet<string> = new Set();
const SECTION = "px-4 py-6 sm:px-6 lg:px-12 lg:py-8";

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/**
 * « Archives » : les fichiers que le propriétaire et les administrateurs ont mis dans l'archive. L'archive est un espace SÉPARÉ du stockage de l'offre : un
 * fichier archivé quitte l'offre (qui retrouve sa place) et occupe l'espace d'archive, acheté à part. Il reste téléchargeable et supprimable ; pour le renommer ou
 * le déplacer, on le restaure d'abord (si l'offre a la place). Archiver et restaurer sont réservés à ceux qui ont `documents.archive` ; les membres voient et
 * téléchargent leurs propres fichiers archivés. Le serveur contrôle tout : l'écran ne propose que ce qui sera accepté.
 */
export function Archive() {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={SECTION}>{session.message}</div>;
  if (!session.organization) return <div className={`${SECTION} text-ink-2`}>Vous n&apos;avez pas encore d&apos;organisation : créez-la depuis le tableau de bord.</div>;
  return <ArchiveScreen organizationId={session.organization.id} role={session.organization.role} userId={session.user.id} />;
}

function ArchiveScreen({ organizationId, role, userId }: Readonly<{ organizationId: string; role: string; userId: string }>) {
  const { session, refreshUsage } = useSession();
  const base = `/organizations/${organizationId}`;
  const manager = role === "OWNER" || role === "ADMIN"; // documents.archive : archiver et restaurer
  const archive = session.status === "ready" ? (session.usage?.archive ?? null) : null;
  const canModify = (item: DocumentItem) => manager || item.createdBy?.id === userId;

  const [items, setItems] = useState<DocumentItem[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [params, setParams] = useState<{ q: string; sort: Sort; order: "asc" | "desc"; page: number; pageSize: number }>({ q: "", sort: "date", order: "desc", page: 1, pageSize: 25 });
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<DocumentItem[] | null>(null);

  /** La sélection n'appartient qu'à la vue où elle a été faite : changer de page, de recherche tri ou recharger la remet à zéro. */
  const scopeKey = `${params.q}|${params.sort}|${params.order}|${params.page}|${params.pageSize}|${reloadKey}`;
  const [selection, setSelection] = useState<{ scope: string; ids: ReadonlySet<string> }>({ scope: "", ids: EMPTY });
  const selected = selection.scope === scopeKey ? selection.ids : EMPTY;
  const setSelected = (ids: ReadonlySet<string>) => setSelection({ scope: scopeKey, ids });
  const chosen = items.filter((item) => selected.has(item.id));
  const allSelected = items.length > 0 && chosen.length === items.length;

  const update = useCallback((patch: Partial<typeof params>) => setParams((current) => ({ ...current, ...patch, page: patch.page ?? 1 })), []);

  useEffect(() => {
    let alive = true;
    const qs = new URLSearchParams({ archived: "true", page: String(params.page), pageSize: String(params.pageSize), sort: params.sort, order: params.order });
    if (params.q) qs.set("q", params.q);
    api<{ documents: DocumentItem[] }>(`${base}/documents?${qs}`)
      .then(({ data, meta: raw }) => {
        if (!alive) return;
        const next = pageMeta(raw);
        if (data.documents.length === 0 && params.page > next.totalPages) {
          setParams((current) => ({ ...current, page: next.totalPages })); // la page n'existe plus (fichiers restaurés) : on revient à la dernière
          return;
        }
        setItems(data.documents);
        setMeta(next);
        setError(null);
        setStatus("ready");
      })
      .catch((caught: unknown) => {
        if (!alive) return;
        setError(caught instanceof ApiError ? caught.message : "Impossible de charger les archives.");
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

  const reload = () => setReloadKey((key) => key + 1);

  async function download(item: DocumentItem) {
    setActionError(null);
    try {
      const { data } = await api<{ download: { url: string; filename: string } }>(`${base}/documents/${item.id}/download`);
      const link = document.createElement("a");
      link.href = data.download.url;
      link.download = data.download.filename;
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "Téléchargement impossible.");
    }
  }

  /** Remet ces fichiers dans le stockage de l'offre. Tout ou rien : s'il manque de la place pour l'ensemble, rien ne bouge et le serveur dit pourquoi. */
  async function restore(files: DocumentItem[]) {
    if (busy || files.length === 0) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const { data } = await api<{ restored: { documents: number; bytes: number } }>(`${base}/items/restore`, { method: "POST", body: { documentIds: files.map((item) => item.id) } });
      setNotice(`Restauré : ${plural(data.restored.documents, "fichier", "fichiers")} (${formatBytes(data.restored.bytes)}), de nouveau dans le stockage de l'offre.`);
      setSelected(EMPTY);
      reload();
      void refreshUsage();
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "La restauration a échoué.");
    } finally {
      setBusy(false);
    }
  }

  async function runDelete(files: DocumentItem[]) {
    await api(`${base}/items/delete`, { method: "POST", body: { documentIds: files.map((item) => item.id) } });
    setNotice(`Supprimé : ${plural(files.length, "fichier", "fichiers")}. La place de l'archive est rendue.`);
    setDeleting(null);
    setSelected(EMPTY);
    reload();
    void refreshUsage();
  }

  const percent = archive && archive.limitBytes > 0 ? Math.min(100, Math.round((archive.usedBytes / archive.limitBytes) * 100)) : 0;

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
    <div className={`${SECTION} space-y-4`}>
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Archives</h2>
        <p className="mt-1 max-w-3xl text-ink-2">
          L&apos;archive est un espace séparé de votre stockage : un fichier archivé libère de la place dans votre offre. Il reste téléchargeable ; pour le renommer ou le déplacer, restaurez-le d&apos;abord.
        </p>
      </div>

      {manager ? (
        <Card aria-labelledby="archive-space-title" className="p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h3 id="archive-space-title" className="text-base font-medium text-ink">
              Espace d&apos;archive
            </h3>
            {archive ? <Badge tone={archive.status === "ACTIVE" ? "ok" : "warn"}>{archive.status === "ACTIVE" ? "Actif" : archive.status === "EXPIRED" ? "Expiré" : archive.status === "SUSPENDED" ? "Suspendu" : "Annulé"}</Badge> : <Badge>Aucun abonnement</Badge>}
          </div>
          {archive ? (
            <>
              <p className="mt-3 text-ink">
                <span className="text-[28px] leading-9">{formatBytes(archive.usedBytes)}</span> <span className="text-ink-2">utilisés sur {formatBytes(archive.limitBytes)}</span>
              </p>
              <div role="progressbar" aria-label="Espace d'archive utilisé" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-3 h-2 overflow-hidden rounded-full bg-hover">
                <div className={`h-full rounded-full ${percent >= 90 ? "bg-bad" : "bg-brand"}`} style={{ width: `${percent}%` }} />
              </div>
              <p className="mt-3 text-sm text-ink-2">
                {formatBytes(archive.availableBytes)} disponibles.{" "}
                {archive.status === "ACTIVE" ? "Pour archiver, cochez des fichiers sur le tableau de bord puis « Archiver »." : "Tant que l'abonnement d'archive n'est pas actif, on ne peut pas archiver de nouveaux fichiers ; les fichiers déjà archivés restent téléchargeables."}
              </p>
            </>
          ) : (
            <p className="mt-3 text-ink-2">
              Votre organisation n&apos;a pas d&apos;abonnement d&apos;archive actif : on ne peut pas encore archiver de fichiers. L&apos;abonnement d&apos;archive est attribué par la plateforme.
            </p>
          )}
        </Card>
      ) : null}

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {actionError ? (
          <p role="alert" className={ALERT}>
            {actionError}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className={NOTICE}>
            {notice}
          </p>
        ) : null}
      </div>

      <Card>
        {chosen.length > 0 ? (
          <div role="toolbar" aria-label="Actions sur la sélection" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-brand-soft px-4 py-2">
            <span className="mr-2 font-medium text-brand-ink" data-testid="selection-count">
              {chosen.length} {chosen.length > 1 ? "sélectionnés" : "sélectionné"}
            </span>
            {manager ? (
              <Button variant="text" icon={<UnarchiveIcon width={18} height={18} />} disabled={busy} onClick={() => void restore(chosen)}>
                {busy ? "Restauration…" : "Restaurer"}
              </Button>
            ) : null}
            <Button
              variant="text"
              icon={<DeleteIcon width={18} height={18} />}
              disabled={!chosen.every(canModify)}
              title={chosen.every(canModify) ? undefined : "Vous ne pouvez supprimer que vos propres fichiers"}
              onClick={() => setDeleting(chosen)}
            >
              Supprimer
            </Button>
            <Button variant="text" className="ml-auto" onClick={() => setSelected(EMPTY)}>
              Tout désélectionner
            </Button>
          </div>
        ) : null}
        <div className="flex h-14 items-center gap-3 border-b border-line px-4">
          <SearchIcon className="shrink-0 text-ink-2" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Rechercher un fichier archivé"
            aria-label="Rechercher un fichier archivé"
            maxLength={100}
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-2 focus-visible:outline-none"
          />
        </div>

        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Fichiers archivés</caption>
            <thead>
              <tr>
                <th scope="col" className="w-10 px-4 py-3.5">
                  <input
                    type="checkbox"
                    aria-label="Tout sélectionner"
                    checked={allSelected}
                    ref={(element) => {
                      if (element) element.indeterminate = chosen.length > 0 && !allSelected;
                    }}
                    onChange={() => setSelected(allSelected ? EMPTY : new Set(items.map((item) => item.id)))}
                    className={CHECKBOX}
                  />
                </th>
                {sortHeader("name", "Nom du fichier", "asc", "w-full")}
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Type
                </th>
                {sortHeader("size", "Taille", "desc", "hidden sm:table-cell")}
                {sortHeader("date", "Envoyé le", "desc", "hidden lg:table-cell")}
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Archivé le
                </th>
                <th scope="col" className="w-px px-4 py-3.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {status === "loading" ? (
                <tr className={TR}>
                  <td colSpan={7} className={`${TD} text-ink-2`}>
                    Chargement…
                  </td>
                </tr>
              ) : null}
              {status === "error" ? (
                <tr className={TR}>
                  <td colSpan={7} className={TD}>
                    <p role="alert" className="text-bad">
                      {error}
                    </p>
                    <Button
                      variant="secondary"
                      className="mt-3"
                      onClick={() => {
                        setStatus("loading");
                        reload();
                      }}
                    >
                      Réessayer
                    </Button>
                  </td>
                </tr>
              ) : null}
              {status === "ready" && items.length === 0 ? (
                <tr className={TR}>
                  <td colSpan={7} className="px-4 py-10 text-center text-ink-2">
                    {params.q ? (
                      `Aucun fichier archivé ne correspond à « ${params.q} ».`
                    ) : (
                      <>
                        Aucun fichier archivé pour l&apos;instant.{" "}
                        {manager ? (
                          <>
                            Pour en archiver, cochez des fichiers sur le{" "}
                            <Link href="/dashboard" className="text-brand underline underline-offset-2">
                              tableau de bord
                            </Link>{" "}
                            puis choisissez « Archiver ».
                          </>
                        ) : (
                          "Le propriétaire et les administrateurs peuvent archiver des fichiers."
                        )}
                      </>
                    )}
                  </td>
                </tr>
              ) : null}
              {status === "ready"
                ? items.map((item) => (
                    <tr key={item.id} className={`${TR} ${selected.has(item.id) ? "bg-brand-soft/50" : ""}`}>
                      <td className={`${TD} w-10 pr-0`}>
                        <input
                          type="checkbox"
                          aria-label={`Sélectionner ${item.name}`}
                          checked={selected.has(item.id)}
                          onChange={() => {
                            const next = new Set(selected);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            setSelected(next);
                          }}
                          className={CHECKBOX}
                        />
                      </td>
                      <td className={`${TD} max-w-0`}>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => void download(item)} className={`${LINK} min-w-0 py-1.5 text-left`} title={`${item.name} : cliquer pour télécharger`}>
                            <FileName name={item.name} />
                          </button>
                          <span className="shrink-0">
                            <Badge tone="info">Archivé</Badge>
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-ink-2 sm:hidden">
                          {formatBytes(item.sizeBytes)}
                          {item.archivedAt ? ` · archivé le ${formatDate(item.archivedAt)}` : ""}
                        </p>
                        <div className="-ml-3 flex flex-wrap sm:hidden">{rowActions(item)}</div>
                      </td>
                      <td className={`${TD} hidden md:table-cell`}>
                        <Badge>{KIND_LABELS[kindOf(item.contentType, item.name)]}</Badge>
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{formatBytes(item.sizeBytes)}</td>
                      <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{formatDate(item.createdAt)}</td>
                      <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>{item.archivedAt ? formatDate(item.archivedAt) : "—"}</td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                        <div className="flex items-center justify-end gap-1">{rowActions(item)}</div>
                      </td>
                    </tr>
                  ))
                : null}
            </tbody>
          </table>
        </div>

        <Pagination meta={meta} idPrefix="archive" onPage={(page) => update({ page })} onPageSize={(pageSize) => update({ pageSize })} />
      </Card>

      {deleting ? <DeleteSelectionDialog documents={deleting.length} folders={0} bytes={deleting.reduce((sum, item) => sum + item.sizeBytes, 0)} onClose={() => setDeleting(null)} onDelete={() => runDelete(deleting)} /> : null}
    </div>
  );

  /** Télécharger pour tous ; restaurer pour ceux qui gèrent l'archive ; supprimer pour l'auteur et ceux qui gèrent les documents. */
  function rowActions(item: DocumentItem) {
    return (
      <>
        <Button variant="text" icon={<DownloadIcon width={18} height={18} />} onClick={() => void download(item)} aria-label={`Télécharger ${item.name}`}>
          Télécharger
        </Button>
        {manager ? (
          <Button variant="text" icon={<UnarchiveIcon width={18} height={18} />} disabled={busy} onClick={() => void restore([item])} aria-label={`Restaurer ${item.name}`}>
            Restaurer
          </Button>
        ) : null}
        {canModify(item) ? (
          <Button variant="text" onClick={() => setDeleting([item])} aria-label={`Supprimer ${item.name}`}>
            Supprimer
          </Button>
        ) : null}
      </>
    );
  }
}
