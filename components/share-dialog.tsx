"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";

import { ApiError, api, formatBytes, formatDate, initialsOf, roleLabel, type MemberItem, type ShareItem } from "@/lib/api";

import { FileName } from "./file-name";
import { DescriptionIcon, FolderIcon } from "./icons";
import { Modal } from "./modal";
import { Avatar, Button } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const MESSAGE_MAX = 300;
const SEARCH_FROM = 5; // la recherche n'apparaît qu'à partir de ce nombre de personnes proposées

/** Sans accents ni majuscules : « Éloïse » se trouve en tapant « eloi ». */
const plain = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/**
 * Partager un document, ou un DOSSIER entier (kind: "folder"), avec un ou plusieurs membres de l'organisation. On coche les personnes (la liste vient de l'API : seuls les membres
 * de l'organisation sont proposés), on peut ajouter un mot, et chaque personne reçoit une notification dans l'application. Dessous, ceux qui
 * ont déjà accès, avec un bouton pour retirer l'accès. Le serveur refuse tout destinataire qui n'est pas membre : cet écran ne fait que
 * proposer ce qui sera accepté.
 */
export function ShareDialog({
  organizationId,
  item,
  kind = "document",
  members,
  currentUserId,
  onClose,
  onShareOutside,
}: Readonly<{
  organizationId: string;
  item: { id: string; name: string; sizeBytes?: number };
  kind?: "document" | "folder";
  members: MemberItem[];
  currentUserId: string;
  onClose: () => void;
  /** Présent seulement pour ceux qui peuvent partager avec une autre organisation : ouvre le dialogue dédié. */
  onShareOutside?: () => void;
}>) {
  const isFolder = kind === "folder";
  const noun = isFolder ? "dossier" : "fichier";
  const base = `/organizations/${organizationId}/${isFolder ? "folders" : "documents"}/${item.id}/shares`;
  const [shares, setShares] = useState<ShareItem[] | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const deferredFilter = useDeferredValue(filter); // la frappe reste fluide même avec des centaines de membres

  useEffect(() => {
    let alive = true;
    api<{ shares: ShareItem[] }>(base)
      .then(({ data }) => alive && setShares(data.shares))
      .catch((caught: unknown) => {
        if (!alive) return;
        setShares([]);
        setError(caught instanceof ApiError ? caught.message : "Impossible de lire les partages.");
      });
    return () => {
      alive = false;
    };
  }, [base, reloadKey]);

  // Les personnes à qui on peut encore partager : tous les membres sauf soi et ceux qui ont déjà accès, par ordre alphabétique.
  const candidates = useMemo(() => {
    const already = new Set((shares ?? []).map((share) => share.recipient.id));
    return members.filter((member) => member.userId !== currentUserId && !already.has(member.userId)).sort((a, b) => a.name.localeCompare(b.name, "fr"));
  }, [members, shares, currentUserId]);
  const visible = useMemo(() => {
    const needle = plain(deferredFilter.trim());
    return needle ? candidates.filter((member) => plain(member.name).includes(needle) || (member.email !== null && plain(member.email).includes(needle))) : candidates;
  }, [candidates, deferredFilter]);
  const chosen = useMemo(() => candidates.filter((member) => selected.has(member.userId)), [candidates, selected]);
  const selectedVisible = visible.filter((member) => selected.has(member.userId)).length;
  const allVisibleSelected = visible.length > 0 && selectedVisible === visible.length;

  function toggle(userId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  /** Coche (ou décoche) toutes les personnes que la recherche laisse voir. */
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

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (chosen.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const text = message.trim();
      const { meta } = await api<{ shares: ShareItem[] }>(base, { method: "POST", body: { recipientIds: chosen.map((member) => member.userId), ...(text ? { message: text } : {}) } });
      const created = Number(meta["created"] ?? chosen.length);
      setNotice(created > 1 ? `${isFolder ? "Dossier partagé" : "Fichier partagé"} avec ${created} personnes. Elles ont été notifiées.` : `${isFolder ? "Dossier partagé" : "Fichier partagé"}. La personne a été notifiée.`);
      setSelected(new Set());
      setMessage("");
      setFilter("");
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : `Impossible de partager ce ${noun}.`);
    } finally {
      setBusy(false);
    }
  }

  async function remove(share: ShareItem) {
    if (removingId) return;
    setRemovingId(share.id);
    setError(null);
    setNotice(null);
    try {
      await api(`${base}/${share.id}`, { method: "DELETE" });
      setNotice(`${share.recipient.name} n'a plus accès à ce ${noun}.`);
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible de retirer l'accès.");
    } finally {
      setRemovingId(null);
    }
  }

  const sharedCount = shares?.length ?? 0;

  return (
    <Modal title={`Partager le ${noun}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {/* Le fichier : nom sur une ligne (« … » au milieu, extension visible), taille, et avec qui il est déjà partagé. */}
        <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded bg-brand-soft text-brand">
            {isFolder ? <FolderIcon /> : <DescriptionIcon />}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-medium text-ink">
              <FileName name={item.name} />
            </p>
            <p className="text-xs text-ink-2">
              {isFolder ? "Dossier" : formatBytes(item.sizeBytes ?? 0)}
              {shares ? ` · ${sharedCount === 0 ? (isFolder ? "pas encore partagé" : "privé, vous seul y avez accès") : `partagé avec ${sharedCount} ${sharedCount > 1 ? "personnes" : "personne"}`}` : ""}
            </p>
          </div>
        </div>
        <p className="text-ink-2">
          {isFolder
            ? "Les personnes choisies verront et pourront télécharger tout le contenu de ce dossier, sous-dossiers compris, y compris les fichiers qu'on y ajoutera plus tard. Chacune reçoit une notification."
            : "Les personnes choisies pourront le voir et le télécharger. Chacune reçoit une notification."}
        </p>

        <div aria-live="polite" className="space-y-2 empty:hidden">
          {error ? (
            <p role="alert" className={ALERT}>
              {error}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className={NOTICE}>
              {notice}
            </p>
          ) : null}
        </div>

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">Partager avec</legend>
          {shares === null ? (
            <ul aria-hidden="true" className="divide-y divide-line rounded border border-line">
              {[0, 1, 2].map((row) => (
                <li key={row} className="flex items-center gap-3 px-3 py-2.5">
                  <span className="size-[18px] animate-pulse rounded bg-hover" />
                  <span className="size-8 animate-pulse rounded-full bg-hover" />
                  <span className="h-3 w-40 animate-pulse rounded bg-hover" />
                </li>
              ))}
            </ul>
          ) : candidates.length === 0 ? (
            <p className="text-ink-2">
              {members.length <= 1 ? "Vous êtes seul dans cette organisation : invitez d'abord quelqu'un pour pouvoir partager." : `Ce ${noun} est déjà partagé avec tous les membres de l'organisation.`}
            </p>
          ) : (
            <>
              {candidates.length > SEARCH_FROM ? (
                <input
                  type="search"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.preventDefault(); // Entrée ne valide pas le partage depuis la recherche
                  }}
                  placeholder="Rechercher par nom ou e-mail"
                  aria-label="Rechercher une personne"
                  className="mb-2 h-10 w-full rounded border border-line px-3 text-sm placeholder:text-ink-2"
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
                    {deferredFilter.trim() ? `Tout sélectionner (${visible.length} résultats)` : `Tout sélectionner (${visible.length})`}
                  </label>
                ) : null}
                <ul className="max-h-52 divide-y divide-line overflow-y-auto">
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
                        {member.email ? <span className="shrink-0 text-xs text-ink-2">{roleLabel(member.role)}</span> : null}
                      </label>
                    </li>
                  ))}
                  {visible.length === 0 ? <li className="px-3 py-3 text-ink-2">Personne ne correspond à « {deferredFilter.trim()} ».</li> : null}
                </ul>
              </div>
            </>
          )}
        </fieldset>

        {candidates.length > 0 ? (
          <div>
            <div className="mb-1.5 flex items-baseline justify-between gap-3">
              <label htmlFor="share-message" className="text-sm font-medium text-ink">
                Message (facultatif)
              </label>
              <span className={`text-xs ${message.length >= MESSAGE_MAX ? "text-warn" : "text-ink-2"}`} aria-hidden="true">
                {message.length}/{MESSAGE_MAX}
              </span>
            </div>
            <textarea
              id="share-message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              maxLength={MESSAGE_MAX}
              rows={2}
              placeholder="Un mot pour la personne"
              className="w-full resize-none rounded border border-line px-3 py-2 text-sm placeholder:text-ink-2"
            />
          </div>
        ) : null}

        {shares && shares.length > 0 ? (
          <div>
            <h3 className="mb-1.5 text-sm font-medium text-ink">Ont déjà accès ({shares.length})</h3>
            <ul className="max-h-40 divide-y divide-line overflow-y-auto rounded border border-line">
              {shares.map((share) => (
                <li key={share.id} className="flex items-center gap-3 px-3 py-2">
                  <Avatar initials={initialsOf(share.recipient.name)} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-ink" title={share.recipient.name}>
                      {share.recipient.name}
                    </p>
                    <p className="text-xs text-ink-2">Depuis le {formatDate(share.createdAt)}</p>
                  </div>
                  <Button variant="text" disabled={removingId !== null} onClick={() => void remove(share)} aria-label={`Retirer l'accès de ${share.recipient.name}`}>
                    {removingId === share.id ? "Retrait…" : "Retirer"}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {onShareOutside ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2.5">
            <p className="min-w-0 flex-1 text-sm text-ink-2">Partager avec une autre organisation ? Elle doit accepter, en lecture seule, pour une durée limitée.</p>
            <Button variant="secondary" onClick={onShareOutside}>
              Autre organisation…
            </Button>
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2">
          {chosen.length > 0 ? <span className="mr-auto text-sm text-ink-2">{chosen.length > 1 ? `${chosen.length} personnes choisies` : "1 personne choisie"}</span> : null}
          <Button variant="text" onClick={onClose}>
            Fermer
          </Button>
          {candidates.length > 0 ? (
            <Button type="submit" disabled={busy || chosen.length === 0}>
              {busy ? "Partage…" : chosen.length > 1 ? `Partager avec ${chosen.length} personnes` : "Partager"}
            </Button>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}
