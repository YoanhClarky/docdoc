"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { ApiError, api } from "@/lib/api";
import { safeNextPath } from "@/lib/navigation";

import { PasswordField } from "./password-field";
import { Button, TextField } from "./ui";

type LoginResponse = { user: { id: string } } | { twoFactorRequired: true; challengeToken: string };

/**
 * Le formulaire de connexion, branché sur l'API : `POST /auth/login` pose le cookie de session, puis on ouvre le tableau de
 * bord. Un compte avec double authentification passe par une seconde étape (le code de l'application, ou un code de secours).
 * Quelqu'un qui est déjà connecté est envoyé directement au tableau de bord.
 */
export function LoginForm() {
  const router = useRouter();
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api("/auth/me")
      .then(() => alive && router.replace(safeNextPath(window.location.search) ?? "/dashboard"))
      .catch(() => undefined); // pas de session : on reste sur la connexion
    return () => {
      alive = false;
    };
  }, [router]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      if (challenge) {
        await api("/auth/2fa/verify", { method: "POST", body: { challengeToken: challenge, code: String(form.get("code") ?? "").trim() } });
      } else {
        const { data } = await api<LoginResponse>("/auth/login", {
          method: "POST",
          body: { email: String(form.get("email") ?? "").trim(), password: String(form.get("password") ?? "") },
        });
        if ("twoFactorRequired" in data) {
          setChallenge(data.challengeToken);
          setBusy(false);
          return;
        }
      }
      router.push(safeNextPath(window.location.search) ?? "/dashboard");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Une erreur est survenue. Réessayez.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-8 space-y-5" noValidate={false}>
      {error ? (
        <p role="alert" className="rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
      ) : null}

      {challenge ? (
        <TextField
          id="code"
          name="code"
          label="Code de vérification"
          hint="Le code à 6 chiffres de votre application d'authentification, ou un code de secours."
          autoComplete="one-time-code"
          inputMode="numeric"
          autoFocus
          required
        />
      ) : (
        <>
          <TextField id="email" name="email" type="email" label="Adresse e-mail" autoComplete="email" placeholder="camille.martin@exemple.fr" required />
          <div>
            <PasswordField id="password" name="password" label="Mot de passe" autoComplete="current-password" required />
            <Link href="#" className="mt-1 inline-flex min-h-9 items-center rounded text-sm font-medium text-brand hover:underline">
              Mot de passe oublié ?
            </Link>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
        <Link href="/register" className="inline-flex h-9 items-center rounded px-3 text-sm font-medium text-brand hover:bg-brand-soft">
          Créer un compte
        </Link>
        <Button type="submit" className="px-6" disabled={busy}>
          {busy ? "Connexion…" : challenge ? "Vérifier" : "Se connecter"}
        </Button>
      </div>
    </form>
  );
}
