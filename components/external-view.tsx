"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError, KIND_LABELS, api, formatBytes, formatDate, formatDay, kindOf, type ExternalContent } from "@/lib/api";
import { useExternalViewParam } from "@/lib/use-external-view-param";

import { FileName } from "./file-name";
import { FolderIcon } from "./icons";
import { useSession } from "./session-provider";
import { LINK, TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Button, ButtonLink, Card } from "./ui";

const SECTION = "px-4 py-6 sm:px-6 lg:px-12 lg:py-8";
const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";

/**
 * Ce qu'une autre organisation partage avec la nôtre : on parcourt ses dossiers et on télécharge ses fichiers, en lecture seule. Le partage
 * (et le dossier ouvert) sont tenus dans l'adresse. Le serveur revérifie tout à chaque affichage et à chaque téléchargement : si le partage a pris
 * fin (retiré, expiré, organisation suspendue...) on le dit simplement, sans rien révéler de plus.
 */
export function ExternalView() {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={SECTION}>{session.message}</div>;
  if (!session.organization) return <div className={`${SECTION} text-ink-2`}>Vous n&apos;avez pas encore d&apos;organisation.</div>;
  return <ExternalViewScreen organizationId={session.organization.id} />;
}

function ExternalViewScreen({ organizationId }: Readonly<{ organizationId: string }>) {
  const { shareId, folderId, open } = useExternalViewParam();
  const [state, setState] = useState<{ key: string; content: ExternalContent | null; error: string | null }>({ key: "", content: null, error: null });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const key = shareId ? `${shareId}|${folderId ?? ""}` : "";

  useEffect(() => {
    if (!shareId) return;
    let alive = true;
    const query = folderId ? `?folderId=${folderId}` : "";
    api<{ content: ExternalContent }>(`/organizations/${organizationId}/external-shares/${shareId}/content${query}`)
      .then(({ data }) => alive && setState({ key, content: data.content, error: null }))
      .catch((caught: unknown) => alive && setState({ key, content: null, error: caught instanceof ApiError ? (caught.status === 404 ? "Ce partage n'est plus disponible : il a pris fin, n'a pas été accepté, ou vous n'y avez pas accès." : caught.message) : "Impossible de charger ce partage." }));
    return () => {
      alive = false;
    };
  }, [organizationId, shareId, folderId, key]);

  async function download(documentId: string) {
    if (!shareId) return;
    setBusyId(documentId);
    setActionError(null);
    try {
      const { data } = await api<{ download: { url: string; filename: string } }>(`/organizations/${organizationId}/external-shares/${shareId}/documents/${documentId}/download`);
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

  if (!shareId) {
    return (
      <div className={SECTION}>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Partage d&apos;une autre organisation</h2>
        <p className="mt-2 text-ink-2">Aucun partage n&apos;est choisi. Retrouvez ceux qui vous sont ouverts dans « Partagés avec moi ».</p>
        <ButtonLink href="/shared" variant="secondary" className="mt-4">
          Partagés avec moi
        </ButtonLink>
      </div>
    );
  }

  const loading = state.key !== key;
  const { content, error } = loading ? { content: null, error: null } : state;

  if (error) {
    return (
      <div className={SECTION}>
        <p role="alert" className={ALERT}>
          {error}
        </p>
        <ButtonLink href="/shared" variant="secondary" className="mt-4">
          Retour à « Partagés avec moi »
        </ButtonLink>
      </div>
    );
  }
  if (!content) return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;

  const isFolder = content.share.resource.type === "folder";
  const empty = content.folders.length === 0 && content.documents.length === 0;

  return (
    <div className={`${SECTION} space-y-4`}>
      <div>
        <nav aria-label="Chemin" className="flex flex-wrap items-center gap-x-1 text-sm text-ink-2">
          <Link href="/shared" className="rounded hover:text-brand hover:underline">
            Partagés avec moi
          </Link>
          <span aria-hidden="true">/</span>
          <span>{content.share.ownerName}</span>
          {content.path.map((entry, index) => (
            <span key={entry.id} className="inline-flex items-center gap-1">
              <span aria-hidden="true">/</span>
              {index === content.path.length - 1 ? (
                <span aria-current="page" className="font-medium text-ink">
                  {entry.name}
                </span>
              ) : (
                <button type="button" onClick={() => open(shareId, index === 0 ? null : entry.id)} className="rounded hover:text-brand hover:underline">
                  {entry.name}
                </button>
              )}
            </span>
          ))}
        </nav>
        <h2 className="mt-2 text-[22px] leading-7 font-normal break-words text-ink">{isFolder ? (content.path[content.path.length - 1]?.name ?? content.share.resource.name) : content.share.resource.name}</h2>
        <p className="mt-1 text-ink-2">
          Partagé par <strong className="font-medium text-ink">{content.share.ownerName}</strong> · lecture seule · jusqu&apos;au {formatDay(content.share.expiresAt)}
        </p>
      </div>

      {actionError ? (
        <p role="alert" className={ALERT}>
          {actionError}
        </p>
      ) : null}

      <Card>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Contenu du partage</caption>
            <thead>
              <tr>
                <th scope="col" className={`${TH} w-full`}>
                  Nom
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Type
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Taille
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Ajouté le
                </th>
                <th scope="col" className="w-px px-4 py-3.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {empty ? (
                <tr className={TR}>
                  <td colSpan={5} className="px-4 py-10 text-center text-ink-2">
                    {isFolder ? "Ce dossier est vide." : "Ce fichier n'est plus disponible."}
                  </td>
                </tr>
              ) : null}
              {content.folders.map((folder) => (
                <tr key={folder.id} className={TR}>
                  <td className={`${TD} max-w-0`} colSpan={4}>
                    <button type="button" onClick={() => open(shareId, folder.id)} className={`${LINK} flex max-w-full items-center gap-3 py-1.5 text-left`} title={`Ouvrir le dossier ${folder.name}`}>
                      <FolderIcon className="shrink-0 text-ink-2" />
                      <span className="min-w-0 truncate">{folder.name}</span>
                    </button>
                  </td>
                  <td className={TD} />
                </tr>
              ))}
              {content.documents.map((item) => (
                <tr key={item.id} className={TR}>
                  <td className={`${TD} max-w-0`}>
                    <button type="button" onClick={() => void download(item.id)} disabled={busyId === item.id} className={`${LINK} block max-w-full py-1.5 text-left disabled:opacity-50`} title={`${item.name} : cliquer pour télécharger`}>
                      <FileName name={item.name} />
                    </button>
                    <p className="mt-0.5 text-xs text-ink-2 md:hidden">{formatBytes(item.sizeBytes)}</p>
                  </td>
                  <td className={`${TD} hidden md:table-cell`}>
                    <Badge>{KIND_LABELS[kindOf(item.contentType, item.name)]}</Badge>
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{formatBytes(item.sizeBytes)}</td>
                  <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>{formatDate(item.createdAt)}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <Button variant="text" onClick={() => void download(item.id)} disabled={busyId === item.id} aria-label={`Télécharger ${item.name}`}>
                      Télécharger
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
