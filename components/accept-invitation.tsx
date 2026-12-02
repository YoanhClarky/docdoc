"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ApiError, api, roleLabel } from "@/lib/api";

import { Button } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";

type State =
  | { kind: "checking" }
  | { kind: "no-token" }
  | { kind: "anonymous"; token: string }
  | { kind: "ready"; token: string; name: string; email: string }
  | { kind: "done"; organization: string; role: string };

/**
 * La page ouverte par le lien de l'e-mail d'invitation (`/invitations/accept?token=...`). Sans session, elle propose de se connecter ou de
 * créer un compte, puis revient ici. Avec une session, un bouton accepte l'invitation : le serveur vérifie que le jeton est valable, qu'il
 * est destiné à l'adresse de CE compte, qu'il n'a pas servi et qu'il reste une place. Le jeton ne quitte jamais cette page.
 */
export function AcceptInvitation() {
  const [state, setState] = useState<State>({ kind: "checking" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const token = new URLSearchParams(window.location.search).get("token");
    if (!token) {
      setTimeout(() => alive && setState({ kind: "no-token" }), 0);
      return () => {
        alive = false;
      };
    }
    api<{ user: { name: string; email: string } }>("/auth/me")
      .then(({ data }) => alive && setState({ kind: "ready", token, name: data.user.name, email: data.user.email }))
      .catch(() => alive && setState({ kind: "anonymous", token }));
    return () => {
      alive = false;
    };
  }, []);

  async function accept(token: string) {
    setBusy(true);
    setError(null);
    try {
      const { data } = await api<{ organization: { name: string; role: string } }>("/invitations/accept", { method: "POST", body: { token } });
      setState({ kind: "done", organization: data.organization.name, role: data.organization.role });
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible d'accepter l'invitation.");
      setBusy(false);
    }
  }

  async function switchAccount() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.reload();
  }

  if (state.kind === "checking") return <p className="mt-8 text-center text-ink-2">Vérification…</p>;

  if (state.kind === "no-token") {
    return (
      <p role="alert" className={`mt-8 ${ALERT}`}>
        Ce lien d&apos;invitation est incomplet. Ouvrez-le depuis l&apos;e-mail que vous avez reçu.
      </p>
    );
  }

  if (state.kind === "anonymous") {
    const back = encodeURIComponent(`/invitations/accept?token=${encodeURIComponent(state.token)}`);
    return (
      <div className="mt-8 space-y-5">
        <p className="text-ink">Pour rejoindre l&apos;organisation, connectez-vous avec l&apos;adresse e-mail qui a reçu l&apos;invitation, ou créez un compte avec cette adresse.</p>
        <div className="flex flex-wrap gap-3">
          <Link href={`/login?next=${back}`} className="inline-flex h-9 items-center rounded bg-brand px-6 text-sm font-medium text-white hover:bg-brand-hover">
            Se connecter
          </Link>
          <Link href={`/register?next=${back}`} className="inline-flex h-9 items-center rounded border border-line px-6 text-sm font-medium text-brand hover:bg-brand-soft">
            Créer un compte
          </Link>
        </div>
      </div>
    );
  }

  if (state.kind === "done") {
    return (
      <div className="mt-8 space-y-5">
        <p role="status" className="rounded border border-ok bg-ok-soft px-3 py-2 text-ok">
          Vous avez rejoint « {state.organization} » en tant que {roleLabel(state.role).toLowerCase()}.
        </p>
        <a href="/dashboard" className="inline-flex h-9 items-center rounded bg-brand px-6 text-sm font-medium text-white hover:bg-brand-hover">
          Ouvrir mon tableau de bord
        </a>
      </div>
    );
  }

  return (
    <div className="mt-8 space-y-5">
      <p className="text-ink">
        Vous êtes connecté en tant que <span className="font-medium">{state.name}</span> (<span className="break-all">{state.email}</span>).
      </p>
      {error ? (
        <p role="alert" className={ALERT}>
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void accept(state.token)} disabled={busy} className="px-6">
          {busy ? "Un instant…" : "Accepter l'invitation"}
        </Button>
        <Button variant="text" onClick={() => void switchAccount()}>
          Ce n&apos;est pas mon compte
        </Button>
      </div>
    </div>
  );
}
