"use client";

import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  ApiError,
  api,
  formatBytes,
  formatDate,
  formatFcfa,
  sizeToBytes,
  subscriptionStatusLabel,
  type AdminHistoryItem,
  type AdminOrganizationDetail as Detail,
  type SizeUnit,
} from "@/lib/api";

import { Modal } from "../modal";
import { TABLE, TD, TH, TR } from "../table-styles";
import { Badge, Button, Card, inputClass } from "../ui";
import { useAdminBlock } from "./admin-frame";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const SELECT = "h-12 rounded border border-line bg-white px-3 text-[15px]";
const LABEL = "mb-1.5 block text-sm font-medium text-ink";
const message = (caught: unknown, fallback: string) => (caught instanceof ApiError ? caught.message : fallback);
const tone = (status: string | null) => (status === "ACTIVE" ? "ok" : status === null ? "neutral" : "warn");

interface Catalogue {
  plans: Array<{ code: string; name: string; price: number | null; storageLimitBytes: number | string | null; maxUsers: number | null }>;
  seatPacks: Array<{ code: string; name: string; seats: number; price: number }>;
  archiveTiers: Array<{ code: string; name: string; storageLimitBytes: number; price: number | null }>;
}

// ------------------------------------------------------------------ l'identifiant, lu dans l'adresse par le navigateur

const subscribe = (callback: () => void) => {
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
};
const useOrganizationId = () =>
  useSyncExternalStore(
    subscribe,
    () => new URLSearchParams(window.location.search).get("id"),
    () => null,
  );

// ------------------------------------------------------------------ petits champs

/** Une taille : un nombre et son unité (Mo, Go, To). Vide = non précisée. */
function SizeField({ id, label, hint, defaultUnit = "Go" }: { id: string; label: string; hint?: string; defaultUnit?: SizeUnit }) {
  return (
    <div>
      <label htmlFor={id} className={LABEL}>
        {label}
      </label>
      <div className="flex gap-2">
        <input id={id} name={id} type="text" inputMode="decimal" autoComplete="off" placeholder="Ex. 20" aria-describedby={hint ? `${id}-hint` : undefined} className={`${inputClass} w-28`} />
        <select name={`${id}Unit`} aria-label={`${label} : unité`} defaultValue={defaultUnit} className={SELECT}>
          <option value="Mo">Mo</option>
          <option value="Go">Go</option>
          <option value="To">To</option>
        </select>
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="mt-1.5 text-xs text-ink-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Lit une taille facultative du formulaire : undefined si vide, une erreur si ce n'est pas un nombre positif. */
function readSize(data: FormData, name: string, label: string): number | undefined {
  const raw = String(data.get(name) ?? "").trim();
  if (!raw) return undefined;
  const bytes = sizeToBytes(raw, String(data.get(`${name}Unit`) ?? "Go") as SizeUnit);
  if (bytes === null) throw new ApiError("VALIDATION_ERROR", `${label} : indiquez un nombre positif.`, 422);
  return bytes;
}

function readUsers(data: FormData, name: string): number | undefined {
  const raw = String(data.get(name) ?? "").trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100_000) throw new ApiError("VALIDATION_ERROR", "Nombre d'utilisateurs : un entier entre 1 et 100 000.", 422);
  return value;
}

/** « 2026-12-31 » devient la fin de cette journée, à l'heure locale. */
function endOfDay(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(`${value}T23:59:59`);
  if (Number.isNaN(date.getTime())) throw new ApiError("VALIDATION_ERROR", "Date de fin invalide.", 422);
  return date.toISOString();
}

const text = (data: FormData, name: string) => String(data.get(name) ?? "").trim() || undefined;

// ------------------------------------------------------------------ confirmation avec motif

function ConfirmDialog({ title, children, confirmLabel, danger, onClose, onConfirm }: { title: string; children: React.ReactNode; confirmLabel: string; danger?: boolean; onClose: () => void; onConfirm: (reason: string | undefined) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <div>{children}</div>
        <div>
          <label htmlFor="confirm-reason" className={LABEL}>
            Motif (facultatif, gardé dans le journal d&apos;audit)
          </label>
          <input id="confirm-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={300} className={inputClass} />
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button
            variant={danger ? "danger" : "primary"}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await onConfirm(reason.trim() || undefined);
              } catch (caught) {
                setError(message(caught, "L'action a échoué."));
                setBusy(false);
              }
            }}
          >
            {busy ? "En cours…" : confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ l'historique en une ligne

/** « STARTER » devient « Starter », « SEATS_5 » « Lot de 5 utilisateurs », « ARCHIVE_500MB » « Archive 500 Mo » : jamais un code brut à l'écran. */
function codeLabel(code: unknown): string {
  const text = String(code ?? "");
  const seats = /^SEATS_(\d+)$/.exec(text);
  if (seats) return `Lot de ${seats[1]} utilisateurs`;
  const archive = /^ARCHIVE_(\d+)(MB|GB|TB)$/.exec(text);
  if (archive) return `Archive ${archive[1]} ${{ MB: "Mo", GB: "Go", TB: "To" }[archive[2] as "MB" | "GB" | "TB"]}`;
  return text.length > 0 ? text.charAt(0) + text.slice(1).toLowerCase() : "";
}

function summarize(item: AdminHistoryItem): string {
  const next = item.next ?? {};
  const previous = item.previous ?? {};
  const size = (value: unknown) => (value === undefined || value === null ? "" : formatBytes(Number(value)));
  if (item.kind === "PLAN") {
    const parts: string[] = [];
    if (previous["plan"] !== undefined && previous["plan"] !== next["plan"]) parts.push(`${codeLabel(previous["plan"])} → ${codeLabel(next["plan"])}`);
    else parts.push(codeLabel(next["plan"]));
    // La première ligne (attribution automatique) n'a pas d'état précédent : pas de « Aucun abonnement → Actif ».
    if (previous["status"] !== undefined && previous["status"] !== next["status"]) parts.push(`${subscriptionStatusLabel(String(previous["status"]))} → ${subscriptionStatusLabel(String(next["status"] ?? ""))}`);
    parts.push(`${size(next["storageLimitBytes"])} · ${String(next["maxUsers"] ?? "")} utilisateurs`);
    return parts.filter(Boolean).join(" · ");
  }
  if (item.kind === "SEATS") {
    if (next["pack"]) return codeLabel(next["pack"]);
    return `Lot ${subscriptionStatusLabel(String(next["status"] ?? "")).toLowerCase()}`;
  }
  if (item.kind === "ARCHIVE") return [next["tier"] ? codeLabel(next["tier"]) : "Taille libre", size(next["storageLimitBytes"]), subscriptionStatusLabel(String(next["status"] ?? ""))].filter(Boolean).join(" · ");
  return "";
}
const KIND_LABELS: Record<string, string> = { PLAN: "Offre", SEATS: "Utilisateurs", ARCHIVE: "Archive" };

// ------------------------------------------------------------------ l'écran

/**
 * Une organisation vue par le SUPER_ADMIN : son abonnement (attribuer une offre, ajuster, suspendre, réactiver, annuler), ses lots d'utilisateurs,
 * son archive, son historique. Que des compteurs : le nom et le contenu des documents ne sont jamais montrés. Chaque action est écrite dans le
 * journal d'audit côté serveur.
 */
export function AdminOrganizationDetail() {
  const blocked = useAdminBlock();
  return blocked ?? <OrganizationScreen />;
}

function OrganizationScreen() {
  const id = useOrganizationId();
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState<{ id: string; reloadKey: number; detail: Detail | null; history: AdminHistoryItem[]; error: string | null } | null>(null);
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | "org-suspend" | "org-activate" | "sub-suspend" | "sub-activate" | "sub-cancel" | { cancelPack: string }>(null);
  const reload = () => setReloadKey((key) => key + 1);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    Promise.all([api<{ organization: Detail }>(`/admin/organizations/${id}`), api<{ history: AdminHistoryItem[] }>(`/admin/organizations/${id}/subscription-history`)])
      .then(([detail, history]) => alive && setLoaded({ id, reloadKey, detail: detail.data.organization, history: history.data.history, error: null }))
      .catch((caught: unknown) => alive && setLoaded({ id, reloadKey, detail: null, history: [], error: message(caught, "Impossible de charger l'organisation.") }));
    return () => {
      alive = false;
    };
  }, [id, reloadKey]);

  useEffect(() => {
    let alive = true;
    api<Catalogue>("/plans")
      .then(({ data }) => alive && setCatalogue(data))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  /** Lance une action d'écriture : message de réussite ou d'erreur, puis relecture. Renvoie vrai si l'action a réussi. */
  async function act(action: () => Promise<unknown>, success: string, fallback: string): Promise<boolean> {
    setError(null);
    setNotice(null);
    try {
      await action();
      setNotice(success);
      reload();
      return true;
    } catch (caught) {
      setError(message(caught, fallback));
      return false;
    }
  }

  if (!id) return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Chargement…</div>;
  const ready = loaded !== null && loaded.id === id ? loaded : null;
  if (ready === null) return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Chargement…</div>;
  if (ready.detail === null) {
    return (
      <div className="space-y-3 px-4 py-6 sm:px-6 lg:px-12">
        <p role="alert" className={ALERT}>
          {ready.error}
        </p>
        <Link href="/admin" className="text-brand underline underline-offset-2">
          Retour à la liste
        </Link>
      </div>
    );
  }

  const detail = ready.detail;
  const base = `/admin/organizations/${id}`;
  const { organization, subscription, counts, usage, effective } = detail;
  const percent = subscription && subscription.storageLimitBytes > 0 ? Math.min(100, Math.round((usage.usedBytes / subscription.storageLimitBytes) * 100)) : 0;
  const canAct = organization.status === "ACTIVE";
  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div>
        <Link href="/admin" className="text-sm text-brand underline underline-offset-2">
          ← Toutes les organisations
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h2 className="text-[22px] leading-7 font-normal break-words text-ink">{organization.name}</h2>
          {organization.status === "ACTIVE" ? <Badge tone="ok">Organisation active</Badge> : <Badge tone="warn">Organisation suspendue</Badge>}
          <div className="ml-auto">
            {organization.status === "ACTIVE" ? (
              <Button variant="secondary" onClick={() => setDialog("org-suspend")}>
                Suspendre l&apos;organisation
              </Button>
            ) : (
              <Button onClick={() => setDialog("org-activate")}>Réactiver l&apos;organisation</Button>
            )}
          </div>
        </div>
        <p className="mt-1 text-ink-2">
          {organization.contactEmail} · créée le {formatDate(organization.createdAt)}
          {detail.owners.length > 0 ? ` · propriétaire : ${detail.owners.map((owner) => `${owner.name} (${owner.email})`).join(", ")}` : ""}
        </p>
        {!canAct ? <p className="mt-2 text-sm text-warn">Une organisation suspendue ne peut plus rien modifier ni télécharger. Vous pouvez tout de même gérer son abonnement.</p> : null}
      </div>

      {error || notice ? (
        <div className="sticky top-16 z-20 space-y-2">
          {error ? (
            <p role="alert" className={`${ALERT} flex items-center justify-between gap-3`}>
              <span>{error}</span>
              <button type="button" className="font-medium underline" onClick={() => setError(null)}>
                Fermer
              </button>
            </p>
          ) : null}
          {notice ? (
            <p role="status" className={NOTICE}>
              {notice}
            </p>
          ) : null}
        </div>
      ) : null}

      <section aria-label="Compteurs" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="p-4">
          <p className="text-sm text-ink-2">Places occupées</p>
          <p className="mt-1 text-2xl text-ink">
            {counts.members + counts.pendingInvitations} <span className="text-base text-ink-2">sur {effective.maxUsers}</span>
          </p>
          <p className="mt-1 text-xs text-ink-2">
            {counts.members} membres, {counts.pendingInvitations} invitations{effective.extraSeats > 0 ? `, dont +${effective.extraSeats} en lots` : ""}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-sm text-ink-2">Documents</p>
          <p className="mt-1 text-2xl text-ink">{counts.documents + counts.archivedDocuments}</p>
          <p className="mt-1 text-xs text-ink-2">dont {counts.archivedDocuments} archivés (comptés seulement)</p>
        </Card>
        <Card className="col-span-2 p-4">
          <p className="text-sm text-ink-2">Stockage de l&apos;offre</p>
          <p className="mt-1 text-2xl text-ink">
            {formatBytes(usage.usedBytes)}
            {subscription ? <span className="text-base text-ink-2"> sur {formatBytes(subscription.storageLimitBytes)}</span> : null}
          </p>
          <div role="progressbar" aria-label="Espace utilisé" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
            <div className="h-full rounded-full bg-brand" style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-1 text-xs text-ink-2">
            {usage.reservedBytes > 0 ? `${formatBytes(usage.reservedBytes)} en cours d'envoi · ` : ""}Archive : {formatBytes(usage.archiveUsedBytes)}
            {effective.archiveActive ? ` sur ${formatBytes(effective.archiveLimitBytes)}` : " (aucun abonnement actif)"}
          </p>
        </Card>
      </section>

      <Card aria-labelledby="sub-title" className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="sub-title" className="text-base font-medium text-ink">
            Abonnement
          </h2>
          {subscription ? <Badge tone={tone(subscription.status)}>{subscriptionStatusLabel(subscription.status)}</Badge> : <Badge>Aucun abonnement</Badge>}
        </div>
        {subscription ? (
          <>
            <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-sm text-ink-2">Offre</dt>
                <dd className="text-ink">{subscription.plan.name}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-2">Stockage</dt>
                <dd className="text-ink">{formatBytes(subscription.storageLimitBytes)}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-2">Utilisateurs (offre)</dt>
                <dd className="text-ink">{subscription.maxUsers}</dd>
              </div>
              <div>
                <dt className="text-sm text-ink-2">Début / fin</dt>
                <dd className="text-ink">
                  {formatDate(subscription.startsAt)} / {subscription.endsAt ? formatDate(subscription.endsAt) : "sans date de fin"}
                </dd>
              </div>
            </dl>
            {subscription.adminNotes ? <p className="mt-3 rounded bg-hover px-3 py-2 text-sm text-ink-2">Notes internes (jamais montrées à l&apos;organisation) : {subscription.adminNotes}</p> : null}
            <div className="mt-4 flex flex-wrap gap-2">
              {subscription.status === "ACTIVE" ? (
                <Button variant="secondary" onClick={() => setDialog("sub-suspend")}>
                  Suspendre l&apos;abonnement
                </Button>
              ) : null}
              {subscription.status === "SUSPENDED" || subscription.status === "CANCELLED" || subscription.status === "EXPIRED" ? <Button onClick={() => setDialog("sub-activate")}>Réactiver l&apos;abonnement</Button> : null}
              {subscription.status !== "CANCELLED" ? (
                <Button variant="text" onClick={() => setDialog("sub-cancel")}>
                  Annuler l&apos;abonnement
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <p className="mt-2 text-ink-2">Cette organisation n&apos;a pas d&apos;abonnement : attribuez-lui une offre ci-dessous.</p>
        )}
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <AssignPlanForm key={`assign-${subscription?.plan.code ?? "none"}`} current={subscription?.plan.code ?? null} catalogue={catalogue} act={(body) => act(() => api(`${base}/subscription`, { method: "POST", body }), "Offre attribuée.", "Impossible d'attribuer l'offre.")} />
        {subscription ? <AdjustForm act={(body) => act(() => api(`${base}/subscription`, { method: "PATCH", body }), "Abonnement modifié.", "Impossible de modifier l'abonnement.")} /> : null}
      </div>

      <Card aria-labelledby="seats-title">
        <div className="flex flex-wrap items-center gap-3 p-4">
          <h2 id="seats-title" className="mr-auto text-base font-medium text-ink">
            Lots d&apos;utilisateurs
          </h2>
          {(catalogue?.seatPacks ?? []).map((pack) => (
            <Button
              key={pack.code}
              variant="secondary"
              onClick={() => void act(() => api(`${base}/seat-packs`, { method: "POST", body: { packCode: pack.code } }), `${pack.seats} utilisateurs ajoutés.`, "Impossible d'ajouter le lot.")}
              aria-label={`Ajouter un lot de ${pack.seats} utilisateurs, ${formatFcfa(pack.price)}`}
            >
              + {pack.seats} utilisateurs · {formatFcfa(pack.price)}
            </Button>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Les lots d&apos;utilisateurs de l&apos;organisation</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={`${TH} w-full`}>
                  Lot
                </th>
                <th scope="col" className={`${TH} hidden sm:table-cell`}>
                  Prix
                </th>
                <th scope="col" className={TH}>
                  Statut
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Depuis le
                </th>
                <th scope="col" className={TH}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {detail.seatPacks.length === 0 ? (
                <tr className={TR}>
                  <td colSpan={5} className={`${TD} py-6 text-center text-ink-2`}>
                    Aucun lot. Les lots s&apos;ajoutent aux utilisateurs de l&apos;offre.
                  </td>
                </tr>
              ) : null}
              {detail.seatPacks.map((pack) => (
                <tr key={pack.id} className={TR}>
                  <td className={TD}>+{pack.seats} utilisateurs</td>
                  <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{formatFcfa(pack.price)}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <Badge tone={tone(pack.status)}>{subscriptionStatusLabel(pack.status)}</Badge>
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>{formatDate(pack.startsAt)}</td>
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    {pack.status === "ACTIVE" ? (
                      <Button variant="text" onClick={() => setDialog({ cancelPack: pack.id })} aria-label={`Annuler le lot de ${pack.seats} utilisateurs`}>
                        Annuler
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <ArchiveForm key={`archive-${detail.archive?.status ?? "none"}-${detail.archive?.storageLimitBytes ?? 0}`} detail={detail} catalogue={catalogue} act={(body) => act(() => api(`${base}/archive`, { method: "PUT", body }), "Archive enregistrée.", "Impossible d'enregistrer l'archive.")} />

      <Card aria-labelledby="history-title">
        <h2 id="history-title" className="px-4 py-3 text-base font-medium text-ink">
          Historique des changements
        </h2>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">L&apos;historique de l&apos;abonnement</caption>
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
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Par
                </th>
              </tr>
            </thead>
            <tbody>
              {ready.history.map((item) => (
                <tr key={item.id} className={TR}>
                  <td className={`${TD} whitespace-nowrap`}>{formatDate(item.createdAt)}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    <Badge tone="info">{KIND_LABELS[item.kind] ?? item.kind}</Badge>
                  </td>
                  <td className={`${TD} max-w-0 break-words`}>
                    <p className="text-ink">{summarize(item) || "—"}</p>
                    {item.reason ? <p className="text-xs text-ink-2">{item.reason}</p> : null}
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{item.changedBy ?? "Automatique"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {dialog === "org-suspend" ? (
        <ConfirmDialog
          title="Suspendre cette organisation ?"
          confirmLabel="Suspendre"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await api(`${base}/status`, { method: "PATCH", body: { status: "SUSPENDED", reason } });
            setDialog(null);
            setNotice("Organisation suspendue.");
            reload();
          }}
        >
          <p>
            Les membres de <span className="font-medium">{organization.name}</span> ne pourront plus rien envoyer, modifier ni télécharger. Aucun document n&apos;est supprimé. Vous pouvez la réactiver à tout moment.
          </p>
        </ConfirmDialog>
      ) : null}
      {dialog === "org-activate" ? (
        <ConfirmDialog
          title="Réactiver cette organisation ?"
          confirmLabel="Réactiver"
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await api(`${base}/status`, { method: "PATCH", body: { status: "ACTIVE", reason } });
            setDialog(null);
            setNotice("Organisation réactivée.");
            reload();
          }}
        >
          <p>
            <span className="font-medium">{organization.name}</span> retrouvera l&apos;accès à ses documents.
          </p>
        </ConfirmDialog>
      ) : null}
      {dialog === "sub-suspend" || dialog === "sub-activate" || dialog === "sub-cancel" ? (
        <ConfirmDialog
          title={dialog === "sub-suspend" ? "Suspendre l'abonnement ?" : dialog === "sub-activate" ? "Réactiver l'abonnement ?" : "Annuler l'abonnement ?"}
          confirmLabel={dialog === "sub-suspend" ? "Suspendre" : dialog === "sub-activate" ? "Réactiver" : "Annuler l'abonnement"}
          danger={dialog !== "sub-activate"}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            const status = dialog === "sub-suspend" ? "SUSPENDED" : dialog === "sub-activate" ? "ACTIVE" : "CANCELLED";
            await api(`${base}/subscription`, { method: "PATCH", body: { status, reason } });
            setDialog(null);
            setNotice(status === "ACTIVE" ? "Abonnement réactivé." : status === "SUSPENDED" ? "Abonnement suspendu." : "Abonnement annulé.");
            reload();
          }}
        >
          <p>
            {dialog === "sub-activate"
              ? "Les droits de l'offre sont rendus à l'organisation."
              : "Sans abonnement actif, l'organisation ne peut plus envoyer de documents ni inviter de personnes. Ses documents restent là, téléchargeables selon les règles de l'offre."}
          </p>
        </ConfirmDialog>
      ) : null}
      {typeof dialog === "object" && dialog !== null ? (
        <ConfirmDialog
          title="Annuler ce lot d'utilisateurs ?"
          confirmLabel="Annuler le lot"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api(`${base}/seat-packs/${dialog.cancelPack}`, { method: "DELETE" });
            setDialog(null);
            setNotice("Lot annulé.");
            reload();
          }}
        >
          <p>Les membres déjà présents ne sont pas retirés : seules les nouvelles invitations sont bloquées tant que l&apos;organisation dépasse ses places.</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ attribuer une offre

function AssignPlanForm({ current, catalogue, act }: { current: string | null; catalogue: Catalogue | null; act: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [plan, setPlan] = useState(current ?? "STARTER");
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = catalogue?.plans.find((candidate) => candidate.code === plan);
  const custom = plan === "ENTERPRISE";

  return (
    <Card aria-labelledby="assign-title" className="p-5 sm:p-6">
      <h2 id="assign-title" className="text-base font-medium text-ink">
        Attribuer une offre
      </h2>
      <p className="mt-1 text-ink-2">À faire après avoir constaté le paiement. Les limites de l&apos;offre sont copiées dans l&apos;abonnement. Une rétrogradation ne supprime rien : les documents restent, les nouveaux envois sont bloqués si l&apos;espace est dépassé.</p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          setLocalError(null);
          let body: Record<string, unknown>;
          try {
            const storageLimitBytes = readSize(data, "storage", "Stockage");
            const maxUsers = readUsers(data, "users");
            if (custom && (storageLimitBytes === undefined || maxUsers === undefined)) throw new ApiError("VALIDATION_ERROR", "Cette offre se fixe organisation par organisation : indiquez le stockage et le nombre d'utilisateurs.", 422);
            body = { planCode: plan, storageLimitBytes, maxUsers, endsAt: endOfDay(String(data.get("endsAt") ?? "")), notes: text(data, "notes"), reason: text(data, "reason") };
          } catch (caught) {
            setLocalError(message(caught, "Formulaire invalide."));
            return;
          }
          setBusy(true);
          void act(body).then((done) => {
            if (done) form.reset();
            setBusy(false);
          });
        }}
      >
        {localError ? (
          <p role="alert" className={ALERT}>
            {localError}
          </p>
        ) : null}
        <div>
          <label htmlFor="assign-plan" className={LABEL}>
            Offre
          </label>
          <select id="assign-plan" value={plan} onChange={(event) => setPlan(event.target.value)} className={`${SELECT} w-full`}>
            {(catalogue?.plans ?? [{ code: "STARTER", name: "Starter", price: null, storageLimitBytes: null, maxUsers: null }]).map((candidate) => (
              <option key={candidate.code} value={candidate.code}>
                {candidate.name}
                {candidate.price !== null ? ` · ${formatFcfa(candidate.price)}` : candidate.code === "ENTERPRISE" ? " · sur devis" : ""}
              </option>
            ))}
          </select>
          {selected && selected.storageLimitBytes !== null && selected.maxUsers !== null ? (
            <p className="mt-1.5 text-xs text-ink-2">
              Offre standard : {formatBytes(Number(selected.storageLimitBytes))} et {selected.maxUsers} utilisateurs.
            </p>
          ) : null}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <SizeField id="storage" label={custom ? "Stockage (obligatoire)" : "Stockage personnalisé"} hint={custom ? undefined : "Laissez vide pour garder la limite de l'offre."} />
          <div>
            <label htmlFor="users" className={LABEL}>
              {custom ? "Utilisateurs (obligatoire)" : "Utilisateurs personnalisés"}
            </label>
            <input id="users" name="users" type="text" inputMode="numeric" autoComplete="off" placeholder="Ex. 25" className={inputClass} />
            {custom ? null : <p className="mt-1.5 text-xs text-ink-2">Laissez vide pour garder la limite de l&apos;offre.</p>}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="assign-ends" className={LABEL}>
              Fin de l&apos;abonnement (facultatif)
            </label>
            <input id="assign-ends" name="endsAt" type="date" className={inputClass} />
          </div>
          <div>
            <label htmlFor="assign-reason" className={LABEL}>
              Motif (journal d&apos;audit)
            </label>
            <input id="assign-reason" name="reason" maxLength={300} placeholder="Ex. virement reçu le 2 décembre" className={inputClass} />
          </div>
        </div>
        <div>
          <label htmlFor="assign-notes" className={LABEL}>
            Notes internes (jamais montrées à l&apos;organisation)
          </label>
          <textarea id="assign-notes" name="notes" rows={2} maxLength={1000} className="w-full rounded border border-line bg-white px-3 py-2 text-[15px]" />
        </div>
        <Button type="submit" disabled={busy} className="h-12">
          {busy ? "Enregistrement…" : "Attribuer cette offre"}
        </Button>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ ajuster l'abonnement

function AdjustForm({ act }: { act: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Card aria-labelledby="adjust-title" className="p-5 sm:p-6">
      <h2 id="adjust-title" className="text-base font-medium text-ink">
        Ajuster l&apos;abonnement
      </h2>
      <p className="mt-1 text-ink-2">Changez seulement ce qui doit l&apos;être : les champs vides ne bougent pas.</p>
      <form
        className="mt-5 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          setLocalError(null);
          let body: Record<string, unknown>;
          try {
            const removeEnd = data.get("removeEnd") === "on";
            body = {
              storageLimitBytes: readSize(data, "adjStorage", "Stockage"),
              maxUsers: readUsers(data, "adjUsers"),
              endsAt: removeEnd ? null : endOfDay(String(data.get("adjEnds") ?? "")),
              notes: text(data, "adjNotes"),
              reason: text(data, "adjReason"),
            };
            if (Object.entries(body).every(([key, value]) => key === "reason" || value === undefined)) throw new ApiError("VALIDATION_ERROR", "Rien à modifier : remplissez au moins un champ.", 422);
          } catch (caught) {
            setLocalError(message(caught, "Formulaire invalide."));
            return;
          }
          setBusy(true);
          void act(body).then((done) => {
            if (done) form.reset();
            setBusy(false);
          });
        }}
      >
        {localError ? (
          <p role="alert" className={ALERT}>
            {localError}
          </p>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <SizeField id="adjStorage" label="Nouveau stockage" />
          <div>
            <label htmlFor="adjUsers" className={LABEL}>
              Nouveaux utilisateurs
            </label>
            <input id="adjUsers" name="adjUsers" type="text" inputMode="numeric" autoComplete="off" placeholder="Ex. 10" className={inputClass} />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="adjEnds" className={LABEL}>
              Nouvelle date de fin
            </label>
            <input id="adjEnds" name="adjEnds" type="date" className={inputClass} />
            <label className="mt-2 flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" name="removeEnd" className="size-[18px] accent-brand" /> Retirer la date de fin
            </label>
          </div>
          <div>
            <label htmlFor="adjReason" className={LABEL}>
              Motif (journal d&apos;audit)
            </label>
            <input id="adjReason" name="adjReason" maxLength={300} className={inputClass} />
          </div>
        </div>
        <div>
          <label htmlFor="adjNotes" className={LABEL}>
            Notes internes
          </label>
          <textarea id="adjNotes" name="adjNotes" rows={2} maxLength={1000} className="w-full rounded border border-line bg-white px-3 py-2 text-[15px]" />
        </div>
        <Button type="submit" disabled={busy} className="h-12">
          {busy ? "Enregistrement…" : "Enregistrer les changements"}
        </Button>
      </form>
    </Card>
  );
}

// ------------------------------------------------------------------ l'archive

function ArchiveForm({ detail, catalogue, act }: { detail: Detail; catalogue: Catalogue | null; act: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const archive = detail.archive;
  return (
    <Card aria-labelledby="archive-title" className="p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="archive-title" className="text-base font-medium text-ink">
          Abonnement d&apos;archive
        </h2>
        {archive ? <Badge tone={tone(archive.status)}>{subscriptionStatusLabel(archive.status)}</Badge> : <Badge>Aucun</Badge>}
      </div>
      <p className="mt-1 text-ink-2">
        {archive
          ? `${archive.tierCode ? codeLabel(archive.tierCode) : "Taille libre"} · ${formatBytes(archive.storageLimitBytes)}${archive.endsAt ? ` · jusqu'au ${formatDate(archive.endsAt)}` : ""}. L'archive est un stockage séparé de celui de l'offre.`
          : "L'archive est un stockage séparé de celui de l'offre. Réduire ou annuler ne supprime rien : les documents archivés restent téléchargeables."}
      </p>
      <form
        className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          setLocalError(null);
          let body: Record<string, unknown>;
          try {
            const tierCode = text(data, "tierCode");
            const storageLimitBytes = tierCode ? undefined : readSize(data, "archSize", "Taille");
            if (!tierCode && storageLimitBytes === undefined) throw new ApiError("VALIDATION_ERROR", "Choisissez un palier ou indiquez une taille.", 422);
            body = { tierCode, storageLimitBytes, status: text(data, "archStatus"), endsAt: endOfDay(String(data.get("archEnds") ?? "")) };
          } catch (caught) {
            setLocalError(message(caught, "Formulaire invalide."));
            return;
          }
          setBusy(true);
          void act(body).then((done) => {
            if (done) form.reset();
            setBusy(false);
          });
        }}
      >
        {localError ? (
          <p role="alert" className={`${ALERT} sm:col-span-2 lg:col-span-4`}>
            {localError}
          </p>
        ) : null}
        <div>
          <label htmlFor="tierCode" className={LABEL}>
            Palier
          </label>
          <select id="tierCode" name="tierCode" defaultValue="" className={`${SELECT} w-full`}>
            <option value="">Taille libre</option>
            {(catalogue?.archiveTiers ?? []).map((tier) => (
              <option key={tier.code} value={tier.code}>
                {tier.name}
                {tier.price !== null ? ` · ${formatFcfa(tier.price)}` : ""}
              </option>
            ))}
          </select>
        </div>
        <SizeField id="archSize" label="Taille libre" defaultUnit="Mo" hint="Ignorée si un palier est choisi." />
        <div>
          <label htmlFor="archStatus" className={LABEL}>
            Statut
          </label>
          <select id="archStatus" name="archStatus" defaultValue="ACTIVE" className={`${SELECT} w-full`}>
            <option value="ACTIVE">Actif</option>
            <option value="SUSPENDED">Suspendu</option>
            <option value="CANCELLED">Annulé</option>
          </select>
        </div>
        <div>
          <label htmlFor="archEnds" className={LABEL}>
            Fin (facultatif)
          </label>
          <input id="archEnds" name="archEnds" type="date" className={inputClass} />
        </div>
        <div className="sm:col-span-2 lg:col-span-4">
          <Button type="submit" disabled={busy} className="h-12">
            {busy ? "Enregistrement…" : archive ? "Modifier l'archive" : "Attribuer l'archive"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
