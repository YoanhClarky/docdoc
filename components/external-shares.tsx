"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError, EXTERNAL_STATUS_LABELS, api, formatDate, formatDay, type ExternalShareItem, type ExternalShareStatus } from "@/lib/api";

import { DescriptionIcon, FolderIcon } from "./icons";
import { Modal } from "./modal";
import { useSession } from "./session-provider";
import { Badge, Button, ButtonLink, Card } from "./ui";

const SECTION = "px-4 py-6 sm:px-6 lg:px-12 lg:py-8";
const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";

const TONE: Record<ExternalShareStatus, "neutral" | "info" | "ok" | "warn"> = { PENDING: "warn", ACCEPTED: "ok", REJECTED: "neutral", REVOKED: "neutral", EXPIRED: "neutral" };
const noun = (share: ExternalShareItem) => (share.resource.type === "folder" ? "le dossier" : "le fichier");

/**
 * « Partages externes » : tout ce qui circule entre cette organisation et d'autres. Réservé au propriétaire et aux administrateurs (le serveur le
 * vérifie aussi). Trois choses : les demandes reçues, à accepter ou refuser (en choisissant qui, chez nous, verra le partage) ; ce qu'on a accepté,
 * qu'on ouvre ou qu'on quitte ; ce qu'on a envoyé, qu'on peut retirer à tout moment. L'identifiant de l'organisation est affiché en haut : c'est ce
 * qu'on communique à un partenaire pour qu'il nous propose un partage.
 */
export function ExternalShares() {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={SECTION}>{session.message}</div>;
  const organization = session.organization;
  if (!organization) return <div className={`${SECTION} text-ink-2`}>Vous n&apos;avez pas encore d&apos;organisation : créez-la depuis le tableau de bord.</div>;
  if (organization.role !== "OWNER" && organization.role !== "ADMIN") {
    return (
      <div className={SECTION}>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Partages externes</h2>
        <p className="mt-2 text-ink-2">
          Les partages avec d&apos;autres organisations sont gérés par le propriétaire et les administrateurs. Ceux qu&apos;ils ont ouverts à tous les membres apparaissent dans{" "}
          <Link href="/shared" className="text-brand underline underline-offset-2">
            Partagés avec moi
          </Link>
          .
        </p>
      </div>
    );
  }
  return <ExternalSharesScreen organizationId={organization.id} organizationName={organization.name} slug={organization.slug} />;
}

type Pending = { kind: "accept" | "reject" | "revoke" | "leave"; share: ExternalShareItem };

function ExternalSharesScreen({ organizationId, organizationName, slug }: Readonly<{ organizationId: string; organizationName: string; slug: string }>) {
  const base = `/organizations/${organizationId}/external-shares`;
  const [received, setReceived] = useState<ExternalShareItem[] | null>(null);
  const [sent, setSent] = useState<ExternalShareItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([api<{ shares: ExternalShareItem[] }>(`${base}?direction=received`), api<{ shares: ExternalShareItem[] }>(`${base}?direction=sent`)])
      .then(([inbox, outbox]) => {
        if (!alive) return;
        setReceived(inbox.data.shares);
        setSent(outbox.data.shares);
        setLoadError(null);
      })
      .catch((caught: unknown) => {
        if (!alive) return;
        setLoadError(caught instanceof ApiError ? caught.message : "Impossible de charger les partages.");
        setReceived((current) => current ?? []);
        setSent((current) => current ?? []);
      });
    return () => {
      alive = false;
    };
  }, [base, reloadKey]);

  async function copySlug() {
    try {
      await navigator.clipboard.writeText(slug);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false); // le presse-papiers n'est pas toujours autorisé : l'identifiant reste affiché, on peut le copier à la main
    }
  }

  async function confirm(audience: "ADMINS" | "ALL_MEMBERS") {
    if (!pending) return;
    const { kind, share } = pending;
    setActionError(null);
    setNotice(null);
    try {
      if (kind === "accept" || kind === "reject") {
        await api(`${base}/${share.id}/respond`, { method: "POST", body: kind === "accept" ? { accept: true, audience } : { accept: false } });
        setNotice(kind === "accept" ? `Partage accepté : « ${share.resource.name} » est ouvert en lecture seule jusqu'au ${formatDay(share.expiresAt)}.` : "Demande refusée.");
      } else {
        await api(`${base}/${share.id}`, { method: "DELETE" });
        setNotice(kind === "revoke" ? "Le partage est retiré : l'accès est coupé tout de suite." : "Vous avez quitté le partage.");
      }
      setPending(null);
      setReloadKey((key) => key + 1);
    } catch (caught) {
      setPending(null);
      setActionError(caught instanceof ApiError ? caught.message : "L'action n'a pas abouti.");
      setReloadKey((key) => key + 1); // l'état a peut-être changé entre-temps : on relit
    }
  }

  const requests = (received ?? []).filter((share) => share.status === "PENDING");
  const others = (received ?? []).filter((share) => share.status !== "PENDING");

  return (
    <div className={`${SECTION} space-y-6`}>
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Partages externes</h2>
        <p className="mt-1 max-w-3xl text-ink-2">
          Les dossiers et fichiers qui circulent entre « {organizationName} » et d&apos;autres organisations. Rien n&apos;est ouvert sans l&apos;accord des deux côtés : lecture seule, durée limitée (90 jours au plus), retrait possible à tout moment.
        </p>
      </div>

      <Card className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">Identifiant de votre organisation</p>
          <p className="text-xs text-ink-2">Donnez-le à un partenaire : il en a besoin pour vous proposer un partage.</p>
        </div>
        <code className="rounded bg-hover px-2 py-1 text-sm text-ink" data-testid="own-slug">
          {slug}
        </code>
        <Button variant="secondary" onClick={() => void copySlug()} aria-label="Copier l'identifiant de l'organisation">
          {copied ? "Copié" : "Copier"}
        </Button>
      </Card>

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {loadError ? (
          <p role="alert" className={ALERT}>
            {loadError}
          </p>
        ) : null}
        {actionError ? (
          <p role="alert" className={ALERT}>
            {actionError}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className={NOTICE}>
            {notice}
          </p>
        ) : null}
      </div>

      {requests.length > 0 ? (
        <Card aria-labelledby="external-requests-title">
          <h3 id="external-requests-title" className="px-4 py-3 text-base font-medium text-ink">
            Demandes reçues ({requests.length})
          </h3>
          <ul className="divide-y divide-line border-t border-line">
            {requests.map((share) => (
              <li key={share.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <Resource share={share} />
                <div className="min-w-0 flex-1">
                  <p className="text-ink">
                    <strong className="font-medium">{share.counterpart.name ?? "Une organisation"}</strong> vous propose {noun(share)} <span className="font-medium break-words">« {share.resource.name} »</span>
                  </p>
                  <p className="text-xs text-ink-2">
                    Reçu le {formatDate(share.createdAt)} · accès jusqu&apos;au {formatDay(share.expiresAt)}
                    {share.createdBy ? ` · envoyé par ${share.createdBy}` : ""}
                  </p>
                  {share.message ? (
                    <p className="mt-0.5 line-clamp-3 text-sm break-words text-ink-2 italic" title={share.message}>
                      « {share.message} »
                    </p>
                  ) : null}
                </div>
                <div className="flex items-center gap-1">
                  <Button onClick={() => setPending({ kind: "accept", share })} aria-label={`Accepter le partage de ${share.resource.name}`}>
                    Accepter
                  </Button>
                  <Button variant="text" onClick={() => setPending({ kind: "reject", share })} aria-label={`Refuser le partage de ${share.resource.name}`}>
                    Refuser
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card aria-labelledby="external-received-title">
        <h3 id="external-received-title" className="px-4 py-3 text-base font-medium text-ink">
          Partagés avec nous
        </h3>
        {received === null ? (
          <p className="border-t border-line px-4 py-6 text-ink-2">Chargement…</p>
        ) : others.length === 0 ? (
          <p className="border-t border-line px-4 py-6 text-ink-2">Aucune autre organisation ne partage quoi que ce soit avec vous pour le moment.</p>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {others.map((share) => (
              <li key={share.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <Resource share={share} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words text-ink">{share.resource.name}</p>
                  <p className="text-xs text-ink-2">
                    De {share.counterpart.name ?? "—"} · {share.status === "ACCEPTED" ? `jusqu'au ${formatDay(share.expiresAt)}` : EXTERNAL_STATUS_LABELS[share.status].toLowerCase()}
                    {share.status === "ACCEPTED" ? ` · visible par ${share.audience === "ALL_MEMBERS" ? "tous les membres" : "les administrateurs"}` : ""}
                  </p>
                </div>
                <Badge tone={TONE[share.status]}>{EXTERNAL_STATUS_LABELS[share.status]}</Badge>
                {share.status === "ACCEPTED" ? (
                  <div className="flex items-center gap-1">
                    <ButtonLink variant="secondary" href={`/external/view?share=${share.id}`} aria-label={`Ouvrir ${share.resource.name}`}>
                      Ouvrir
                    </ButtonLink>
                    <Button variant="text" onClick={() => setPending({ kind: "leave", share })} aria-label={`Quitter le partage de ${share.resource.name}`}>
                      Quitter
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card aria-labelledby="external-sent-title">
        <h3 id="external-sent-title" className="px-4 py-3 text-base font-medium text-ink">
          Envoyés par nous
        </h3>
        {sent === null ? (
          <p className="border-t border-line px-4 py-6 text-ink-2">Chargement…</p>
        ) : sent.length === 0 ? (
          <p className="border-t border-line px-4 py-6 text-ink-2">
            Vous n&apos;avez rien proposé à une autre organisation. Depuis le{" "}
            <Link href="/dashboard" className="text-brand underline underline-offset-2">
              tableau de bord
            </Link>
            , choisissez « Partager » sur un dossier ou un fichier, puis « Autre organisation ».
          </p>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {sent.map((share) => (
              <li key={share.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <Resource share={share} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words text-ink">{share.resource.name}</p>
                  <p className="text-xs text-ink-2">
                    Pour {share.counterpart.name ?? (share.counterpart.slug ? `l'identifiant « ${share.counterpart.slug} »` : "—")} · {share.status === "PENDING" || share.status === "ACCEPTED" ? `jusqu'au ${formatDay(share.expiresAt)}` : EXTERNAL_STATUS_LABELS[share.status].toLowerCase()}
                    {share.status === "ACCEPTED" ? (share.lastAccessAt ? ` · dernier accès le ${formatDate(share.lastAccessAt)}` : " · jamais ouvert") : ""}
                  </p>
                </div>
                <Badge tone={TONE[share.status]}>{EXTERNAL_STATUS_LABELS[share.status]}</Badge>
                {share.status === "PENDING" || share.status === "ACCEPTED" ? (
                  <Button variant="text" onClick={() => setPending({ kind: "revoke", share })} aria-label={`Retirer le partage de ${share.resource.name}`}>
                    Retirer
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {pending ? <ConfirmDialog pending={pending} onClose={() => setPending(null)} onConfirm={confirm} /> : null}
    </div>
  );
}

function Resource({ share }: Readonly<{ share: ExternalShareItem }>) {
  return (
    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded bg-brand-soft text-brand">
      {share.resource.type === "folder" ? <FolderIcon /> : <DescriptionIcon />}
    </span>
  );
}

/** Confirmer une réponse ou un retrait. En acceptant, on choisit aussi qui voit le partage chez nous (les administrateurs par défaut). */
function ConfirmDialog({ pending, onClose, onConfirm }: Readonly<{ pending: Pending; onClose: () => void; onConfirm: (audience: "ADMINS" | "ALL_MEMBERS") => Promise<void> }>) {
  const { kind, share } = pending;
  const [audience, setAudience] = useState<"ADMINS" | "ALL_MEMBERS">("ADMINS");
  const [busy, setBusy] = useState(false);
  const title = { accept: "Accepter le partage", reject: "Refuser la demande", revoke: "Retirer le partage", leave: "Quitter le partage" }[kind];
  const submitLabel = { accept: "Accepter", reject: "Refuser", revoke: "Retirer le partage", leave: "Quitter" }[kind];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    await onConfirm(audience); // l'écran se referme (ou affiche l'erreur) ; ce composant est alors démonté
    setBusy(false);
  }

  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {kind === "accept" ? (
          <>
            <p className="text-ink">
              <strong className="font-medium">{share.counterpart.name ?? "Cette organisation"}</strong> partage {noun(share)} <span className="font-medium break-words">« {share.resource.name} »</span> avec vous, en lecture seule, jusqu&apos;au {formatDay(share.expiresAt)}. Elle pourra
              le retirer à tout moment, et vous aussi.
            </p>
            <fieldset>
              <legend className="mb-1.5 text-sm font-medium text-ink">Qui, chez vous, pourra le voir et le télécharger ?</legend>
              <div className="space-y-2">
                <label className="flex cursor-pointer items-start gap-3 rounded border border-line px-3 py-2.5 hover:bg-hover">
                  <input type="radio" name="audience" checked={audience === "ADMINS"} onChange={() => setAudience("ADMINS")} className="mt-0.5 size-[18px] accent-brand" />
                  <span>
                    <span className="block font-medium text-ink">Les administrateurs seulement</span>
                    <span className="block text-xs text-ink-2">Le propriétaire et les administrateurs. Recommandé.</span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded border border-line px-3 py-2.5 hover:bg-hover">
                  <input type="radio" name="audience" checked={audience === "ALL_MEMBERS"} onChange={() => setAudience("ALL_MEMBERS")} className="mt-0.5 size-[18px] accent-brand" />
                  <span>
                    <span className="block font-medium text-ink">Tous les membres de l&apos;organisation</span>
                    <span className="block text-xs text-ink-2">Apparaît dans « Partagés avec moi » pour chacun.</span>
                  </span>
                </label>
              </div>
            </fieldset>
          </>
        ) : null}
        {kind === "reject" ? (
          <p className="text-ink">
            Refuser la proposition de <strong className="font-medium">{share.counterpart.name ?? "cette organisation"}</strong> pour {noun(share)} « {share.resource.name} » ? Rien ne sera ouvert, et l&apos;organisation sera prévenue.
          </p>
        ) : null}
        {kind === "revoke" ? (
          <p className="text-ink">
            Retirer le partage de « {share.resource.name} » ? {share.status === "ACCEPTED" ? "L'accès est coupé tout de suite pour l'autre organisation, qui en est prévenue." : "La proposition est annulée."}
          </p>
        ) : null}
        {kind === "leave" ? (
          <p className="text-ink">
            Quitter le partage de « {share.resource.name} » ? Plus personne chez vous n&apos;y aura accès, et {share.counterpart.name ?? "l'organisation"} en sera prévenue. Pour le retrouver, elle devra le proposer de nouveau.
          </p>
        ) : null}
        <div className="flex items-center justify-end gap-2">
          <Button variant="text" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" variant={kind === "accept" ? "primary" : kind === "reject" ? "secondary" : "danger"} disabled={busy}>
            {busy ? "…" : submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
