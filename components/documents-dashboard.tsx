"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, DOCUMENT_KINDS, KIND_LABELS, api, formatBytes, formatDate, kindOf, pageMeta, planLabel, roleLabel, type DocumentItem, type DocumentKind, type FolderItem, type MemberItem, type PageMeta, type PlanInfo, type Usage } from "@/lib/api";
import { uploadFile } from "@/lib/upload";
import { useFolderParam } from "@/lib/use-folder-param";

import { FileName } from "./file-name";
import { DeleteSelectionDialog, NewFolderDialog, RenameFolderDialog, SharedDropDialog, TransferDialog, withDescendants } from "./folder-dialogs";
import { ArchiveIcon, ArrowUpwardIcon, ChevronRightIcon, ContentCopyIcon, CreateNewFolderIcon, DeleteIcon, DownloadIcon, DriveFileMoveIcon, FilterIcon, FolderIcon, SearchIcon, UploadIcon } from "./icons";
import { Modal } from "./modal";
import { Pagination } from "./pagination";
import { ExternalShareDialog } from "./external-share-dialog";
import { ShareDialog } from "./share-dialog";
import { UploadDialog } from "./upload-dialog";
import { useSession } from "./session-provider";
import { LINK, TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Button, Card, TextField } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const EMPTY_SELECTION: ReadonlySet<string> = new Set();
const CHECKBOX = "size-[18px] cursor-pointer accent-brand";
/** Le type de données d'un glisser-déposer INTERNE (des lignes du tableau) : il ne se confond pas avec l'envoi de fichiers de l'ordinateur (`Files`). */
const DRAG_TYPE = "application/x-docdoc-items";
/** Mis en valeur : la cible sur laquelle on s'apprête à lâcher. */
const DROP_HIGHLIGHT = "bg-brand-soft outline-2 -outline-offset-2 outline-brand";

interface UploadRow {
  id: number;
  name: string;
  size: number;
  progress: number;
  state: "waiting" | "uploading" | "done" | "error";
  error?: string;
  /** Un avertissement sur un envoi réussi (par exemple : le partage demandé a échoué, le fichier reste privé). */
  note?: string;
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
  return <Workspace organizationId={session.organization.id} organizationName={session.organization.name} organizationSlug={session.organization.slug} role={session.organization.role} userId={session.user.id} firstName={session.user.firstName} usage={session.usage} plan={session.plan} />;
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

type RangeKey = "all" | "today" | "7d" | "30d" | "year" | "custom";
type Sort = "date" | "name" | "size";

interface Params {
  q: string;
  kind: DocumentKind | "";
  uploadedBy: string;
  range: RangeKey;
  /** Pour la période personnalisée : dates au format AAAA-MM-JJ, telles que le champ date les donne. */
  from: string;
  to: string;
  sort: Sort;
  order: "asc" | "desc";
  page: number;
  pageSize: number;
}

const DEFAULT_PARAMS: Params = { q: "", kind: "", uploadedBy: "", range: "all", from: "", to: "", sort: "date", order: "desc", page: 1, pageSize: 25 };

const RANGES: Array<{ key: RangeKey; label: string }> = [
  { key: "all", label: "Toutes les dates" },
  { key: "today", label: "Aujourd'hui" },
  { key: "7d", label: "7 derniers jours" },
  { key: "30d", label: "30 derniers jours" },
  { key: "year", label: "Cette année" },
  { key: "custom", label: "Période personnalisée" },
];

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const endOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
const daysAgo = (days: number) => {
  const date = startOfDay(new Date());
  date.setDate(date.getDate() - days);
  return date;
};
/** « 2026-12-02 » (champ date) en heure LOCALE de l'utilisateur : « jusqu'au 2 décembre » veut dire jusqu'à la fin de sa journée. */
const parseLocalDate = (value: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
};

/** Les bornes de la période choisie, en instants ISO (UTC) pour l'API. Une période personnalisée à l'envers n'est pas appliquée. */
function rangeBounds(params: Params): { from?: string; to?: string } {
  if (params.range === "today") return { from: startOfDay(new Date()).toISOString(), to: endOfDay(new Date()).toISOString() };
  if (params.range === "7d") return { from: daysAgo(6).toISOString() };
  if (params.range === "30d") return { from: daysAgo(29).toISOString() };
  if (params.range === "year") return { from: new Date(new Date().getFullYear(), 0, 1).toISOString() };
  if (params.range === "custom") {
    const from = parseLocalDate(params.from);
    const to = parseLocalDate(params.to);
    if (from && to && from > to) return {};
    return { ...(from ? { from: startOfDay(from).toISOString() } : {}), ...(to ? { to: endOfDay(to).toISOString() } : {}) };
  }
  return {};
}

/** `folder` : « root » ou l'identifiant d'un dossier pour n'en lister que le contenu ; null pour chercher dans tous les dossiers (recherche ou filtre actif). */
function listPath(base: string, params: Params, folder: string | null): string {
  const qs = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize), sort: params.sort, order: params.order });
  if (folder) qs.set("folderId", folder);
  if (params.q) qs.set("q", params.q);
  if (params.kind) qs.set("kind", params.kind);
  if (params.uploadedBy) qs.set("uploadedBy", params.uploadedBy);
  const { from, to } = rangeBounds(params);
  if (from) qs.set("from", from);
  if (to) qs.set("to", to);
  return `${base}/documents?${qs}`;
}

const activeFilterCount = (params: Params) => (params.kind ? 1 : 0) + (params.uploadedBy ? 1 : 0) + (params.range !== "all" ? 1 : 0);

function Workspace({
  organizationId,
  organizationName,
  organizationSlug,
  role,
  userId,
  firstName,
  usage,
  plan,
}: {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: string;
  userId: string;
  firstName: string;
  usage: Usage | null;
  plan: PlanInfo | null;
}) {
  const { refreshUsage } = useSession();
  const base = `/organizations/${organizationId}`;
  const [openFolderId, openFolder] = useFolderParam();
  const canManageFolders = role === "OWNER" || role === "ADMIN"; // folders.manage : créer, renommer, supprimer, déplacer des dossiers
  const canArchive = role === "OWNER" || role === "ADMIN"; // documents.archive : archiver et restaurer des fichiers

  // ---------------------------------------------------------------- la liste : recherche, filtres, tri, pages
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [meta, setMeta] = useState<PageMeta>({ page: 1, pageSize: 25, total: 0, totalPages: 1 });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [params, setParams] = useState<Params>(DEFAULT_PARAMS);
  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0); // incrémenté pour relire la liste (après un envoi ou une suppression)
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);
  const [members, setMembers] = useState<MemberItem[]>([]);

  /** Change un réglage. Tout changement de filtre, de tri ou de recherche revient à la première page ; seule la page elle-même reste. */
  const update = useCallback((patch: Partial<Params>) => setParams((current) => ({ ...current, ...patch, page: patch.page ?? 1 })), []);

  // Une recherche ou un filtre cherche dans TOUS les dossiers (liste à plat) ; sinon on voit le contenu du dossier ouvert.
  const globalMode = params.q !== "" || activeFilterCount(params) > 0;
  const folderScope = globalMode ? null : (openFolderId ?? "root");

  // Les dossiers : pour les lignes de dossier, le fil d'Ariane et le choix d'une destination.
  useEffect(() => {
    let alive = true;
    api<{ folders: FolderItem[] }>(`${base}/folders`)
      .then(({ data }) => alive && setFolders(data.folders))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [base, reloadKey]);

  // Seule la réponse de la dernière requête compte : une frappe rapide en lance plusieurs, la plus ancienne peut arriver après.
  useEffect(() => {
    let alive = true;
    api<{ documents: DocumentItem[] }>(listPath(base, params, folderScope))
      .then(({ data, meta: raw }) => {
        if (!alive) return;
        const next = pageMeta(raw);
        if (data.documents.length === 0 && params.page > next.totalPages) {
          setParams((current) => ({ ...current, page: next.totalPages })); // la page n'existe plus (suppressions) : retour à la dernière
          return;
        }
        setDocuments(data.documents);
        setMeta(next);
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
  }, [base, params, folderScope, reloadKey]);

  // La recherche part 300 ms après la dernière frappe.
  useEffect(() => {
    const timer = setTimeout(() => update({ q: search.trim() }), 300);
    return () => clearTimeout(timer);
  }, [search, update]);

  // Les membres : pour le filtre « Ajouté par » et pour choisir les destinataires d'un partage.
  useEffect(() => {
    let alive = true;
    api<{ members: MemberItem[] }>(`${base}/members`)
      .then(({ data }) => alive && setMembers(data.members))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [base]);

  // ---------------------------------------------------------------- envoi (Créer)
  const [uploads, setUploads] = useState<UploadRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null); // des fichiers choisis, en attente de « qui pourra les voir ? »
  const fileInput = useRef<HTMLInputElement>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const counter = useRef(0);

  const patchUpload = useCallback((id: number, patch: Partial<UploadRow>) => setUploads((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row))), []);

  function startUploads(files: File[], share?: { recipientIds: string[]; message?: string }) {
    for (const file of files) {
      const id = ++counter.current;
      setUploads((rows) => [...rows, { id, name: file.name, size: file.size, progress: 0, state: "waiting" }]);
      // Les envois se suivent : la place est réservée fichier par fichier, et la progression reste lisible.
      queue.current = queue.current.then(async () => {
        let cancelled = false;
        patchUpload(id, { state: "uploading" });
        // Dans le dossier ouvert ; pendant une recherche (liste à plat), à la racine.
        const handle = uploadFile(organizationId, file, (fraction) => patchUpload(id, { progress: fraction }), folderScope && folderScope !== "root" ? folderScope : null);
        patchUpload(id, {
          cancel: () => {
            cancelled = true;
            handle.cancel();
          },
        });
        try {
          const uploaded = await handle.promise;
          // Un partage demandé à l'envoi se fait une fois le fichier disponible. S'il échoue, le fichier reste PRIVÉ (jamais l'inverse) et on le dit.
          let note: string | undefined;
          if (share && share.recipientIds.length > 0) {
            try {
              await api(`${base}/documents/${uploaded.id}/shares`, { method: "POST", body: { recipientIds: share.recipientIds, ...(share.message ? { message: share.message } : {}) } });
            } catch (caught) {
              note = `Envoyé, mais le partage a échoué (${caught instanceof ApiError ? caught.message : "erreur inattendue"}). Le fichier reste privé : partagez-le depuis sa ligne.`;
            }
          }
          patchUpload(id, { state: "done", progress: 1, cancel: undefined, ...(note ? { note } : {}) });
          if (!note) setTimeout(() => setUploads((rows) => rows.filter((row) => row.id !== id)), 5000);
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

  /**
   * Les fichiers choisis ou déposés. S'il y a d'autres membres à qui les montrer, on demande d'abord qui pourra les voir (privé par défaut) ; sinon, ou le temps
   * que la liste des membres arrive, on envoie tout de suite : le fichier est privé, ce qui est le choix le plus sûr.
   */
  function requestUploads(files: File[]) {
    if (files.length === 0) return;
    if (members.some((member) => member.userId !== userId)) setPendingFiles(files);
    else startUploads(files);
  }

  // ---------------------------------------------------------------- télécharger, partager, renommer, supprimer
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<DocumentItem | null>(null);
  const [deleting, setDeleting] = useState<DocumentItem | null>(null);
  const [sharing, setSharing] = useState<DocumentItem | null>(null);

  const canModify = (item: DocumentItem) => role === "OWNER" || role === "ADMIN" || item.createdBy?.id === userId;

  // ---------------------------------------------------------------- dossiers, sélection multiple, opérations groupées
  const [notice, setNotice] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState<FolderItem | null>(null);
  const [sharingFolder, setSharingFolder] = useState<FolderItem | null>(null);
  const [sharingOutside, setSharingOutside] = useState<{ kind: "document" | "folder"; id: string; name: string } | null>(null); // vers une AUTRE organisation
  const [transfer, setTransfer] = useState<"move" | "copy" | null>(null);
  // Glisser-déposer : ce qu'on emporte, la cible survolée (« root » ou un dossier), et un dépôt dans un dossier partagé en attente de confirmation.
  const [drag, setDrag] = useState<{ documentIds: string[]; folderIds: string[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [pendingDrop, setPendingDrop] = useState<{ documentIds: string[]; folderIds: string[]; target: string } | null>(null);
  const [deletingSelection, setDeletingSelection] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);

  /** La sélection n'appartient qu'à la vue où elle a été faite : changer de dossier, de page ou de recherche la remet à zéro. */
  const scopeKey = `${openFolderId ?? "root"}|${globalMode}|${params.page}`;
  const [selection, setSelection] = useState<{ scope: string; keys: ReadonlySet<string> }>({ scope: "", keys: new Set() });
  const selected: ReadonlySet<string> = selection.scope === scopeKey ? selection.keys : EMPTY_SELECTION;
  const setSelected = (keys: ReadonlySet<string>) => setSelection({ scope: scopeKey, keys });
  const toggleSelected = (key: string) => {
    const next = new Set(selected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
  };

  /** Les dossiers affichés : les sous-dossiers du dossier ouvert, sur la première page seulement (pas de répétition d'une page à l'autre). */
  const visibleFolders = globalMode || params.page > 1 ? [] : folders.filter((folder) => folder.parentId === openFolderId).toSorted((a, b) => a.name.localeCompare(b.name, "fr"));
  const selectedDocuments = documents.filter((item) => selected.has(`d:${item.id}`));
  const selectedFolders = visibleFolders.filter((folder) => selected.has(`f:${folder.id}`));
  const selectionCount = selectedDocuments.length + selectedFolders.length;
  const allRowsSelected = visibleFolders.length + documents.length > 0 && selectionCount === visibleFolders.length + documents.length;
  const everyDocumentModifiable = selectedDocuments.every(canModify);
  const canMoveSelection = everyDocumentModifiable && (selectedFolders.length === 0 || canManageFolders);
  const canDeleteSelection = canMoveSelection;
  const canCopySelection = selectedFolders.length === 0 || canManageFolders;

  /** Le chemin du dossier ouvert, de la racine jusqu'à lui (fil d'Ariane). */
  const trail: FolderItem[] = [];
  for (let cursor = openFolderId ? folders.find((folder) => folder.id === openFolderId) : undefined; cursor && trail.length < 20; cursor = cursor.parentId ? folders.find((folder) => folder.id === cursor!.parentId) : undefined) trail.unshift(cursor);

  /**
   * Les dossiers « partagés » : partagés directement avec quelqu\x27un, ou contenus dans un dossier qui l\x27est. Ajouter un fichier dans l\x27un d\x27eux le
   * rend visible des personnes avec qui il est partagé : l\x27écran le dit (note sous le fil d\x27Ariane, avertissement dans la boîte de déplacement).
   */
  const sharedFolderIds = new Set<string>();
  for (const folder of folders) {
    for (let cursor: FolderItem | undefined = folder, depth = 0; cursor && depth < 20; cursor = cursor.parentId ? folders.find((candidate) => candidate.id === cursor!.parentId) : undefined, depth++) {
      if ((cursor.shareCount ?? 0) > 0) {
        sharedFolderIds.add(folder.id);
        break;
      }
    }
  }
  const openFolderShared = !globalMode && openFolderId !== null && sharedFolderIds.has(openFolderId);

  const goTo = (folderId: string | null) => {
    update({ page: 1 });
    openFolder(folderId);
  };

  /** Lance le téléchargement groupé : un billet (POST) puis l'adresse du flux, que le navigateur télécharge lui-même. */
  async function downloadZip(documentIds: string[], folderIds: string[]) {
    setZipBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const { data } = await api<{ download: { url: string; filename: string; files: number; bytes: number } }>(`${base}/items/zip`, { method: "POST", body: { documentIds, folderIds } });
      const link = document.createElement("a");
      link.href = data.download.url;
      link.download = data.download.filename;
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
      setNotice(`Archive « ${data.download.filename} » en préparation : ${data.download.files} ${data.download.files > 1 ? "fichiers" : "fichier"}, ${formatBytes(data.download.bytes)}.`);
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "Le téléchargement groupé a échoué.");
    } finally {
      setZipBusy(false);
    }
  }

  const folderName = (id: string | null) => (id ? (folders.find((folder) => folder.id === id)?.name ?? "") : "la racine");

  /** Déplace ou copie ces éléments vers ce dossier (null : la racine). La boîte « Déplacer / Copier » (la sélection) et le glisser-déposer passent par ici. */
  async function transferItems(mode: "move" | "copy", documentIds: string[], folderIds: string[], targetFolderId: string | null) {
    const body = { documentIds, folderIds, targetFolderId };
    const { data } = await api<{ moved?: { documents: number; folders: number }; copied?: { documents: number; folders: number } }>(`${base}/items/${mode}`, { method: "POST", body });
    const done = data.moved ?? data.copied ?? { documents: 0, folders: 0 };
    const total = done.documents + done.folders;
    setNotice(
      total === 0
        ? "Rien n'a changé : ces éléments sont déjà à cet endroit."
        : `${mode === "move" ? "Déplacé" : "Copié"} : ${[done.folders > 0 ? `${done.folders} ${done.folders > 1 ? "dossiers" : "dossier"}` : "", done.documents > 0 ? `${done.documents} ${done.documents > 1 ? "fichiers" : "fichier"}` : ""].filter(Boolean).join(" et ")} vers ${targetFolderId ? `« ${folderName(targetFolderId)} »` : "la racine"}.`,
    );
    setTransfer(null);
    setSelected(EMPTY_SELECTION);
    reload();
    void refreshUsage();
  }

  /**
   * Met ces fichiers dans l'archive (tout ou rien) : ils libèrent leur place dans l'offre et occupent l'espace d'archive, acheté à part. Le serveur refuse sans
   * abonnement d'archive actif ou si l'archive est pleine, et dit pourquoi : on affiche son message tel quel.
   */
  async function archiveItems(documentIds: string[]) {
    if (archiveBusy || documentIds.length === 0) return;
    setArchiveBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const { data } = await api<{ archived: { documents: number; bytes: number } }>(`${base}/items/archive`, { method: "POST", body: { documentIds } });
      setNotice(`Archivé : ${data.archived.documents} ${data.archived.documents > 1 ? "fichiers" : "fichier"} (${formatBytes(data.archived.bytes)} libérés dans votre offre). Retrouvez-${data.archived.documents > 1 ? "les" : "le"} dans « Archives ».`);
      setSelected(EMPTY_SELECTION);
      reload();
      void refreshUsage();
    } catch (caught) {
      setActionError(caught instanceof ApiError ? caught.message : "L'archivage a échoué.");
    } finally {
      setArchiveBusy(false);
    }
  }

  const runTransfer = (mode: "move" | "copy", targetFolderId: string | null) =>
    transferItems(
      mode,
      selectedDocuments.map((item) => item.id),
      selectedFolders.map((folder) => folder.id),
      targetFolderId,
    );

  // ---------------------------------------------------------------- glisser-déposer
  /** Ce qu'on emporte en glissant une ligne : toute la sélection si la ligne en fait partie, sinon cette ligne seule. Rien si un des éléments n'est pas déplaçable par la personne. */
  function startDrag(event: React.DragEvent, key: string) {
    const keys: ReadonlySet<string> = selected.has(key) ? selected : new Set([key]);
    const dragged = documents.filter((item) => keys.has(`d:${item.id}`));
    const draggedFolders = visibleFolders.filter((folder) => keys.has(`f:${folder.id}`));
    if (!dragged.every(canModify) || (draggedFolders.length > 0 && !canManageFolders)) {
      event.preventDefault(); // le serveur refuserait de toute façon : on n'amorce pas le geste
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_TYPE, "items");
    setDrag({ documentIds: dragged.map((item) => item.id), folderIds: draggedFolders.map((folder) => folder.id) });
  }
  const endDrag = () => {
    setDrag(null);
    setDropTarget(null);
  };
  /** Un dossier accepte le dépôt s'il n'est pas emporté lui-même (ni contenu dans un dossier emporté) et n'est pas déjà l'endroit où l'on se trouve ; la racine, si l'on est dans un dossier. */
  const draggedWithDescendants = drag ? withDescendants(folders, drag.folderIds) : null;
  const canDropOn = (folderId: string | null) => draggedWithDescendants !== null && (folderId === null ? openFolderId !== null : !draggedWithDescendants.has(folderId) && folderId !== openFolderId);

  function dropOn(target: string | null) {
    const items = drag;
    endDrag();
    if (!items) return;
    setActionError(null);
    setNotice(null);
    if (target !== null && sharedFolderIds.has(target)) {
      setPendingDrop({ ...items, target }); // un dossier partagé : on prévient d'abord, comme la boîte « Déplacer »
      return;
    }
    void transferItems("move", items.documentIds, items.folderIds, target).catch((caught: unknown) => setActionError(caught instanceof ApiError ? caught.message : "Le déplacement a échoué."));
  }

  /** Les gestes d'une cible de dépôt : survol, sortie, dépôt. `null` : la racine. */
  const dropProps = (folderId: string | null) => ({
    onDragOver: (event: React.DragEvent) => {
      if (!canDropOn(folderId)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDropTarget(folderId ?? "root");
    },
    onDragLeave: (event: React.DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget((current) => (current === (folderId ?? "root") ? null : current));
    },
    onDrop: (event: React.DragEvent) => {
      if (!canDropOn(folderId)) return;
      event.preventDefault();
      dropOn(folderId);
    },
  });

  async function runDelete() {
    const { data } = await api<{ deleted: { documents: number; folders: number } }>(`${base}/items/delete`, { method: "POST", body: { documentIds: selectedDocuments.map((item) => item.id), folderIds: selectedFolders.map((folder) => folder.id) } });
    setNotice(`Supprimé : ${data.deleted.folders > 0 ? `${data.deleted.folders} ${data.deleted.folders > 1 ? "dossiers" : "dossier"}, ` : ""}${data.deleted.documents} ${data.deleted.documents > 1 ? "fichiers" : "fichier"}.`);
    setDeletingSelection(false);
    setSelected(EMPTY_SELECTION);
    reload();
    void refreshUsage();
  }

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

  /** Télécharger pour tous ; partager, renommer et supprimer seulement pour ceux qui en ont le droit. */
  const rowActions = (item: DocumentItem) => (
    <>
      <Button variant="text" onClick={() => void download(item)} disabled={busyId === item.id} aria-label={`Télécharger ${item.name}`}>
        Télécharger
      </Button>
      {canArchive ? (
        <Button variant="text" onClick={() => void archiveItems([item.id])} disabled={archiveBusy} aria-label={`Archiver ${item.name}`}>
          Archiver
        </Button>
      ) : null}
      {canModify(item) ? (
        <>
          <Button variant="text" onClick={() => setSharing(item)} aria-label={`Partager ${item.name}`}>
            Partager
          </Button>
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

  /** Les actions d'un dossier : télécharger (ZIP) pour tous ; renommer et supprimer pour ceux qui gèrent les dossiers. */
  const folderActions = (folder: FolderItem) => (
    <>
      <Button variant="text" onClick={() => void downloadZip([], [folder.id])} disabled={zipBusy} aria-label={`Télécharger le dossier ${folder.name} (ZIP)`}>
        Télécharger
      </Button>
      {canManageFolders ? (
        <>
          <Button variant="text" onClick={() => setSharingFolder(folder)} aria-label={`Partager le dossier ${folder.name}`}>
            Partager
          </Button>
          <Button variant="text" onClick={() => setRenamingFolder(folder)} aria-label={`Renommer le dossier ${folder.name}`}>
            Renommer
          </Button>
          <Button
            variant="text"
            onClick={() => {
              setSelected(new Set([`f:${folder.id}`]));
              setDeletingSelection(true);
            }}
            aria-label={`Supprimer le dossier ${folder.name}`}
          >
            Supprimer
          </Button>
        </>
      ) : null}
    </>
  );

  const archivePercent = usage?.archive && usage.archive.limitBytes > 0 ? Math.min(100, Math.round((usage.archive.usedBytes / usage.archive.limitBytes) * 100)) : 0;
  const percent = usage && usage.storage.limitBytes > 0 ? Math.min(100, Math.round((usage.storage.usedBytes / usage.storage.limitBytes) * 100)) : 0;
  const filterCount = activeFilterCount(params);
  const customRangeReversed = params.range === "custom" && params.from !== "" && params.to !== "" && params.from > params.to;

  const sortHeader = (sort: Sort, label: string, defaultOrder: "asc" | "desc", className = "") => {
    const active = params.sort === sort;
    return (
      <th scope="col" aria-sort={active ? (params.order === "asc" ? "ascending" : "descending") : "none"} className={`${TH} ${className}`}>
        <button type="button" onClick={() => update({ sort, order: active ? (params.order === "asc" ? "desc" : "asc") : defaultOrder })} className="inline-flex items-center gap-1 rounded font-medium hover:text-brand">
          {label}
          <ArrowUpwardIcon width={18} height={18} className={`transition-transform ${active ? "text-brand" : "text-line"} ${active && params.order === "desc" ? "rotate-180" : ""}`} />
          <span className="sr-only">{active ? (params.order === "asc" ? ", tri croissant" : ", tri décroissant") : ", trier"}</span>
        </button>
      </th>
    );
  };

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
        requestUploads(Array.from(event.dataTransfer.files));
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-[22px] leading-7 font-normal text-ink">Bonjour {firstName}</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
            <span>Les fichiers de « {organizationName} ».</span>
            <Badge tone="neutral">{roleLabel(role)}</Badge>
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
              requestUploads(Array.from(event.target.files ?? []));
              event.target.value = ""; // permet de choisir deux fois le même fichier
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            {canManageFolders ? (
              <Button variant="secondary" icon={<CreateNewFolderIcon width={20} height={20} />} onClick={() => setCreatingFolder(true)}>
                Nouveau dossier
              </Button>
            ) : null}
            <Button icon={<UploadIcon width={20} height={20} />} onClick={() => fileInput.current?.click()}>
              Importer un fichier
            </Button>
          </div>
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
          <div className="mt-4 border-t border-line pt-4" data-testid="archive-space">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h3 className="text-sm font-medium text-ink">Archive</h3>
              <span className="text-sm text-ink-2">
                {usage.archive ? `${formatBytes(usage.archive.usedBytes)} utilisés sur ${formatBytes(usage.archive.limitBytes)}${usage.archive.status === "ACTIVE" ? "" : " (non actif)"}` : "pas d'abonnement d'archive"}
              </span>
              <Link href="/archive" className="text-sm text-brand underline underline-offset-2">
                Voir les archives
              </Link>
            </div>
            {usage.archive ? (
              <div role="progressbar" aria-label="Espace d'archive utilisé" aria-valuemin={0} aria-valuemax={100} aria-valuenow={archivePercent} className="mt-2 h-1.5 overflow-hidden rounded-full bg-hover">
                <div className={`h-full rounded-full ${archivePercent >= 90 ? "bg-bad" : "bg-brand"}`} style={{ width: `${archivePercent}%` }} />
              </div>
            ) : null}
          </div>
        </Card>
      ) : null}

      <div
        className={`rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${dragging ? "border-brand bg-brand-soft text-brand-ink" : "border-line text-ink-2"}`}
        aria-live="polite"
      >
        {dragging ? "Relâchez pour envoyer les fichiers" : `Glissez des fichiers ici pour les envoyer, ou utilisez « Importer un fichier ».${!globalMode && (visibleFolders.length > 0 || trail.length > 0) ? " Glissez une ligne sur un dossier pour la déplacer." : ""}`}
      </div>

      {uploads.length > 0 ? (
        <Card aria-label="Envois en cours">
          <ul className="divide-y divide-line">
            {uploads.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-ink">{row.name}</p>
                  {row.note ? (
                    <p role="alert" className="mt-1 text-sm text-warn">
                      {row.note}
                    </p>
                  ) : null}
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
                ) : row.state === "error" || row.note ? (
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
      {notice ? (
        <p role="status" className={`${NOTICE} flex items-center justify-between gap-3`}>
          <span>{notice}</span>
          <button type="button" className="font-medium underline" onClick={() => setNotice(null)}>
            Fermer
          </button>
        </p>
      ) : null}

      <Card aria-labelledby="files-title">
        <h2 id="files-title" className="sr-only">
          Mes fichiers
        </h2>

        {/* Où l'on est : le fil d'Ariane (dossier par dossier), ou l'indication que la recherche porte sur tous les dossiers. */}
        <nav aria-label="Fil d'Ariane" className="flex min-h-12 flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-line px-3 py-1.5 text-sm">
          {globalMode ? (
            <>
              <span className="px-1 font-medium text-ink">Résultats dans tous les dossiers</span>
              <Button
                variant="text"
                onClick={() => {
                  setSearch("");
                  update({ q: "", kind: "", uploadedBy: "", range: "all", from: "", to: "" });
                }}
              >
                Revenir aux dossiers
              </Button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => goTo(null)} aria-current={trail.length === 0 ? "page" : undefined} {...dropProps(null)} className={`rounded px-2 py-1.5 font-medium text-ink hover:bg-hover aria-[current=page]:cursor-default aria-[current=page]:hover:bg-transparent ${dropTarget === "root" ? DROP_HIGHLIGHT : ""}`}>
                Mes fichiers
              </button>
              {trail.map((folder, index) => (
                <span key={folder.id} className="flex min-w-0 items-center gap-1">
                  <ChevronRightIcon width={18} height={18} className="shrink-0 text-ink-2" />
                  <button type="button" onClick={() => goTo(folder.id)} aria-current={index === trail.length - 1 ? "page" : undefined} title={folder.name} {...dropProps(folder.id)} className={`max-w-48 truncate rounded px-2 py-1.5 font-medium text-ink hover:bg-hover aria-[current=page]:cursor-default aria-[current=page]:hover:bg-transparent ${dropTarget === folder.id ? DROP_HIGHLIGHT : ""}`}>
                    {folder.name}
                  </button>
                </span>
              ))}
            </>
          )}
        </nav>
        {openFolderShared ? (
          <p className="border-b border-line bg-brand-soft px-4 py-2 text-sm text-brand-ink" data-testid="shared-folder-note">
            Ce dossier est partagé : les fichiers que vous y ajoutez sont visibles des personnes avec qui il est partagé.
          </p>
        ) : null}

        {/* La barre d'actions de la sélection : elle remplace la barre de recherche tant que quelque chose est coché. */}
        {selectionCount > 0 ? (
          <div role="toolbar" aria-label="Actions sur la sélection" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-brand-soft px-4 py-2">
            <span className="mr-2 font-medium text-brand-ink" data-testid="selection-count">
              {selectionCount} {selectionCount > 1 ? "sélectionnés" : "sélectionné"}
            </span>
            <Button variant="text" icon={<DownloadIcon width={18} height={18} />} disabled={zipBusy} onClick={() => void downloadZip(selectedDocuments.map((item) => item.id), selectedFolders.map((folder) => folder.id))}>
              {zipBusy ? "Préparation…" : "Télécharger (ZIP)"}
            </Button>
            <Button variant="text" icon={<DriveFileMoveIcon width={18} height={18} />} disabled={!canMoveSelection} title={canMoveSelection ? undefined : "Vous ne pouvez déplacer que vos propres fichiers (les dossiers : propriétaire et administrateurs)"} onClick={() => setTransfer("move")}>
              Déplacer
            </Button>
            <Button variant="text" icon={<ContentCopyIcon width={18} height={18} />} disabled={!canCopySelection} title={canCopySelection ? undefined : "Copier un dossier est réservé au propriétaire et aux administrateurs"} onClick={() => setTransfer("copy")}>
              Copier
            </Button>
            {canArchive ? (
              <Button
                variant="text"
                icon={<ArchiveIcon width={18} height={18} />}
                disabled={archiveBusy || selectedDocuments.length === 0 || selectedFolders.length > 0}
                title={selectedFolders.length > 0 ? "Seuls des fichiers peuvent être archivés : décochez les dossiers" : undefined}
                onClick={() => void archiveItems(selectedDocuments.map((item) => item.id))}
              >
                {archiveBusy ? "Archivage…" : "Archiver"}
              </Button>
            ) : null}
            <Button variant="text" icon={<DeleteIcon width={18} height={18} />} disabled={!canDeleteSelection} title={canDeleteSelection ? undefined : "Vous ne pouvez supprimer que vos propres fichiers (les dossiers : propriétaire et administrateurs)"} onClick={() => setDeletingSelection(true)}>
              Supprimer
            </Button>
            <Button variant="text" className="ml-auto" onClick={() => setSelected(EMPTY_SELECTION)}>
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
            placeholder="Rechercher un fichier"
            aria-label="Rechercher un fichier"
            maxLength={100}
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink placeholder:text-ink-2 focus-visible:outline-none"
          />
          <button
            type="button"
            onClick={() => setFiltersOpen((open) => !open)}
            aria-label="Afficher ou masquer les filtres"
            aria-expanded={filtersOpen}
            aria-controls="filters-panel"
            className="relative grid size-10 shrink-0 place-items-center rounded-full text-ink-2 hover:bg-hover"
          >
            <FilterIcon />
            {filterCount > 0 ? (
              <span data-testid="filter-count" className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-brand px-1 text-[10px] leading-4 font-medium text-white">
                {filterCount}
              </span>
            ) : null}
          </button>
        </div>

        {filtersOpen ? (
          <div id="filters-panel" className="space-y-3 border-b border-line px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mr-1 text-sm text-ink-2" id="kind-label">
                Type :
              </span>
              <div role="group" aria-labelledby="kind-label" className="flex flex-wrap gap-2">
                {DOCUMENT_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={params.kind === kind}
                    onClick={() => update({ kind: params.kind === kind ? "" : kind })}
                    className="h-8 rounded-lg border border-line px-3.5 text-sm font-medium text-ink hover:bg-hover aria-pressed:border-brand-soft aria-pressed:bg-brand-soft aria-pressed:text-brand-ink"
                  >
                    {KIND_LABELS[kind]}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
              <div>
                <label htmlFor="filter-uploader" className="mb-1 block text-sm text-ink-2">
                  Ajouté par
                </label>
                <select id="filter-uploader" value={params.uploadedBy} onChange={(event) => update({ uploadedBy: event.target.value })} className="h-10 rounded border border-line bg-white px-2">
                  <option value="">Tout le monde</option>
                  <option value={userId}>Moi</option>
                  {members
                    .filter((member) => member.userId !== userId)
                    .map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.name}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label htmlFor="filter-range" className="mb-1 block text-sm text-ink-2">
                  Période
                </label>
                <select id="filter-range" value={params.range} onChange={(event) => update({ range: event.target.value as RangeKey })} className="h-10 rounded border border-line bg-white px-2">
                  {RANGES.map((range) => (
                    <option key={range.key} value={range.key}>
                      {range.label}
                    </option>
                  ))}
                </select>
              </div>
              {params.range === "custom" ? (
                <>
                  <div>
                    <label htmlFor="filter-from" className="mb-1 block text-sm text-ink-2">
                      Du
                    </label>
                    <input id="filter-from" type="date" value={params.from} max={params.to || undefined} onChange={(event) => update({ from: event.target.value })} className="h-10 rounded border border-line px-2" />
                  </div>
                  <div>
                    <label htmlFor="filter-to" className="mb-1 block text-sm text-ink-2">
                      Au
                    </label>
                    <input id="filter-to" type="date" value={params.to} min={params.from || undefined} onChange={(event) => update({ to: event.target.value })} className="h-10 rounded border border-line px-2" />
                  </div>
                </>
              ) : null}
              {filterCount > 0 ? (
                <Button variant="text" onClick={() => update({ kind: "", uploadedBy: "", range: "all", from: "", to: "" })}>
                  Réinitialiser les filtres
                </Button>
              ) : null}
            </div>
            {customRangeReversed ? (
              <p role="alert" className="text-sm text-bad">
                La date de début doit précéder la date de fin.
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Les fichiers de l&apos;organisation</caption>
            <thead>
              <tr>
                <th scope="col" className={`${TH} w-10 pr-0`}>
                  <input
                    type="checkbox"
                    aria-label="Tout sélectionner sur cette page"
                    checked={allRowsSelected}
                    ref={(element) => {
                      if (element) element.indeterminate = selectionCount > 0 && !allRowsSelected;
                    }}
                    disabled={visibleFolders.length + documents.length === 0}
                    onChange={() => setSelected(allRowsSelected ? EMPTY_SELECTION : new Set([...visibleFolders.map((folder) => `f:${folder.id}`), ...documents.map((item) => `d:${item.id}`)]))}
                    className={CHECKBOX}
                  />
                </th>
                {sortHeader("name", "Nom", "asc", "w-full")}
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Type
                </th>
                {sortHeader("size", "Taille", "desc", "hidden sm:table-cell")}
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Ajouté par
                </th>
                {sortHeader("date", "Date", "desc", "hidden sm:table-cell")}
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {status === "loading" ? (
                <tr className={TR}>
                  <td colSpan={7} className={`${TD} text-ink-2`}>
                    Chargement des fichiers…
                  </td>
                </tr>
              ) : null}
              {status === "error" ? (
                <tr className={TR}>
                  <td colSpan={7} className={TD}>
                    <p role="alert" className="text-bad">
                      {loadError}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setStatus("loading");
                          reload();
                        }}
                      >
                        Réessayer
                      </Button>
                      {openFolderId ? (
                        <Button variant="text" onClick={() => goTo(null)}>
                          Retour à la racine
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ) : null}
              {status === "ready" && documents.length === 0 && visibleFolders.length === 0 ? (
                <tr className={TR}>
                  <td colSpan={7} className={`${TD} py-8 text-center text-ink-2`}>
                    {params.q || filterCount > 0
                      ? "Aucun fichier ne correspond à votre recherche ou à vos filtres."
                      : openFolderId
                        ? "Ce dossier est vide. Glissez-y des fichiers ou utilisez « Importer un fichier »."
                        : "Aucun fichier pour l’instant. Importez-en un avec le bouton ci-dessus."}
                  </td>
                </tr>
              ) : null}
              {status === "ready"
                ? visibleFolders.map((folder) => (
                    <tr
                      key={folder.id}
                      draggable={canManageFolders}
                      onDragStart={(event) => startDrag(event, `f:${folder.id}`)}
                      onDragEnd={endDrag}
                      {...dropProps(folder.id)}
                      className={`${TR} h-[53px] ${selected.has(`f:${folder.id}`) ? "bg-brand-soft/50" : ""} ${drag?.folderIds.includes(folder.id) ? "opacity-50" : ""} ${dropTarget === folder.id ? DROP_HIGHLIGHT : ""}`}
                    >
                      <td className={`${TD} w-10 pr-0`}>
                        <input type="checkbox" aria-label={`Sélectionner le dossier ${folder.name}`} checked={selected.has(`f:${folder.id}`)} onChange={() => toggleSelected(`f:${folder.id}`)} className={CHECKBOX} />
                      </td>
                      <td className={`${TD} max-w-0`}>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => goTo(folder.id)} title={`Ouvrir le dossier ${folder.name}`} className="flex max-w-full min-w-0 items-center gap-3 py-1.5 text-left font-medium text-ink hover:text-brand">
                            <FolderIcon className="shrink-0 text-ink-2" />
                            <span className="min-w-0 truncate">{folder.name}</span>
                          </button>
                          {(folder.shareCount ?? 0) > 0 ? (
                            <span className="shrink-0" title={`Partagé avec ${folder.shareCount} ${folder.shareCount! > 1 ? "personnes" : "personne"}`}>
                              <Badge tone="info">Partagé</Badge>
                            </span>
                          ) : null}
                          {folder.sharedWithMe && role === "MEMBER" ? (
                            <span className="shrink-0">
                              <Badge tone="info">Partagé avec moi</Badge>
                            </span>
                          ) : null}
                        </div>
                        <div className="-ml-3 flex flex-wrap sm:hidden">{folderActions(folder)}</div>
                      </td>
                      <td className={`${TD} hidden md:table-cell`}>
                        <Badge>Dossier</Badge>
                      </td>
                      <td className={`${TD} hidden whitespace-nowrap text-ink-2 sm:table-cell`}>—</td>
                      <td className={`${TD} hidden whitespace-nowrap text-ink-2 lg:table-cell`}>—</td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{formatDate(folder.createdAt)}</td>
                      <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                        <div className="flex items-center justify-end gap-1">{folderActions(folder)}</div>
                      </td>
                    </tr>
                  ))
                : null}
              {status === "ready"
                ? documents.map((item) => (
                    <tr
                      key={item.id}
                      draggable={!globalMode && canModify(item)}
                      onDragStart={(event) => startDrag(event, `d:${item.id}`)}
                      onDragEnd={endDrag}
                      className={`${TR} h-[53px] ${selected.has(`d:${item.id}`) ? "bg-brand-soft/50" : ""} ${drag?.documentIds.includes(item.id) ? "opacity-50" : ""}`}
                    >
                      <td className={`${TD} w-10 pr-0`}>
                        <input type="checkbox" aria-label={`Sélectionner ${item.name}`} checked={selected.has(`d:${item.id}`)} onChange={() => toggleSelected(`d:${item.id}`)} className={CHECKBOX} />
                      </td>
                      <td className={`${TD} max-w-0`}>
                        <div className="flex items-center gap-2">
                          <button type="button" onClick={() => void download(item)} disabled={busyId === item.id} className={`${LINK} min-w-0 py-1.5 text-left disabled:opacity-50`} title={`${item.name} : cliquer pour télécharger`}>
                            <FileName name={item.name} />
                          </button>
                          {item.createdBy?.id !== userId && role === "MEMBER" ? (
                            <span className="shrink-0">
                              <Badge tone="info">Partagé avec moi</Badge>
                            </span>
                          ) : null}
                          {/* Qui le voit : seulement pour ceux qui gèrent ce fichier (le serveur ne donne le nombre qu'à eux). */}
                          {item.shareCount !== undefined ? (
                            item.shareCount > 0 ? (
                              <span className="shrink-0" title={`Partagé avec ${item.shareCount} ${item.shareCount > 1 ? "personnes" : "personne"}`}>
                                <Badge tone="info">Partagé · {item.shareCount}</Badge>
                              </span>
                            ) : item.folderId && sharedFolderIds.has(item.folderId) ? (
                              <span className="shrink-0" title="Ce fichier est dans un dossier partagé : les personnes avec qui il l'est le voient">
                                <Badge tone="info">Dossier partagé</Badge>
                              </span>
                            ) : (
                              <span className="shrink-0" title="Seuls l'auteur et les administrateurs de l'organisation le voient">
                                <Badge>Privé</Badge>
                              </span>
                            )
                          ) : null}
                        </div>
                        {/* Sur téléphone, la taille, la date et les actions passent sous le nom : le tableau ne défile pas de côté. */}
                        <div className="mt-0.5 text-xs text-ink-2 sm:hidden">
                          {formatBytes(item.sizeBytes)} · {formatDate(item.createdAt)}
                        </div>
                        <div className="-ml-3 flex flex-wrap sm:hidden">{rowActions(item)}</div>
                      </td>
                      <td className={`${TD} hidden md:table-cell`}>
                        <Badge>{KIND_LABELS[kindOf(item.contentType, item.name)]}</Badge>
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

        <Pagination meta={meta} idPrefix="files" onPage={(page) => update({ page })} onPageSize={(pageSize) => update({ pageSize })} />
      </Card>

      {renaming ? (
        <RenameDialog
          item={renaming}
          onClose={() => setRenaming(null)}
          onRename={async (name) => {
            const { data } = await api<{ document: DocumentItem }>(`${base}/documents/${renaming.id}`, { method: "PATCH", body: { name } });
            setDocuments((current) => current.map((item) => (item.id === data.document.id ? data.document : item)));
            setRenaming(null);
            reload(); // le tri par nom peut changer l'ordre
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
            reload(); // complète la page si elle s'est vidée
          }}
        />
      ) : null}

      {sharing ? (
        <ShareDialog
          organizationId={organizationId}
          item={sharing}
          members={members}
          currentUserId={userId}
          onClose={() => setSharing(null)}
          onShareOutside={canManageFolders ? () => { setSharingOutside({ kind: "document", id: sharing.id, name: sharing.name }); setSharing(null); } : undefined}
        />
      ) : null}

      {creatingFolder ? (
        <NewFolderDialog
          parentName={!globalMode && openFolderId ? folderName(openFolderId) : null}
          onClose={() => setCreatingFolder(false)}
          onCreate={async (name) => {
            await api(`${base}/folders`, { method: "POST", body: { name, parentId: globalMode ? null : openFolderId } });
            setCreatingFolder(false);
            setNotice(`Dossier « ${name} » créé.`);
            reload();
          }}
        />
      ) : null}

      {renamingFolder ? (
        <RenameFolderDialog
          folder={renamingFolder}
          onClose={() => setRenamingFolder(null)}
          onRename={async (name) => {
            await api(`${base}/folders/${renamingFolder.id}`, { method: "PATCH", body: { name } });
            setRenamingFolder(null);
            setNotice(`Dossier renommé en « ${name} ».`);
            reload();
          }}
        />
      ) : null}

      {sharingFolder ? (
        <ShareDialog
          organizationId={organizationId}
          item={sharingFolder}
          kind="folder"
          members={members}
          currentUserId={userId}
          onClose={() => { setSharingFolder(null); reload(); }}
          onShareOutside={canManageFolders ? () => { setSharingOutside({ kind: "folder", id: sharingFolder.id, name: sharingFolder.name }); setSharingFolder(null); } : undefined}
        />
      ) : null}

      {sharingOutside ? <ExternalShareDialog organizationId={organizationId} item={sharingOutside} kind={sharingOutside.kind} ownSlug={organizationSlug} onClose={() => setSharingOutside(null)} /> : null}

      {pendingFiles ? (
        <UploadDialog
          files={pendingFiles}
          destination={folderScope && folderScope !== "root" ? folderName(folderScope) : null}
          destinationShared={!!folderScope && folderScope !== "root" && sharedFolderIds.has(folderScope)}
          members={members}
          currentUserId={userId}
          onClose={() => setPendingFiles(null)}
          onConfirm={(share) => {
            const files = pendingFiles;
            setPendingFiles(null);
            startUploads(files, share);
          }}
        />
      ) : null}

      {pendingDrop ? (
        <SharedDropDialog
          target={folderName(pendingDrop.target)}
          documents={pendingDrop.documentIds.length}
          folders={pendingDrop.folderIds.length}
          onClose={() => setPendingDrop(null)}
          onConfirm={async () => {
            await transferItems("move", pendingDrop.documentIds, pendingDrop.folderIds, pendingDrop.target);
            setPendingDrop(null);
          }}
        />
      ) : null}

      {transfer ? <TransferDialog mode={transfer} folders={folders} shared={sharedFolderIds} blocked={withDescendants(folders, selectedFolders.map((folder) => folder.id))} count={selectionCount} onClose={() => setTransfer(null)} onConfirm={(target) => runTransfer(transfer, target)} /> : null}

      {deletingSelection ? (
        <DeleteSelectionDialog
          documents={selectedDocuments.length}
          folders={selectedFolders.length}
          bytes={selectedDocuments.reduce((sum, item) => sum + item.sizeBytes, 0)}
          onClose={() => setDeletingSelection(false)}
          onDelete={runDelete}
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
