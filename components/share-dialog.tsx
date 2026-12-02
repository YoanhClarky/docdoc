"use client";

import { useEffect, useState } from "react";

import { ApiError, api, formatDate, type DocumentItem, type MemberItem, type ShareItem } from "@/lib/api";

import { Modal } from "./modal";
import { Button } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";

/**
 * Partager un document avec un ou plusieurs membres de l'organisation. On coche les personnes (la liste vient de l'API : seuls
 * les membres de l'organisation sont proposés), on peut ajouter un mot, et chaque personne reçoit une notification dans l'application.
 * Dessous, la liste de ceux qui ont déjà accès, avec un bouton pour retirer l'accès. Le serveur refuse tout destinataire qui n'est pas
 * membre : cet écran ne fait que proposer ce qui sera accepté.
 */
export function ShareDialog({
  organizationId,
  item,
  members,
  currentUserId,
  onClose,
}: {
  organizationId: string;
  item: DocumentItem;
  members: MemberItem[];
  currentUserId: string;
  onClose: () => void;
}) {
  const base = `/organizations/${organizationId}/documents/${item.id}/shares`;
  const [shares, setShares] = useState<ShareItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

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

  const alreadyShared = new Set((shares ?? []).map((share) => share.recipient.id));
  const candidates = members.filter((member) => member.userId !== currentUserId && !alreadyShared.has(member.userId));
  const visible = candidates.filter((member) => member.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const chosen = candidates.filter((member) => selected.has(member.userId));

  function toggle(userId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { meta } = await api<{ shares: ShareItem[] }>(base, { method: "POST", body: { recipientIds: chosen.map((member) => member.userId), ...(message.trim() ? { message: message.trim() } : {}) } });
      const created = Number(meta["created"] ?? chosen.length);
      setNotice(created > 1 ? `Document partagé avec ${created} personnes. Elles ont été notifiées.` : "Document partagé. La personne a été notifiée.");
      setSelected(new Set());
      setMessage("");
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible de partager ce document.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(share: ShareItem) {
    setError(null);
    setNotice(null);
    try {
      await api(`${base}/${share.id}`, { method: "DELETE" });
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible de retirer l'accès.");
    }
  }

  return (
    <Modal title="Partager le fichier" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-ink-2">
          « <span className="font-medium break-all text-ink">{item.name}</span> » : les personnes choisies pourront le voir et le télécharger.
        </p>

        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok">
            {notice}
          </p>
        ) : null}

        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-ink">Partager avec</legend>
          {shares === null ? (
            <p className="text-ink-2">Chargement…</p>
          ) : candidates.length === 0 ? (
            <p className="text-ink-2">
              {members.length <= 1 ? "Vous êtes seul dans cette organisation : invitez d'abord quelqu'un pour pouvoir partager." : "Ce fichier est déjà partagé avec tous les membres de l'organisation."}
            </p>
          ) : (
            <>
              {candidates.length > 6 ? (
                <input
                  type="search"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  placeholder="Rechercher une personne"
                  aria-label="Rechercher une personne"
                  className="mb-2 h-9 w-full rounded border border-line px-3 text-sm placeholder:text-ink-2"
                />
              ) : null}
              <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded border border-line">
                {visible.map((member) => (
                  <li key={member.userId}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-hover">
                      <input type="checkbox" checked={selected.has(member.userId)} onChange={() => toggle(member.userId)} className="size-[18px] accent-brand" />
                      <span className="min-w-0 flex-1 truncate">{member.name}</span>
                    </label>
                  </li>
                ))}
                {visible.length === 0 ? <li className="px-3 py-2.5 text-ink-2">Personne ne correspond.</li> : null}
              </ul>
            </>
          )}
        </fieldset>

        {candidates.length > 0 ? (
          <div>
            <label htmlFor="share-message" className="mb-1.5 block text-sm font-medium text-ink">
              Message (facultatif)
            </label>
            <textarea
              id="share-message"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              maxLength={300}
              rows={2}
              placeholder="Un mot pour la personne"
              className="w-full rounded border border-line px-3 py-2 text-sm placeholder:text-ink-2"
            />
          </div>
        ) : null}

        {shares && shares.length > 0 ? (
          <div>
            <h3 className="mb-1.5 text-sm font-medium text-ink">Ont déjà accès</h3>
            <ul className="divide-y divide-line rounded border border-line">
              {shares.map((share) => (
                <li key={share.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate">{share.recipient.name}</p>
                    <p className="text-xs text-ink-2">{formatDate(share.createdAt)}</p>
                  </div>
                  <Button variant="text" onClick={() => void remove(share)} aria-label={`Retirer l'accès de ${share.recipient.name}`}>
                    Retirer
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex justify-end gap-2">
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
