"use client";

import { useDeferredValue, useMemo, useState } from "react";

import { formatBytes, initialsOf, roleLabel, type MemberItem } from "@/lib/api";

import { Modal } from "./modal";
import { Avatar, Button } from "./ui";

const MESSAGE_MAX = 300;
const SEARCH_FROM = 5; // la recherche n'apparaît qu'à partir de ce nombre de personnes proposées
const SHOWN_FILES = 5; // les premiers fichiers listés, les autres sont comptés

/** Sans accents ni majuscules : « Éloïse » se trouve en tapant « eloi ». */
const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/**
 * Avant l'envoi : qui pourra voir ces fichiers ? Par défaut **personne d'autre que vous** (le propriétaire et les administrateurs de l'organisation voient tous
 * les fichiers, c'est dit ici) ; on peut les partager tout de suite avec des membres choisis. Le partage est fait après l'envoi de chaque fichier : s'il échoue, le
 * fichier reste privé (jamais l'inverse). Le serveur applique les mêmes règles que la fenêtre « Partager » : cet écran ne fait que proposer.
 */
export function UploadDialog({
  files,
  destination,
  destinationShared,
  members,
  currentUserId,
  onClose,
  onConfirm,
}: Readonly<{
  files: File[];
  /** Où les fichiers arrivent : le nom du dossier ouvert, ou null pour la racine. */
  destination: string | null;
  /** Le dossier d'arrivée est lui-même partagé : ceux avec qui il l'est verront aussi ces fichiers. */
  destinationShared: boolean;
  members: MemberItem[];
  currentUserId: string;
  onClose: () => void;
  onConfirm: (share: { recipientIds: string[]; message?: string }) => void;
}>) {
  const [shareWithMembers, setShareWithMembers] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState("");
  const deferredFilter = useDeferredValue(filter);

  const candidates = useMemo(() => members.filter((member) => member.userId !== currentUserId).sort((a, b) => a.name.localeCompare(b.name, "fr")), [members, currentUserId]);
  const visible = useMemo(() => {
    const needle = plain(deferredFilter.trim());
    return needle ? candidates.filter((member) => plain(member.name).includes(needle) || (member.email !== null && plain(member.email).includes(needle))) : candidates;
  }, [candidates, deferredFilter]);
  const selectedVisible = visible.filter((member) => selected.has(member.userId)).length;
  const allVisibleSelected = visible.length > 0 && selectedVisible === visible.length;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const blocked = shareWithMembers && selected.size === 0;

  function toggle(userId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelected((current) => {
      const next = new Set(current);
      for (const member of visible) {
        if (allVisibleSelected) next.delete(member.userId);
        else next.add(member.userId);
      }
      return next;
    });
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (blocked) return;
    const text = message.trim();
    onConfirm(shareWithMembers ? { recipientIds: [...selected], ...(text ? { message: text } : {}) } : { recipientIds: [] });
  }

  return (
    <Modal title={files.length > 1 ? `Envoyer ${files.length} fichiers` : "Envoyer le fichier"} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
          <ul className="space-y-0.5 text-sm text-ink">
            {files.slice(0, SHOWN_FILES).map((file, index) => (
              <li key={`${file.name}-${index}`} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-ink-2">{formatBytes(file.size)}</span>
              </li>
            ))}
            {files.length > SHOWN_FILES ? <li className="text-xs text-ink-2">et {files.length - SHOWN_FILES} autre{files.length - SHOWN_FILES > 1 ? "s" : ""}</li> : null}
          </ul>
          <p className="mt-1.5 border-t border-line pt-1.5 text-xs text-ink-2">
            {formatBytes(total)} · dans {destination ? `le dossier « ${destination} »` : "Mes fichiers"}
          </p>
        </div>

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">Qui pourra {files.length > 1 ? "les" : "le"} voir ?</legend>
          <div className="space-y-2">
            <label className="flex cursor-pointer items-start gap-3 rounded border border-line px-3 py-2.5 hover:bg-hover">
              <input type="radio" name="visibility" checked={!shareWithMembers} onChange={() => setShareWithMembers(false)} className="mt-0.5 size-[18px] accent-brand" />
              <span>
                <span className="block font-medium text-ink">Moi seul</span>
                <span className="block text-xs text-ink-2">Privé. Le propriétaire et les administrateurs de l&apos;organisation voient tous les fichiers.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded border border-line px-3 py-2.5 hover:bg-hover">
              <input type="radio" name="visibility" checked={shareWithMembers} onChange={() => setShareWithMembers(true)} className="mt-0.5 size-[18px] accent-brand" />
              <span>
                <span className="block font-medium text-ink">Des membres de l&apos;organisation</span>
                <span className="block text-xs text-ink-2">Ils peuvent voir et télécharger, et sont prévenus.</span>
              </span>
            </label>
          </div>
        </fieldset>

        {destinationShared ? (
          <p data-testid="upload-shared-folder-warning" className="rounded border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
            Ce dossier est partagé : les personnes avec qui il l&apos;est verront aussi {files.length > 1 ? "ces fichiers" : "ce fichier"}.
          </p>
        ) : null}

        {shareWithMembers ? (
          <>
            {candidates.length > SEARCH_FROM ? (
              <input
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.preventDefault(); // Entrée ne valide pas l'envoi depuis la recherche
                }}
                placeholder="Rechercher par nom ou e-mail"
                aria-label="Rechercher une personne"
                className="h-10 w-full rounded border border-line px-3 text-sm placeholder:text-ink-2"
              />
            ) : null}
            <div className="overflow-hidden rounded border border-line">
              {visible.length > 1 ? (
                <label className="flex cursor-pointer items-center gap-3 border-b border-line bg-surface px-3 py-2 text-sm font-medium text-ink">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    ref={(element) => {
                      if (element) element.indeterminate = selectedVisible > 0 && !allVisibleSelected;
                    }}
                    onChange={toggleAllVisible}
                    className="size-[18px] accent-brand"
                  />
                  Tout sélectionner ({visible.length})
                </label>
              ) : null}
              <ul className="max-h-48 divide-y divide-line overflow-y-auto">
                {visible.map((member) => (
                  <li key={member.userId}>
                    <label className={`flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors hover:bg-hover ${selected.has(member.userId) ? "bg-brand-soft/60" : ""}`}>
                      <input type="checkbox" checked={selected.has(member.userId)} onChange={() => toggle(member.userId)} className="size-[18px] shrink-0 accent-brand" />
                      <Avatar initials={initialsOf(member.name)} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-ink" title={member.name}>
                          {member.name}
                        </span>
                        <span className="block truncate text-xs text-ink-2">{member.email ?? roleLabel(member.role)}</span>
                      </span>
                    </label>
                  </li>
                ))}
                {visible.length === 0 ? <li className="px-3 py-3 text-ink-2">Personne ne correspond à « {deferredFilter.trim()} ».</li> : null}
              </ul>
            </div>
            <div>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <label htmlFor="upload-message" className="text-sm font-medium text-ink">
                  Message (facultatif)
                </label>
                <span className={`text-xs ${message.length >= MESSAGE_MAX ? "text-warn" : "text-ink-2"}`} aria-hidden="true">
                  {message.length}/{MESSAGE_MAX}
                </span>
              </div>
              <textarea
                id="upload-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={MESSAGE_MAX}
                rows={2}
                placeholder="Un mot pour les personnes"
                className="w-full resize-none rounded border border-line px-3 py-2 text-sm placeholder:text-ink-2"
              />
            </div>
          </>
        ) : null}

        <div className="flex items-center justify-end gap-2">
          {shareWithMembers && selected.size > 0 ? <span className="mr-auto text-sm text-ink-2">{selected.size > 1 ? `${selected.size} personnes choisies` : "1 personne choisie"}</span> : null}
          {blocked ? <span className="mr-auto text-sm text-ink-2">Choisissez au moins une personne.</span> : null}
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={blocked}>
            {shareWithMembers ? "Envoyer et partager" : "Envoyer"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
