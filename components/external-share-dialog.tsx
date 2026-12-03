"use client";

import Link from "next/link";
import { useState } from "react";

import { ApiError, EXTERNAL_DURATIONS, api, type ExternalShareItem } from "@/lib/api";

import { FileName } from "./file-name";
import { DescriptionIcon, FolderIcon } from "./icons";
import { Modal } from "./modal";
import { Button, inputClass } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const MESSAGE_MAX = 300;

/**
 * Proposer un dossier ou un fichier à UNE AUTRE organisation. On saisit l'identifiant de l'organisation destinataire (qu'elle communique
 * elle-même : il est affiché sur sa page « Partages externes »), une durée de 1 à 90 jours (obligatoire), et un mot. Rien n'est ouvert
 * tant que les administrateurs de l'autre organisation n'ont pas accepté ; l'accès est en lecture seule et prend fin tout seul. Le serveur
 * refuse tout le reste : cet écran ne fait que proposer ce qui sera accepté.
 */
export function ExternalShareDialog({
  organizationId,
  item,
  kind,
  ownSlug,
  onClose,
}: Readonly<{
  organizationId: string;
  item: { id: string; name: string };
  kind: "document" | "folder";
  ownSlug: string;
  onClose: () => void;
}>) {
  const isFolder = kind === "folder";
  const [recipient, setRecipient] = useState("");
  const [days, setDays] = useState(30);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<{ share: ExternalShareItem; alreadySent: boolean } | null>(null);
  const slug = recipient.trim().toLowerCase();
  const sameAsOwn = slug !== "" && slug === ownSlug;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !slug || sameAsOwn) return;
    setBusy(true);
    setError(null);
    try {
      const text = message.trim();
      const { data, meta } = await api<{ share: ExternalShareItem }>(`/organizations/${organizationId}/${isFolder ? "folders" : "documents"}/${item.id}/external-shares`, {
        method: "POST",
        body: { recipientSlug: slug, expiresInDays: days, ...(text ? { message: text } : {}) },
      });
      setSent({ share: data.share, alreadySent: meta["created"] === false });
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible d'envoyer la proposition.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Partager le ${isFolder ? "dossier" : "fichier"} avec une autre organisation`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5">
          <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded bg-brand-soft text-brand">
            {isFolder ? <FolderIcon /> : <DescriptionIcon />}
          </span>
          <p className="min-w-0 flex-1 font-medium text-ink">
            <FileName name={item.name} />
          </p>
        </div>

        {sent ? (
          <div className="space-y-3">
            <p role="status" className={NOTICE}>
              {sent.alreadySent ? "Une proposition est déjà en cours pour cette organisation : rien n'a été renvoyé." : "Proposition envoyée. Les administrateurs de l'autre organisation ont été notifiés."}
            </p>
            <p className="text-ink-2">
              L&apos;accès s&apos;ouvrira seulement s&apos;ils acceptent, en lecture seule, et prendra fin le{" "}
              <strong className="font-medium text-ink">{new Date(sent.share.expiresAt).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })}</strong>. Vous pouvez le retirer à tout moment depuis{" "}
              <Link href="/external" className="text-brand underline underline-offset-2">
                Partages externes
              </Link>
              .
            </p>
            <div className="flex justify-end">
              <Button onClick={onClose}>Fermer</Button>
            </div>
          </div>
        ) : (
          <>
            <ul className="list-disc space-y-1 pl-5 text-ink-2">
              <li>Aucun accès n&apos;est ouvert tant que les administrateurs de l&apos;autre organisation n&apos;ont pas accepté.</li>
              <li>{isFolder ? "Ils voient et téléchargent tout le contenu du dossier, y compris ce qu'on y ajoutera, sans pouvoir rien modifier." : "Ils peuvent voir et télécharger ce fichier, sans pouvoir le modifier."}</li>
              <li>Le partage prend fin à la date choisie (90 jours au plus). Vous pouvez le retirer tout de suite, à tout moment.</li>
            </ul>

            {error ? (
              <p role="alert" className={ALERT}>
                {error}
              </p>
            ) : null}

            <div>
              <label htmlFor="external-recipient" className="mb-1.5 block text-sm font-medium text-ink">
                Identifiant de l&apos;organisation destinataire
              </label>
              <input
                id="external-recipient"
                value={recipient}
                onChange={(event) => setRecipient(event.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={80}
                required
                aria-describedby="external-recipient-help"
                placeholder="par exemple : cabinet-martin"
                className={`${inputClass} w-full`}
              />
              <p id="external-recipient-help" className={`mt-1 text-xs ${sameAsOwn ? "text-bad" : "text-ink-2"}`}>
                {sameAsOwn ? "C'est l'identifiant de votre propre organisation." : "L'autre organisation le trouve sur sa page « Partages externes »."}
              </p>
            </div>

            <div>
              <label htmlFor="external-days" className="mb-1.5 block text-sm font-medium text-ink">
                Durée du partage
              </label>
              <select id="external-days" value={days} onChange={(event) => setDays(Number(event.target.value))} className={`${inputClass} w-full`}>
                {EXTERNAL_DURATIONS.map((duration) => (
                  <option key={duration.days} value={duration.days}>
                    {duration.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <label htmlFor="external-message" className="text-sm font-medium text-ink">
                  Message (facultatif)
                </label>
                <span className={`text-xs ${message.length >= MESSAGE_MAX ? "text-warn" : "text-ink-2"}`} aria-hidden="true">
                  {message.length}/{MESSAGE_MAX}
                </span>
              </div>
              <textarea
                id="external-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={MESSAGE_MAX}
                rows={2}
                placeholder="Un mot pour les administrateurs de l'autre organisation"
                className="w-full resize-none rounded border border-line px-3 py-2 text-sm placeholder:text-ink-2"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <Button variant="text" onClick={onClose}>
                Annuler
              </Button>
              <Button type="submit" disabled={busy || !slug || sameAsOwn}>
                {busy ? "Envoi…" : "Envoyer la proposition"}
              </Button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
