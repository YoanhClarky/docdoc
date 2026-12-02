"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, api, formatBytes, formatDate, kindOf, planLabel, type DocumentItem, type PlanInfo, type Usage } from "@/lib/api";
import { uploadFile } from "@/lib/upload";

import { SearchIcon, UploadIcon } from "./icons";
import { Modal } from "./modal";
import { useSession } from "./session-provider";
import { LINK, TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Button, Card, TextField } from "./ui";

const PAGE_SIZE = 20;
const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";

interface UploadRow {
  id: number;
  name: string;
  size: number;
  progress: number;
  state: "waiting" | "uploading" | "done" | "error";
  error?: string;
  cancel?: () => void;
}

/**
 * Le tableau de bord : les vrais fichiers de l'organisation de l'utilisateur, avec les quatre opérations.
 *   Créer      envoyer un ou plusieurs fichiers (bouton ou glisser-déposer) directement vers S3, avec progression ;
 *   Lire       la liste (recherche, « afficher plus »), le téléchargement, l'espace utilisé ;
 *   Modifier   renommer un fichier ;
 *   Supprimer  avec confirmation, la place est rendue tout de suite.
 * Ce que l'écran propose suit les droits : un membre ne modifie ni ne supprime que ses propres fichiers. Les droits sont de
 * toute façon contrôlés par le serveur à chaque appel : l'écran ne fait que ne pas proposer ce qui serait refusé.
 */
export function DocumentsDashboard() {
  const { session, createOrganization } = useSession();

  if (session.status === "loading") return <Frame><p className="text-ink-2">Chargement de votre espace…</p></Frame>;
  if (session.status === "error") {
    return (
      <Frame>
        <p role="alert" className={ALERT}>
          {session.message}
        </p>
        <Button className="mt-4" onClick={() => window.location.reload()}>
          Réessayer
        </Button>
      </Frame>
    );
  }
  if (!session.organization) return <NoOrganization firstName={session.user.firstName} onCreate={createOrganization} />;
  if (session.organization.status === "SUSPENDED") {
    return (
      <Frame>
        <p role="alert" className={ALERT}>
          L&apos;organisation « {session.organization.name} » est suspendue. Contactez le support.
        </p>
      </Frame>
    );
  }
  return <Workspace organizationId={session.organization.id} organizationName={session.organization.name} role={session.organization.role} userId={session.user.id} firstName={session.user.firstName} usage={session.usage} plan={session.plan} />;
}

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-6 sm:px-6 lg:px-12 lg:py-8">{children}</div>;
}

function NoOrganization({ firstName, onCreate }: { firstName: string; onCreate: (name: string) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Frame>
      <Card className="max-w-lg p-6">
        <h2 className="text-[22px] leading-7 text-ink">Bonjour {firstName}</h2>
        <p className="mt-2 text-ink-2">Vous n&apos;avez pas encore d&apos;organisation. Créez la vôtre pour commencer à déposer des fichiers.</p>
        <form
          className="mt-5 space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
            setBusy(true);
            setError(null);
            try {
              await onCreate(name);
            } catch (caught) {
              setError(caught instanceof ApiError ? caught.message : "Impossible de créer l'organisation.");
              setBusy(false);
            }
          }}
        >
          {error ? (
            <p role="alert" className={ALERT}>
              {error}
            </p>
          ) : null}
          <TextField id="organization" name="name" label="Nom de l'organisation" minLength={2} maxLength={120} required />
          <Button type="submit" disabled={busy}>
            {busy ? "Création…" : "Créer l'organisation"}
          </Button>
        </form>
      </Card>
    </Frame>
  );
}

function Workspace({
  organizationId,
  organizationName,
  role,
  userId,
  firstName,
  usage,
  plan,
}: {
  organizationId: string;
  organizationName: string;
  role: string;
  userId: string;
  firstName: string;
  usage: Usage | null;
  plan: PlanInfo | null;
}) {
  const { refreshUsage } = useSession();
  const base = `/organizations/${organizationId}`;

  // ---------------------------------------------------------------- la liste
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [reloadKey, setReloadKey] = useState(0); // incrémenté pour relire la liste (après un envoi ou une suppression)
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  const listPath = useCallback((q: string, cursor?: string | null) => `${base}/documents?limit=${PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, [base]);

  // Seule la réponse de la dernière requête compte : une frappe rapide en lance plusieurs, la plus ancienne peut arriver après.
  useEffect(() => {
    let alive = true;
    api<{ documents: DocumentItem[] }>(listPath(query))
      .then(({ data, meta }) => {
        if (!alive) return;
        setDocuments(data.documents);
        setNextCursor((meta["nextCursor"] as string | null | undefined) ?? null);
        setLoadError(null);
        setStatus("ready");
      })
      .catch((caught: unknown) => {
        if (!alive) return;
        setLoadError(caught instanceof ApiError ? caught.message : "Impossible de charger les fichiers.");
        setStatus("error");
      });
    return () => {
      alive = false;
    };
  }, [listPath, query, reloadKey]);

  // La recherche part 300 ms après la dernière frappe.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  async function loadMore() {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const { data, meta } = await api<{ documents: DocumentItem[] }>(listPath(query, nextCursor));
      setDocuments((current) => [...current, ...data.documents.filter((item) => !current.some((known) => known.id === item.id))]);
      setNextCursor((meta["nextCursor"] as string | null | undefined) ?? null);
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "Impossible de charger la suite.");
    } finally {
      setLoadingMore(false);
    }
  }

  // ---------------------------------------------------------------- envoi (Créer)
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const counter = useRef(0);

  const patchUpload = useCallback((id: number, patch: Partial<UploadRow>) => setUploads((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row))), []);

  function startUploads(files: File[]) {
    for (const file of files) {
      const id = ++counter.current;
      setUploads((rows) => [...rows, { id, name: file.name, size: file.size, progress: 0, state: "waiting" }]);
      // Les envois se suivent : la place est réservée fichier par fichier, et la progression reste lisible.
      queue.current = queue.current.then(async () => {
        let cancelled = false;
        patchUpload(id, { state: "uploading" });
        const handle = uploadFile(organizationId, file, (fraction) => patchUpload(id, { progress: fraction }));
        patchUpload(id, {
          cancel: () => {
            cancelled = true;
            handle.cancel();
          },
        });
        try {
          await handle.promise;
          patchUpload(id, { state: "done", progress: 1, cancel: undefined });
          setTimeout(() => setUploads((rows) => rows.filter((row) => row.id !== id)), 5000);
          reload();
          void refreshUsage();
        } catch (caught) {
          if (cancelled) setUploads((rows) => rows.filter((row) => row.id !== id));
          else patchUpload(id, { state: "error", error: caught instanceof ApiError ? caught.message : "L'envoi a échoué.", cancel: undefined });
          void refreshUsage();
        }
      });
    }
  }

  // ---------------------------------------------------------------- télécharger, renommer, supprimer
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<DocumentItem | null>(null);
  const [deleting, setDeleting] = useState<DocumentItem | null>(null);

  const canModify = (item: DocumentItem) => role === "OWNER" || role === "ADMIN" || item.createdBy?.id === userId;

  async function download(item: DocumentItem) {
    setBusyId(item.id);
    setActionError(null);
    try {
      const { data } = await api<{ download: { url: string; filename: string } }>(`${base}/documents/${item.id}/download`);
      // L'adresse signée est valable une minute et force l'enregistrement : on la suit tout de suite, sans quitter la page.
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

  /** Télécharger pour tous ; renommer et supprimer seulement pour ceux qui en ont le droit. */
  const rowActions = (item: DocumentItem) => (
    <>
      <Button variant="text" onClick={() => void download(item)} disabled={busyId === item.id} aria-label={`Télécharger ${item.name}`}>
        Télécharger
      </Button>
      {canModify(item) ? (
        <>
          <Button variant="text" onClick={() => setRenaming(item)} aria-label={`Renommer ${item.name}`}>
            Renommer
          </Button>
          <Button variant="text" onClick={() => setDeleting(item)} aria-label={`Supprimer ${item.name}`}>
            Supprimer
          </Button>
        </>
      ) : null}
    </>
  );

  const percent = usage && usage.storage.limitBytes > 0 ? Math.min(100, Math.round((usage.storage.usedBytes / usage.storage.limitBytes) * 100)) : 0;

  return (
    <div
      className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        startUploads(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[22px] leading-7 font-normal text-ink">Bonjour {firstName}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
            <span>Les fichiers de « {organizationName} ».</span>
            {plan ? <Badge tone={plan.status === "ACTIVE" ? "info" : "warn"}>{planLabel(plan)}</Badge> : null}
          </p>
        </div>
        <div>
          <input
            ref={fileInput}
            type="file"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-label="Choisir des fichiers à importer"
            onChange={(event) => {
              startUploads(Array.from(event.target.files ?? []));
              event.target.value = ""; // permet de choisir deux fois le même fichier
            }}
          />
          <Button icon={<UploadIcon width={20} height={20} />} onClick={() => fileInput.current?.click()}>
            Importer un fichier
          </Button>
        </div>
      </div>

      {usage ? (
        <Card aria-labelledby="storage-title" className="p-5">
          <h2 id="storage-title" className="text-base font-medium text-ink">
            Stockage
          </h2>
          <p className="mt-3 text-ink">
            <span className="text-[28px] leading-9">{formatBytes(usage.storage.usedBytes)}</span> <span className="text-ink-2">utilisés sur {formatBytes(usage.storage.limitBytes)}</span>
          </p>
          <div role="progressbar" aria-label="Espace utilisé" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-3 h-2 overflow-hidden rounded-full bg-hover">
            <div className={`h-full rounded-full ${percent >= 90 ? "bg-bad" : "bg-brand"}`} style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-3 text-ink-2">
            {usage.documents.available} {usage.documents.available > 1 ? "fichiers" : "fichier"} · {formatBytes(usage.storage.availableBytes)} disponibles
            {usage.storage.reservedBytes > 0 ? ` · ${formatBytes(usage.storage.reservedBytes)} réservés par des envois en cours` : ""}
          </p>
        </Card>
      ) : null}

      <div
        className={`rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${dragging ? "border-brand bg-brand-soft text-brand-ink" : "border-line text-ink-2"}`}
        aria-live="polite"
      >
        {dragging ? "Relâchez pour envoyer les fichiers" : "Glissez des fichiers ici pour les envoyer, ou utilisez « Importer un fichier »."}
      </div>

      {uploads.length > 0 ? (
        <Card aria-label="Envois en cours">
          <ul className="divide-y divide-line">
            {uploads.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-ink">{row.name}</p>
                  {row.state === "error" ? (
                    <p role="alert" className="mt-1 text-sm text-bad">
                      {row.error}
                    </p>
                  ) : (
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-hover" role="progressbar" aria-label={`Envoi de ${row.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(row.progress * 100)}>
                      <div className={`h-full rounded-full ${row.state === "done" ? "bg-ok" : "bg-brand"}`} style={{ width: `${Math.round(row.progress * 100)}%` }} />
                    </div>
                  )}
                </div>
                <span className="text-xs whitespace-nowrap text-ink-2">
                  {row.state === "waiting" ? "En attente" : row.state === "done" ? "Envoyé" : row.state === "error" ? "Échec" : `${Math.round(row.progress * 100)} %`} · {formatBytes(row.size)}
                </span>
                {row.state === "uploading" || row.state === "waiting" ? (
                  <Button variant="text" onClick={() => row.cancel?.()} disabled={!row.cancel} aria-label={`Annuler l'envoi de ${row.name}`}>
                    Annuler
                  </Button>
                ) : row.state === "error" ? (
                  <Button variant="text" onClick={() => setUploads((rows) => rows.filter((candidate) => candidate.id !== row.id))} aria-label={`Fermer le message pour ${row.name}`}>
                    Fermer
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {actionError ? (
        <p role="alert" className={`${ALERT} flex items-center justify-between gap-3`}>
          <span>{actionError}</span>
          <button type="button" className="font-medium underline" onClick={() => setActionError(null)}>
            Fermer
          </button>
        </p>
      ) : null}

      <Card aria-labelledby="files-title">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <h2 id="files-title" className="text-base font-medium text-ink">
            Mes fichiers
          </h2>
          <div className="relative w-full sm:w-72">
            <SearchIcon width={18} height={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-2" />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Rechercher un fichier"
              aria-label="Rechercher un fichier"
              maxLength={100}
              className="h-9 w-full rounded border border-line bg-white pr-3 pl-9 text-sm text-ink placeholder:text-ink-2 hover:border-ink-2 focus:border-brand"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Les fichiers de l&apos;organisation, du plus récent au plus ancien</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={`${TH} w-full`}>
                  Nom
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Type
                </th>
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  Taille
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Ajouté par
                </th>
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  Date
                </th>
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {status === "loading" ? (
                <tr className={TR}>
                  <td colSpan={6} className={`${TD} text-ink-2`}>
                    Chargement des fichiers…
                  </td>
                </tr>
              ) : null}
              {status === "error" ? (
                <tr className={TR}>
                  <td colSpan={6} className={TD}>
                    <p role="alert" className="text-bad">
                      {loadError}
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
              {status === "ready" && documents.length === 0 ? (
                <tr className={TR}>
                  <td colSpan={6} className={`${TD} py-8 text-center text-ink-2`}>
                    {query ? `Aucun fichier ne correspond à « ${query} ».` : "Aucun fichier pour l’instant. Importez-en un avec le bouton ci-dessus."}
                  </td>
                </tr>
              ) : null}
              {status === "ready"
                ? documents.map((item) => (
                    <tr key={item.id} className={`${TR} h-[53px]`}>
                      <td className={`${TD} max-w-0`}>
                        <button type="button" onClick={() => void download(item)} disabled={busyId === item.id} className={`${LINK} inline-block py-1.5 text-left break-all disabled:opacity-50`} title="Télécharger">
                          {item.name}
                        </button>
                        {/* Sur téléphone, la taille, la date et les actions passent sous le nom : le tableau ne défile pas de côté. */}
                        <div className="mt-0.5 text-xs text-ink-2 sm:hidden">
                          {formatBytes(item.sizeBytes)} · {formatDate(item.createdAt)}
                        </div>
                        <div className="-ml-3 flex flex-wrap sm:hidden">{rowActions(item)}</div>
                      </td>
                      <td className={`${TD} hidden md:table-cell`}>
                        <Badge>{kindOf(item.contentType, item.name)}</Badge>
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{formatBytes(item.sizeBytes)}</td>
                      <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{item.createdBy?.name ?? "—"}</td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{formatDate(item.createdAt)}</td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                        <div className="flex items-center justify-end gap-1">{rowActions(item)}</div>
                      </td>
                    </tr>
                  ))
                : null}
            </tbody>
          </table>
        </div>

        {nextCursor ? (
          <div className="border-t border-line px-4 py-3 text-center">
            <Button variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? "Chargement…" : "Afficher plus"}
            </Button>
          </div>
        ) : null}
      </Card>

      {renaming ? (
        <RenameDialog
          item={renaming}
          onClose={() => setRenaming(null)}
          onRename={async (name) => {
            const { data } = await api<{ document: DocumentItem }>(`${base}/documents/${renaming.id}`, { method: "PATCH", body: { name } });
            setDocuments((current) => current.map((item) => (item.id === data.document.id ? data.document : item)));
            setRenaming(null);
          }}
        />
      ) : null}

      {deleting ? (
        <DeleteDialog
          item={deleting}
          onClose={() => setDeleting(null)}
          onDelete={async () => {
            await api(`${base}/documents/${deleting.id}`, { method: "DELETE" });
            setDocuments((current) => current.filter((item) => item.id !== deleting.id));
            setDeleting(null);
            void refreshUsage();
            reload(); // complète la page si elle s'est vidée, ou met à jour « afficher plus »
          }}
        />
      ) : null}
    </div>
  );
}

function RenameDialog({ item, onClose, onRename }: { item: DocumentItem; onClose: () => void; onRename: (name: string) => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Renommer le fichier" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
          if (name === item.name) return onClose();
          setBusy(true);
          setError(null);
          try {
            await onRename(name);
          } catch (caught) {
            setError(caught instanceof ApiError ? caught.message : "Impossible de renommer ce fichier.");
            setBusy(false);
          }
        }}
      >
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <TextField id="rename" name="name" label="Nom du fichier" defaultValue={item.name} maxLength={255} required autoFocus onFocus={(event) => event.currentTarget.select()} />
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? "Enregistrement…" : "Enregistrer"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDialog({ item, onClose, onDelete }: { item: DocumentItem; onClose: () => void; onDelete: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Supprimer le fichier ?" onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <p>
          « <span className="font-medium break-all">{item.name}</span> » ({formatBytes(item.sizeBytes)}) disparaîtra de votre espace et sa place sera libérée tout de suite.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onDelete();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : "Impossible de supprimer ce fichier.");
                setBusy(false);
              }
            }}
          >
            {busy ? "Suppression…" : "Supprimer"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
