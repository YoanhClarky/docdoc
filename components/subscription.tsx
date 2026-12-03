"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import {
  ApiError,
  api,
  endsInWords,
  formatBytes,
  formatDate,
  formatDay,
  subscriptionStatusLabel,
  subscriptionWarning,
  type SubscriptionDetails,
  type SubscriptionHistoryEntry,
  type SubscriptionSummary,
} from "@/lib/api";

import { useSession } from "./session-provider";
import { TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Card } from "./ui";

const SECTION = "px-4 py-6 sm:px-6 lg:px-12 lg:py-8";
const tone = (status: string) => (status === "ACTIVE" ? "ok" : "warn");
const KIND: Record<string, string> = { PLAN: "Offre", SEATS: "Utilisateurs", ARCHIVE: "Archive" };

/**
 * L'abonnement de l'organisation. Le propriétaire et les administrateurs voient tout : l'offre, les dates, le stockage, les places, l'archive
 * et l'historique des changements. Un simple membre voit seulement l'état et la date de fin, avec un avertissement quand elle approche.
 * L'API refuse de toute façon le détail à un membre : l'écran ne fait que montrer ce qu'elle accorde.
 */
export function Subscription() {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={SECTION}>{session.message}</div>;
  if (!session.organization) return <div className={`${SECTION} text-ink-2`}>Vous n&apos;avez pas encore d&apos;organisation : créez-la depuis le tableau de bord.</div>;

  const canManage = session.organization.role === "OWNER" || session.organization.role === "ADMIN";
  return canManage ? (
    <ManagerView organizationId={session.organization.id} organizationName={session.organization.name} summary={session.subscription} />
  ) : (
    <MemberView organizationName={session.organization.name} summary={session.subscription} />
  );
}

function Warning({ summary, canManage }: Readonly<{ summary: SubscriptionSummary | null; canManage: boolean }>) {
  const warning = summary ? subscriptionWarning(summary, canManage) : null;
  if (!warning) return null;
  const colors = warning.tone === "bad" ? "border-bad bg-bad-soft text-bad" : "border-warn/40 bg-warn-soft text-warn";
  return (
    <p role={warning.tone === "bad" ? "alert" : "status"} className={`rounded border px-3 py-2.5 text-sm ${colors}`}>
      {warning.text}
    </p>
  );
}

/** « 8 décembre 2026 · dans 3 jours » ou « Sans date de fin ». */
function endLabel(endsAt: string | null, summary: SubscriptionSummary | null): string {
  if (!endsAt) return "Sans date de fin";
  const day = formatDay(endsAt);
  if (summary?.status === "ACTIVE" && summary.daysRemaining !== null) return `${day} · ${endsInWords(summary.daysRemaining)}`;
  return day;
}

// ------------------------------------------------------------------ un simple membre

function MemberView({ organizationName, summary }: Readonly<{ organizationName: string; summary: SubscriptionSummary | null }>) {
  return (
    <div className={`${SECTION} space-y-6`}>
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Abonnement</h2>
        <p className="mt-1 text-ink-2">L&apos;abonnement de « {organizationName} ».</p>
      </div>
      <Warning summary={summary} canManage={false} />
      <Card aria-labelledby="member-sub-title" className="max-w-2xl p-5 sm:p-6">
        <h2 id="member-sub-title" className="text-base font-medium text-ink">
          État et date de fin
        </h2>
        {summary ? (
          <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
            <div>
              <dt className="text-sm text-ink-2">État</dt>
              <dd className="mt-0.5">
                <Badge tone={tone(summary.status)}>{subscriptionStatusLabel(summary.status)}</Badge>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-ink-2">Date de fin</dt>
              <dd className="mt-0.5 text-ink" data-testid="end-date">
                {endLabel(summary.endsAt, summary)}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-3 text-ink-2">L&apos;état de l&apos;abonnement n&apos;a pas pu être lu.</p>
        )}
        <p className="mt-5 text-sm text-ink-2">Le détail de l&apos;abonnement (offre, limites, historique) est réservé au propriétaire et aux administrateurs de l&apos;organisation.</p>
      </Card>
    </div>
  );
}

// ------------------------------------------------------------------ le propriétaire et les administrateurs

type Loaded = { details: SubscriptionDetails; history: SubscriptionHistoryEntry[] } | { error: string };

function ManagerView({ organizationId, organizationName, summary }: Readonly<{ organizationId: string; organizationName: string; summary: SubscriptionSummary | null }>) {
  const { session } = useSession();
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    let alive = true;
    const base = `/organizations/${organizationId}/subscription`;
    Promise.all([api<{ subscription: SubscriptionDetails }>(base), api<{ history: SubscriptionHistoryEntry[] }>(`${base}/history`)])
      .then(([details, history]) => alive && setLoaded({ details: details.data.subscription, history: history.data.history }))
      .catch((caught: unknown) => alive && setLoaded({ error: caught instanceof ApiError ? caught.message : "Impossible de lire l'abonnement." }));
    return () => {
      alive = false;
    };
  }, [organizationId]);

  const usage = session.status === "ready" ? session.usage : null;

  return (
    <div className={`${SECTION} space-y-6`}>
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Abonnement</h2>
        <p className="mt-1 text-ink-2">L&apos;offre, les limites, la date de fin et l&apos;historique de « {organizationName} ». Pour changer d&apos;offre ou renouveler, contactez DocDoc.</p>
      </div>

      <Warning summary={summary} canManage />

      {loaded === null ? <p className="text-ink-2">Chargement…</p> : null}
      {loaded && "error" in loaded ? (
        <p role="alert" className="rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">
          {loaded.error}
        </p>
      ) : null}
      {loaded && "details" in loaded ? <ManagerDetails details={loaded.details} history={loaded.history} summary={summary} usedBytes={usage ? usage.storage.usedBytes : null} archiveUsedBytes={usage?.archive ? usage.archive.usedBytes : null} /> : null}
    </div>
  );
}

function Meter({ label, value, max, hint }: Readonly<{ label: string; value: number; max: number; hint: string }>) {
  const percent = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-ink-2">{label}</span>
        <span className="text-sm text-ink">{percent} %</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-1.5 h-2 overflow-hidden rounded-full bg-hover">
        <div className={`h-full rounded-full transition-[width] duration-700 ${percent >= 90 ? "bg-bad" : "bg-brand"}`} style={{ width: `${percent}%` }} />
      </div>
      <p className="mt-1.5 text-sm text-ink">{hint}</p>
    </div>
  );
}

function ManagerDetails({ details, history, summary, usedBytes, archiveUsedBytes }: Readonly<{ details: SubscriptionDetails; history: SubscriptionHistoryEntry[]; summary: SubscriptionSummary | null; usedBytes: number | null; archiveUsedBytes: number | null }>) {
  const { seats } = details;
  const occupied = seats.members + seats.pendingInvitations;
  return (
    <>
      <Card aria-labelledby="plan-title" className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="plan-title" className="text-base font-medium text-ink">
            Offre {details.plan.name}
          </h2>
          <Badge tone={tone(details.status)}>{subscriptionStatusLabel(details.status)}</Badge>
        </div>
        <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-sm text-ink-2">Début</dt>
            <dd className="text-ink">{formatDay(details.startsAt)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-2">Date de fin</dt>
            <dd className="text-ink" data-testid="end-date">
              {endLabel(details.endsAt, summary)}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-ink-2">Stockage</dt>
            <dd className="text-ink">{formatBytes(details.storageLimitBytes)}</dd>
          </div>
          <div>
            <dt className="text-sm text-ink-2">Utilisateurs</dt>
            <dd className="text-ink">
              {seats.limit}
              {seats.extraSeats > 0 ? <span className="text-ink-2"> ({seats.planSeats} de l&apos;offre + {seats.extraSeats} en lots)</span> : null}
            </dd>
          </div>
        </dl>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card aria-labelledby="usage-title" className="space-y-5 p-5 sm:p-6">
          <h2 id="usage-title" className="text-base font-medium text-ink">
            Utilisation
          </h2>
          {usedBytes !== null ? (
            <Meter label="Stockage" value={usedBytes} max={details.storageLimitBytes} hint={`${formatBytes(usedBytes)} utilisés sur ${formatBytes(details.storageLimitBytes)}`} />
          ) : (
            <p className="text-ink-2">Stockage : {formatBytes(details.storageLimitBytes)} inclus.</p>
          )}
          <Meter label="Places" value={occupied} max={seats.limit} hint={`${seats.members} ${seats.members > 1 ? "membres" : "membre"} et ${seats.pendingInvitations} ${seats.pendingInvitations > 1 ? "invitations" : "invitation"} sur ${seats.limit} places`} />
          {details.overLimits.users ? <p className="rounded border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">L&apos;organisation compte plus de membres que l&apos;offre n&apos;en permet : les nouvelles invitations sont bloquées. Personne n&apos;est retiré.</p> : null}
        </Card>

        <Card aria-labelledby="archive-title" className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <h2 id="archive-title" className="text-base font-medium text-ink">
              Archive
            </h2>
            {details.archive ? <Badge tone={tone(details.archive.status)}>{subscriptionStatusLabel(details.archive.status)}</Badge> : <Badge>Aucune</Badge>}
          </div>
          {details.archive ? (
            <div className="mt-4 space-y-3">
              {archiveUsedBytes !== null ? (
                <Meter label="Espace d'archive" value={archiveUsedBytes} max={details.archive.storageLimitBytes} hint={`${formatBytes(archiveUsedBytes)} utilisés sur ${formatBytes(details.archive.storageLimitBytes)}`} />
              ) : (
                <p className="text-ink">{formatBytes(details.archive.storageLimitBytes)} d&apos;archive</p>
              )}
              <p className="text-sm text-ink-2">{details.archive.endsAt ? `Jusqu'au ${formatDay(details.archive.endsAt)}.` : "Sans date de fin."} L&apos;archive est un espace séparé du stockage de l&apos;offre.</p>
              <p className="text-sm">
                <Link href="/archive" className="text-brand underline underline-offset-2">
                  Voir les fichiers archivés
                </Link>
              </p>
            </div>
          ) : (
            <p className="mt-3 text-ink-2">Votre organisation n&apos;a pas d&apos;abonnement d&apos;archive. L&apos;archive est un espace séparé du stockage de l&apos;offre, pour les fichiers que vous voulez garder sans occuper votre espace.</p>
          )}
        </Card>
      </div>

      <Card aria-labelledby="history-title">
        <h2 id="history-title" className="px-4 py-3 text-base font-medium text-ink">
          Historique
        </h2>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">L&apos;historique des changements de l&apos;abonnement</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={TH}>
                  Date
                </th>
                <th scope="col" className={TH}>
                  Type
                </th>
                <th scope="col" className={`${TH} w-full`}>
                  Changement
                </th>
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  Par
                </th>
              </tr>
            </thead>
            <tbody>
              {history.length === 0 ? (
                <tr className={TR}>
                  <td colSpan={4} className={`${TD} py-6 text-center text-ink-2`}>
                    Aucun changement pour l&apos;instant.
                  </td>
                </tr>
              ) : null}
              {history.map((entry) => (
                <tr key={entry.id} className={TR}>
                  <td className={`${TD} whitespace-nowrap`}>{formatDate(entry.createdAt)}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <Badge tone="info">{KIND[entry.kind] ?? entry.kind}</Badge>
                  </td>
                  <td className={`${TD} max-w-0 break-words`}>{describe(entry)}</td>
                  <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{entry.source === "AUTOMATIC" ? "Automatique" : "DocDoc"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ l'historique en une ligne

const text = (value: string | number | null | undefined) => (value === null || value === undefined ? "" : String(value));
const size = (value: string | number | null | undefined) => (typeof value === "number" ? formatBytes(value) : "");

function describe(entry: SubscriptionHistoryEntry): string {
  const { previous, next } = entry;
  if (entry.kind === "PLAN") {
    const parts: string[] = [];
    const changed = previous !== null && previous["plan"] !== next["plan"];
    parts.push(changed ? `${text(previous["plan"])} → ${text(next["plan"])}` : text(next["plan"]));
    if (previous !== null && previous["status"] !== next["status"] && previous["status"] && next["status"]) parts.push(`${subscriptionStatusLabel(text(previous["status"]))} → ${subscriptionStatusLabel(text(next["status"]))}`);
    parts.push([size(next["storageLimitBytes"]), typeof next["maxUsers"] === "number" ? `${next["maxUsers"]} utilisateurs` : ""].filter(Boolean).join(" · "));
    if (typeof next["endsAt"] === "string") parts.push(`fin : ${formatDay(next["endsAt"])}`);
    return parts.filter(Boolean).join(" · ");
  }
  if (entry.kind === "SEATS") {
    if (next["pack"]) return `${text(next["pack"])} ajouté`;
    return next["status"] === "CANCELLED" ? "Lot d'utilisateurs annulé" : `Lot d'utilisateurs : ${subscriptionStatusLabel(text(next["status"])).toLowerCase()}`;
  }
  return [next["tier"] ? text(next["tier"]) : "Archive", size(next["storageLimitBytes"]), subscriptionStatusLabel(text(next["status"]))].filter(Boolean).join(" · ");
}
