"use client";

import { useEffect, useState } from "react";

import { ApiError, api, formatDate, roleLabel, type InvitationItem, type InvitationStatus, type MemberItem, type SeatsInfo } from "@/lib/api";

import { Modal } from "./modal";
import { useSession } from "./session-provider";
import { TABLE, TD, TH, TR } from "./table-styles";
import { Badge, Button, Card, TextField } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const message = (caught: unknown, fallback: string) => (caught instanceof ApiError ? caught.message : fallback);

const STATUS: Record<InvitationStatus, { label: string; tone: "info" | "ok" | "neutral" | "warn" }> = {
  PENDING: { label: "En attente", tone: "info" },
  ACCEPTED: { label: "Acceptée", tone: "ok" },
  REVOKED: { label: "Annulée", tone: "neutral" },
  EXPIRED: { label: "Expirée", tone: "warn" },
};

/**
 * L'équipe de l'organisation : les membres (changer un rôle, retirer quelqu'un) et les invitations (inviter par e-mail, renvoyer,
 * annuler). Ce que l'écran propose suit les droits : le propriétaire change les rôles et retire les administrateurs et les membres ;
 * un administrateur invite et retire des membres ; un membre voit l'équipe. Le serveur contrôle chaque appel de toute façon.
 */
export function Team() {
  const { session } = useSession();
  if (session.status === "loading") return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Chargement…</div>;
  if (session.status === "error") return <div className="px-4 py-6 sm:px-6 lg:px-12">{session.message}</div>;
  if (!session.organization) return <div className="px-4 py-6 text-ink-2 sm:px-6 lg:px-12">Vous n&apos;avez pas encore d&apos;organisation : créez-la depuis le tableau de bord.</div>;
  return <TeamWorkspace organizationId={session.organization.id} organizationName={session.organization.name} role={session.organization.role} userId={session.user.id} />;
}

function TeamWorkspace({ organizationId, organizationName, role, userId }: { organizationId: string; organizationName: string; role: string; userId: string }) {
  const base = `/organizations/${organizationId}`;
  const isOwner = role === "OWNER";
  const canInvite = role === "OWNER" || role === "ADMIN";

  const [members, setMembers] = useState<MemberItem[] | null>(null);
  const [invitations, setInvitations] = useState<InvitationItem[]>([]);
  const [seats, setSeats] = useState<SeatsInfo | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState<MemberItem | null>(null);
  const [inviting, setInviting] = useState(false);

  const reload = () => setReloadKey((key) => key + 1);

  useEffect(() => {
    let alive = true;
    api<{ members: MemberItem[] }>(`${base}/members`)
      .then(({ data }) => alive && setMembers(data.members))
      .catch((caught: unknown) => {
        if (!alive) return;
        setMembers([]);
        setError(message(caught, "Impossible de charger l'équipe."));
      });
    if (canInvite) {
      api<{ invitations: InvitationItem[] }>(`${base}/invitations`)
        .then(({ data }) => alive && setInvitations(data.invitations))
        .catch(() => undefined);
    }
    if (isOwner) {
      // Le propriétaire seul peut lire l'abonnement : les places utilisées et disponibles.
      api<{ subscription: { seats: SeatsInfo } }>(`${base}/subscription`)
        .then(({ data }) => alive && setSeats(data.subscription.seats))
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, [base, canInvite, isOwner, reloadKey]);

  async function act(action: () => Promise<void>, success: string | null, fallback: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      if (success) setNotice(success);
      reload();
    } catch (caught) {
      setError(message(caught, fallback));
    }
  }

  /** Peut-on retirer cette personne ? Jamais soi-même ni le propriétaire ; un administrateur ne retire que des membres. */
  const canRemove = (member: MemberItem) => member.userId !== userId && member.role !== "OWNER" && (isOwner || (role === "ADMIN" && member.role === "MEMBER"));

  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-12 lg:py-8">
      <div>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Équipe</h2>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
          <span>Les personnes de « {organizationName} ».</span>
          {seats ? (
            <Badge tone={seats.members + seats.pendingInvitations >= seats.limit ? "warn" : "info"}>
              {seats.members + seats.pendingInvitations} sur {seats.limit} places occupées
            </Badge>
          ) : null}
        </p>
      </div>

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

      {canInvite ? (
        <Card aria-labelledby="invite-title" className="p-5 sm:p-6">
          <h2 id="invite-title" className="text-base font-medium text-ink">
            Inviter une personne
          </h2>
          <p className="mt-1 text-ink-2">Elle reçoit un lien par e-mail. Elle se connecte, ou crée un compte, avec cette adresse pour rejoindre l&apos;organisation. Une invitation en attente occupe une place.</p>
          <form
            className="mt-5 flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const data = new FormData(form);
              const email = String(data.get("email") ?? "").trim();
              setInviting(true);
              void act(
                async () => {
                  await api(`${base}/invitations`, { method: "POST", body: { email, role: String(data.get("role") ?? "MEMBER") } });
                  form.reset();
                },
                `Invitation envoyée à ${email}.`,
                "Impossible d'envoyer l'invitation.",
              ).finally(() => setInviting(false));
            }}
          >
            <TextField id="invite-email" name="email" type="email" label="Adresse e-mail" autoComplete="off" placeholder="prenom.nom@exemple.fr" required className="min-w-64 flex-1" />
            <div>
              <label htmlFor="invite-role" className="mb-1.5 block text-sm font-medium text-ink">
                Rôle
              </label>
              <select id="invite-role" name="role" defaultValue="MEMBER" className="h-12 rounded border border-line bg-white px-3 text-[15px]">
                <option value="MEMBER">{roleLabel("MEMBER")}</option>
                {isOwner ? <option value="ADMIN">{roleLabel("ADMIN")}</option> : null}
              </select>
            </div>
            <Button type="submit" disabled={inviting} className="h-12">
              {inviting ? "Envoi…" : "Envoyer l'invitation"}
            </Button>
          </form>
        </Card>
      ) : null}

      <Card aria-labelledby="members-title">
        <h2 id="members-title" className="px-4 py-3 text-base font-medium text-ink">
          Membres
        </h2>
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">Les membres de l&apos;organisation</caption>
            <thead>
              <tr className="border-t border-line">
                <th scope="col" className={`${TH} w-full`}>
                  Nom
                </th>
                <th scope="col" className={`${TH} hidden md:table-cell`}>
                  Adresse e-mail
                </th>
                <th scope="col" className={TH}>
                  Rôle
                </th>
                <th scope="col" className={`${TH} hidden lg:table-cell`}>
                  Depuis le
                </th>
                <th scope="col" className={TH}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members === null ? (
                <tr className={TR}>
                  <td colSpan={5} className={`${TD} text-ink-2`}>
                    Chargement…
                  </td>
                </tr>
              ) : null}
              {(members ?? []).map((member) => (
                <tr key={member.id} className={TR}>
                  <td className={`${TD} max-w-0`}>
                    <p className="break-words text-ink">
                      {member.name} {member.userId === userId ? <span className="text-ink-2">(vous)</span> : null}
                    </p>
                    <p className="text-xs break-all text-ink-2 md:hidden">{member.email ?? ""}</p>
                  </td>
                  <td className={`${TD} hidden break-all md:table-cell`}>{member.email ?? "—"}</td>
                  <td className={`${TD} whitespace-nowrap`}>
                    {isOwner && member.role !== "OWNER" ? (
                      <select
                        aria-label={`Rôle de ${member.name}`}
                        value={member.role}
                        onChange={(event) => {
                          const next = event.target.value;
                          void act(() => api(`${base}/members/${member.id}`, { method: "PATCH", body: { role: next } }).then(() => undefined), `Le rôle de ${member.name} est maintenant « ${roleLabel(next)} ».`, "Impossible de changer le rôle.");
                        }}
                        className="h-9 rounded border border-line bg-white px-2"
                      >
                        <option value="MEMBER">{roleLabel("MEMBER")}</option>
                        <option value="ADMIN">{roleLabel("ADMIN")}</option>
                      </select>
                    ) : (
                      <Badge tone={member.role === "OWNER" ? "warn" : "neutral"}>{roleLabel(member.role)}</Badge>
                    )}
                  </td>
                  <td className={`${TD} hidden whitespace-nowrap lg:table-cell`}>{formatDate(member.joinedAt)}</td>
                  <td className={`${TD} whitespace-nowrap text-right`}>
                    {canRemove(member) ? (
                      <Button variant="text" onClick={() => setRemoving(member)} aria-label={`Retirer ${member.name}`}>
                        Retirer
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {canInvite ? (
        <Card aria-labelledby="invitations-title">
          <h2 id="invitations-title" className="px-4 py-3 text-base font-medium text-ink">
            Invitations
          </h2>
          <div className="overflow-x-auto">
            <table className={TABLE}>
              <caption className="sr-only">L&apos;historique des invitations</caption>
              <thead>
                <tr className="border-t border-line">
                  <th scope="col" className={`${TH} w-full`}>
                    Adresse e-mail
                  </th>
                  <th scope="col" className={`${TH} hidden sm:table-cell`}>
                    Rôle
                  </th>
                  <th scope="col" className={TH}>
                    Statut
                  </th>
                  <th scope="col" className={`${TH} hidden md:table-cell`}>
                    Envoyée le
                  </th>
                  <th scope="col" className={TH}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {invitations.length === 0 ? (
                  <tr className={TR}>
                    <td colSpan={5} className={`${TD} py-6 text-center text-ink-2`}>
                      Aucune invitation pour l&apos;instant.
                    </td>
                  </tr>
                ) : null}
                {invitations.map((invitation) => (
                  <tr key={invitation.id} className={TR}>
                    <td className={`${TD} max-w-0 break-all`}>{invitation.email}</td>
                    <td className={`${TD} hidden whitespace-nowrap sm:table-cell`}>{roleLabel(invitation.role)}</td>
                    <td className={`${TD} whitespace-nowrap`}>
                      <Badge tone={STATUS[invitation.status].tone}>{STATUS[invitation.status].label}</Badge>
                    </td>
                    <td className={`${TD} hidden whitespace-nowrap md:table-cell`}>{formatDate(invitation.lastSentAt)}</td>
                    <td className={`${TD} whitespace-nowrap text-right`}>
                      {invitation.status === "PENDING" ? (
                        <div className="flex justify-end gap-1">
                          <Button
                            variant="text"
                            onClick={() => void act(() => api(`${base}/invitations/${invitation.id}/resend`, { method: "POST" }).then(() => undefined), `Invitation renvoyée à ${invitation.email}.`, "Impossible de renvoyer l'invitation.")}
                            aria-label={`Renvoyer l'invitation à ${invitation.email}`}
                          >
                            Renvoyer
                          </Button>
                          <Button
                            variant="text"
                            onClick={() => void act(() => api(`${base}/invitations/${invitation.id}`, { method: "DELETE" }).then(() => undefined), "Invitation annulée.", "Impossible d'annuler l'invitation.")}
                            aria-label={`Annuler l'invitation de ${invitation.email}`}
                          >
                            Annuler
                          </Button>
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : (
        <p className="text-ink-2">Seuls le propriétaire et les administrateurs peuvent inviter des personnes : demandez-leur si vous voulez ajouter quelqu&apos;un.</p>
      )}

      {removing ? (
        <RemoveDialog
          member={removing}
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await api(`${base}/members/${removing.id}`, { method: "DELETE" });
            setRemoving(null);
            setNotice(`${removing.name} ne fait plus partie de l'organisation.`);
            reload();
          }}
        />
      ) : null}
    </div>
  );
}

function RemoveDialog({ member, onClose, onConfirm }: { member: MemberItem; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Retirer cette personne ?" onClose={onClose}>
      <div className="space-y-4">
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        <p>
          <span className="font-medium">{member.name}</span> perdra l&apos;accès à l&apos;organisation et aux documents qu&apos;on avait partagés avec elle. Ses propres documents restent dans l&apos;organisation.
        </p>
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
                await onConfirm();
              } catch (caught) {
                setError(message(caught, "Impossible de retirer cette personne."));
                setBusy(false);
              }
            }}
          >
            {busy ? "Retrait…" : "Retirer"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
