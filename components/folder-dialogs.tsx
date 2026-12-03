"use client";

import { useMemo, useState } from "react";

import { ApiError, formatBytes, type FolderItem } from "@/lib/api";

import { FolderIcon } from "./icons";
import { Modal } from "./modal";
import { Button, TextField } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const message = (caught: unknown, fallback: string) => (caught instanceof ApiError ? caught.message : fallback);

/** Un petit formulaire à un champ « nom » : créer ou renommer un dossier. */
function NameDialog({ title, label, initial, submitLabel, busyLabel, fallback, onClose, onSubmit }: Readonly<{ title: string; label: string; initial: string; submitLabel: string; busyLabel: string; fallback: string; onClose: () => void; onSubmit: (name: string) => Promise<void> }>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
          if (name === initial) return onClose();
          setBusy(true);
          setError(null);
          try {
            await onSubmit(name);
          } catch (caught) {
            setError(message(caught, fallback));
            setBusy(false);
          }
        }}
      >
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <TextField id="folder-name" name="name" label={label} defaultValue={initial} maxLength={120} required autoFocus onFocus={(event) => event.currentTarget.select()} />
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? busyLabel : submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewFolderDialog({ parentName, onClose, onCreate }: Readonly<{ parentName: string | null; onClose: () => void; onCreate: (name: string) => Promise<void> }>) {
  return (
    <NameDialog
      title={parentName ? `Nouveau dossier dans « ${parentName} »` : "Nouveau dossier"}
      label="Nom du dossier"
      initial=""
      submitLabel="Créer"
      busyLabel="Création…"
      fallback="Impossible de créer ce dossier."
      onClose={onClose}
      onSubmit={onCreate}
    />
  );
}

export function RenameFolderDialog({ folder, onClose, onRename }: Readonly<{ folder: FolderItem; onClose: () => void; onRename: (name: string) => Promise<void> }>) {
  return <NameDialog title="Renommer le dossier" label="Nom du dossier" initial={folder.name} submitLabel="Enregistrer" busyLabel="Enregistrement…" fallback="Impossible de renommer ce dossier." onClose={onClose} onSubmit={onRename} />;
}

// ------------------------------------------------------------------ déplacer ou copier

interface FlatFolder {
  folder: FolderItem;
  depth: number;
}

/** Les dossiers dans l'ordre de l'arbre (parent puis enfants, par nom), avec leur profondeur, pour les afficher en retrait. */
export function flattenFolders(folders: FolderItem[]): FlatFolder[] {
  const children = new Map<string | null, FolderItem[]>();
  for (const folder of folders) children.set(folder.parentId, [...(children.get(folder.parentId) ?? []), folder]);
  const result: FlatFolder[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const folder of (children.get(parentId) ?? []).toSorted((a, b) => a.name.localeCompare(b.name, "fr"))) {
      result.push({ folder, depth });
      walk(folder.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}

/** Ces dossiers et tous leurs sous-dossiers (identifiants) : on ne peut pas déplacer ou copier un dossier dans lui-même. */
export function withDescendants(folders: FolderItem[], rootIds: Iterable<string>): Set<string> {
  const result = new Set<string>(rootIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && result.has(folder.parentId) && !result.has(folder.id)) {
        result.add(folder.id);
        grew = true;
      }
    }
  }
  return result;
}

/**
 * Choisir le dossier de destination d'un déplacement ou d'une copie : la racine, ou un dossier de l'arbre. Les dossiers choisis et leurs
 * sous-dossiers sont grisés (un dossier ne va pas dans lui-même). Le serveur refuse de toute façon ce qui serait interdit.
 */
export function TransferDialog({ mode, folders, shared, blocked, count, onClose, onConfirm }: Readonly<{ mode: "move" | "copy"; folders: FolderItem[]; /** Les dossiers partagés (directement ou par un dossier qui les contient). */ shared: ReadonlySet<string>; blocked: ReadonlySet<string>; count: number; onClose: () => void; onConfirm: (targetFolderId: string | null) => Promise<void> }>) {
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const flat = useMemo(() => flattenFolders(folders), [folders]);
  const verb = mode === "move" ? "Déplacer" : "Copier";
  const targetName = target ? (folders.find((folder) => folder.id === target)?.name ?? "") : "la racine";

  return (
    <Modal title={`${verb} ${count > 1 ? `${count} éléments` : "1 élément"}`} onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">Choisissez la destination</legend>
          <ul className="max-h-64 overflow-y-auto rounded border border-line">
            <li>
              <label className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-hover ${target === null ? "bg-brand-soft" : ""}`}>
                <input type="radio" name="destination" checked={target === null} onChange={() => setTarget(null)} className="size-[18px] accent-brand" />
                <FolderIcon className="shrink-0 text-ink-2" />
                <span className="font-medium text-ink">Racine (Mes fichiers)</span>
              </label>
            </li>
            {flat.map(({ folder, depth }) => {
              const disabled = blocked.has(folder.id);
              return (
                <li key={folder.id}>
                  <label className={`flex items-center gap-3 py-2.5 pr-3 ${disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-hover"} ${target === folder.id ? "bg-brand-soft" : ""}`} style={{ paddingLeft: `${12 + depth * 20}px` }}>
                    <input type="radio" name="destination" checked={target === folder.id} disabled={disabled} onChange={() => setTarget(folder.id)} className="size-[18px] accent-brand" />
                    <FolderIcon className="shrink-0 text-ink-2" />
                    <span className="min-w-0 flex-1 truncate" title={folder.name}>
                      {folder.name}
                    </span>
                    {disabled ? <span className="shrink-0 text-xs text-ink-2">non disponible</span> : null}
                  </label>
                </li>
              );
            })}
          </ul>
          {target !== null && shared.has(target) ? (
            <p role="status" className="mt-2 rounded border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn" data-testid="shared-target-warning">
              « {targetName} » est un dossier partagé : {mode === "move" ? "les fichiers déplacés" : "les copies"} y seront visibles des personnes avec qui il est partagé.
            </p>
          ) : null}
          {mode === "copy" ? <p className="mt-2 text-xs text-ink-2">La copie occupe de la place dans votre offre, comme un nouveau fichier. Les partages ne sont pas copiés.</p> : null}
        </fieldset>
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm(target);
              } catch (caught) {
                setError(message(caught, `${verb === "Copier" ? "La copie" : "Le déplacement"} a échoué.`));
                setBusy(false);
              }
            }}
          >
            {busy ? (mode === "move" ? "Déplacement…" : "Copie…") : `${verb} vers ${target ? `« ${targetName} »` : targetName}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ supprimer la sélection

export function DeleteSelectionDialog({ documents, folders, bytes, onClose, onDelete }: Readonly<{ documents: number; folders: number; bytes: number; onClose: () => void; onDelete: () => Promise<void> }>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parts = [folders > 0 ? `${folders} ${folders > 1 ? "dossiers" : "dossier"}` : "", documents > 0 ? `${documents} ${documents > 1 ? "fichiers" : "fichier"}` : ""].filter(Boolean);
  return (
    <Modal title="Supprimer la sélection ?" onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <p>
          <span className="font-medium">{parts.join(" et ")}</span> {documents + folders > 1 ? "seront supprimés" : "sera supprimé"}
          {bytes > 0 ? ` (${formatBytes(bytes)} libérés)` : ""}.
        </p>
        {folders > 0 ? <p className="rounded border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">Un dossier est supprimé avec tout son contenu : ses sous-dossiers et tous les fichiers qu&apos;il contient, même ceux envoyés par d&apos;autres membres.</p> : null}
        <p className="text-sm text-ink-2">La place est libérée tout de suite. Les fichiers restent récupérables par le support pendant une courte période.</p>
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
                setError(message(caught, "La suppression a échoué."));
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

// ------------------------------------------------------------------ déposer dans un dossier partagé

/**
 * Ce qu'on glisse dans un dossier PARTAGÉ devient visible des personnes avec qui il est partagé : on le dit et on demande confirmation avant de déplacer
 * (la boîte « Déplacer » donne le même avertissement ; ici il n'y a pas de boîte, le geste est direct).
 */
export function SharedDropDialog({ target, documents, folders, onClose, onConfirm }: Readonly<{ target: string; documents: number; folders: number; onClose: () => void; onConfirm: () => Promise<void> }>) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const parts = [folders > 0 ? `${folders} ${folders > 1 ? "dossiers" : "dossier"}` : "", documents > 0 ? `${documents} ${documents > 1 ? "fichiers" : "fichier"}` : ""].filter(Boolean);
  return (
    <Modal title="Déplacer dans un dossier partagé ?" onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <p>
          <span className="font-medium">{parts.join(" et ")}</span> {documents + folders > 1 ? "seront déplacés" : "sera déplacé"} dans « {target} ».
        </p>
        <p data-testid="shared-drop-warning" className="rounded border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
          « {target} » est un dossier partagé : ce que vous y déplacez devient visible des personnes avec qui il est partagé.
        </p>
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm();
              } catch (caught) {
                setError(message(caught, "Le déplacement a échoué."));
                setBusy(false);
              }
            }}
          >
            {busy ? "Déplacement…" : "Déplacer"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
