"use client";

import { useEffect, useState } from "react";

import { api, formatBytes, formatDate, type ActivityItem, type MemberItem } from "@/lib/api";

import { useAdminList } from "./admin/use-admin-list";
import { Pagination } from "./pagination";
import { useSession } from "./session-provider";
import { TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Card } from "./ui";

const SECTION = "px-4 py-6 sm:px-6 lg:px-12 lg:py-8";
const SELECT = "h-12 rounded border border-line bg-white px-3 text-[15px]";

const CATEGORIES = [
  { value: "all", label: "Tout" },
  { value: "files", label: "Fichiers" },
  { value: "folders", label: "Dossiers" },
  { value: "sharing", label: "Partages" },
  { value: "team", label: "Équipe" },
] as const;

const quote = (value: unknown) => `« ${String(value ?? "")} »`;

/** La phrase d'une ligne d'historique, à partir de l'action et de ses détails (jamais une clé S3 ni une adresse signée). */
export function describeActivity(item: ActivityItem): string {
  const m = item.metadata ?? {};
  const name = quote(m["name"]);
  const to = m["to"] ? ` vers ${m["to"] === "racine" ? "la racine" : quote(m["to"])}` : "";
  switch (item.action) {
    case "document.uploaded":
      return `a envoyé ${name}${typeof m["sizeBytes"] === "number" ? ` (${formatBytes(m["sizeBytes"])})` : ""}`;
    case "document.upload_failed":
      return "un envoi n'a pas abouti";
    case "document.downloaded":
      return `a téléchargé ${name}`;
    case "document.zip_downloaded":
      return `a téléchargé une archive ZIP (${m["files"]} ${Number(m["files"]) > 1 ? "fichiers" : "fichier"}${typeof m["bytes"] === "number" ? `, ${formatBytes(m["bytes"])}` : ""})`;
    case "document.renamed":
      return `a renommé ${quote(m["from"])} en ${quote(m["to"])}`;
    case "document.moved":
      return `a déplacé ${name}${to}`;
    case "document.copied":
      return `a copié ${name}`;
    case "document.deleted":
      return `a supprimé ${name}`;
    case "document.archived":
      return `a archivé ${name}`;
    case "document.restored":
      return `a restauré ${name}`;
    case "document.purged":
      return "un fichier supprimé a été effacé définitivement";
    case "document.shared":
      return `a partagé ${name} avec ${m["recipients"] ?? 1} ${Number(m["recipients"] ?? 1) > 1 ? "personnes" : "personne"}`;
    case "document.share_revoked":
      return `a retiré un accès à ${name}`;
    case "folder.shared":
      return `a partagé le dossier ${name} avec ${m["recipients"] ?? 1} ${Number(m["recipients"] ?? 1) > 1 ? "personnes" : "personne"}`;
    case "folder.share_revoked":
      return `a retiré un accès au dossier ${name}`;
    case "external_share.created":
      return `a proposé ${name} à l'organisation ${quote(m["other"])}`;
    case "external_share.accepted":
      return `a accepté le partage de ${name} (organisation ${quote(m["other"])})`;
    case "external_share.rejected":
      return `a refusé le partage de ${name} (organisation ${quote(m["other"])})`;
    case "external_share.revoked":
      return `a mis fin au partage de ${name} (organisation ${quote(m["other"])})`;
    case "external_share.downloaded":
      return `a téléchargé ${name} (partage avec l'organisation ${quote(m["other"])})`;
    case "folder.created":
      return `a créé le dossier ${name}`;
    case "folder.renamed":
      return `a renommé le dossier ${quote(m["from"])} en ${quote(m["to"])}`;
    case "folder.moved":
      return `a déplacé le dossier ${name}${to}`;
    case "folder.copied":
      return `a copié le dossier ${name}`;
    case "folder.deleted":
      return `a supprimé le dossier ${name}`;
    case "member.role_changed":
      return "a changé le rôle d'un membre";
    case "member.removed":
      return "a retiré un membre de l'organisation";
    case "invitation.sent":
    case "invitation.resent":
      return "a invité une personne";
    case "invitation.revoked":
      return "a annulé une invitation";
    case "invitation.accepted":
      return "a rejoint l'organisation";
    case "organization.created":
      return "a créé l'organisation";
    case "organization.updated":
      return "a modifié l'organisation";
    default:
      return item.action;
  }
}

const KIND_BY_PREFIX: Array<[string, string]> = [
  ["external_share.", "Partage externe"],
  ["document.share", "Partage"],
  ["folder.share", "Partage"],
  ["document.", "Fichier"],
  ["folder.", "Dossier"],
];
const kindOf = (action: string) => KIND_BY_PREFIX.find(([prefix]) => action.startsWith(prefix))?.[1] ?? "Équipe";

/**
 * L'historique des opérations de l'organisation : qui a envoyé, téléchargé, renommé, déplacé, copié, partagé ou supprimé quoi, et quand.
 * Réservé au propriétaire et aux administrateurs (permission `activity.read`, vérifiée par le serveur).
 */
export function History() {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={SECTION}>{session.message}</div>;
  const organization = session.organization;
  if (!organization) return <div className={`${SECTION} text-ink-2`}>Vous n&apos;avez pas encore d&apos;organisation : créez-la depuis le tableau de bord.</div>;
  if (organization.role !== "OWNER" && organization.role !== "ADMIN") {
    return (
      <div className={SECTION}>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Historique</h2>
        <p className="mt-2 text-ink-2">L&apos;historique des opérations est réservé au propriétaire et aux administrateurs de l&apos;organisation.</p>
      </div>
    );
  }
  return <HistoryScreen organizationId={organization.id} organizationName={organization.name} />;
}

function HistoryScreen({ organizationId, organizationName }: Readonly<{ organizationId: string; organizationName: string }>) {
  const [params, setParams] = useState({ category: "all", actorId: "", page: 1, pageSize: 25 });
  const [members, setMembers] = useState<MemberItem[]>([]);

  useEffect(() => {
    let alive = true;
    api<{ members: MemberItem[] }>(`/organizations/${organizationId}/members`)
      .then(({ data }) => alive && setMembers(data.members))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [organizationId]);

  const query = new URLSearchParams({ category: params.category, page: String(params.page), pageSize: String(params.pageSize) });
  if (params.actorId) query.set("actorId", params.actorId);
  const { items, meta, loading, error } = useAdminList<ActivityItem>(`/organizations/${organizationId}/activity?${query}`, "activity");

  return (
    <div className={`${SECTION} space-y-6`}>
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Historique</h2>
        <p className="mt-1 max-w-3xl text-ink-2">Les opérations faites dans « {organizationName} » : envois, téléchargements, renommages, déplacements, copies, partages, suppressions et équipe.</p>
      </div>

      <Card aria-labelledby="history-title">
        <div className="flex flex-wrap items-end gap-3 p-4">
          <h2 id="history-title" className="mr-auto text-base font-medium text-ink">
            Opérations
          </h2>
          <div>
            <label htmlFor="history-category" className="mb-1.5 block text-sm font-medium text-ink">
              Type
            </label>
            <select id="history-category" value={params.category} onChange={(event) => setParams({ ...params, category: event.target.value, page: 1 })} className={SELECT}>
              {CATEGORIES.map((category) => (
                <option key={category.value} value={category.value}>
                  {category.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="history-actor" className="mb-1.5 block text-sm font-medium text-ink">
              Personne
            </label>
            <select id="history-actor" value={params.actorId} onChange={(event) => setParams({ ...params, actorId: event.target.value, page: 1 })} className={SELECT}>
              <option value="">Tout le monde</option>
              {members.map((member) => (
                <option key={member.userId} value={member.userId}>
                  {member.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {error ? (
          <p role="alert" className="mx-4 mb-4 rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">
            {error}
          </p>
        ) : null}
        <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
          <table className={TABLE}>
            <caption className="sr-only">L&apos;historique des opérations de l&apos;organisation</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={TH}>
                  Date
                </th>
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  Type
                </th>
                <th scope="col" className={`${TH} w-full`}>
                  Opération
                </th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 && !loading ? (
                <tr className={TR}>
                  <td colSpan={3} className={`${TD} py-8 text-center text-ink-2`}>
                    Aucune opération ne correspond.
                  </td>
                </tr>
              ) : null}
              {items.map((item) => (
                <tr key={item.id} className={TR}>
                  <td className={`${TD} whitespace-nowrap`}>{formatDate(item.createdAt)}</td>
                  <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>
                    <Badge tone="info">{kindOf(item.action)}</Badge>
                  </td>
                  <td className={`${TD} max-w-0 break-words`}>
                    <span className="font-medium text-ink">{item.actor?.name ?? "Système"}</span> <span className="text-ink-2">{describeActivity(item)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination meta={meta} idPrefix="history" onPage={(page) => setParams({ ...params, page })} onPageSize={(pageSize) => setParams({ ...params, pageSize, page: 1 })} />
      </Card>
    </div>
  );
}
