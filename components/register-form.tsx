"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { ApiError, api } from "@/lib/api";
import { safeNextPath } from "@/lib/navigation";

import { PasswordField } from "./password-field";
import { Button, Checkbox, TextField } from "./ui";

const ALERT = "rounded border border-bad bg-bad-soft px-3 py-2 text-sm text-bad";
const NOTICE = "rounded border border-ok bg-ok-soft px-3 py-2 text-sm text-ok";
const RESEND_SECONDS = 60;

/**
 * L'inscription, en deux temps, branchée sur l'API : le formulaire crée le compte et envoie un code à 6 chiffres par e-mail ; la saisie du
 * code vérifie l'adresse, puis on ouvre la session et on va au tableau de bord (ou à la page demandée par `?next=`, par exemple
 * l'acceptation d'une invitation). L'adresse peut être préremplie par `?email=` quand on arrive depuis une invitation.
 */
export function RegisterForm() {
  const router = useRouter();
  const emailField = useRef<HTMLInputElement>(null);
  const credentials = useRef<{ email: string; password: string } | null>(null);
  const [step, setStep] = useState<"form" | "code">("form");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  // Une adresse donnée dans le lien (invitation) est reprise dans le champ.
  useEffect(() => {
    const prefilled = new URLSearchParams(window.location.search).get("email");
    if (prefilled && emailField.current) emailField.current.value = prefilled;
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  async function submitForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    setError(null);
    if (password !== String(form.get("confirm") ?? "")) {
      setError("Les deux mots de passe ne sont pas identiques.");
      return;
    }
    const address = String(form.get("email") ?? "").trim();
    const name = `${String(form.get("firstName") ?? "").trim()} ${String(form.get("lastName") ?? "").trim()}`.trim();
    setBusy(true);
    try {
      await api("/auth/register", { method: "POST", body: { email: address, password, name } });
      credentials.current = { email: address, password };
      setEmail(address);
      setStep("code");
      setCooldown(RESEND_SECONDS);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible de créer le compte.");
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
    const saved = credentials.current;
    if (!saved) return;
    setBusy(true);
    setError(null);
    try {
      await api("/auth/verify-email", { method: "POST", body: { email: saved.email, code } });
      await api("/auth/login", { method: "POST", body: saved });
      credentials.current = null; // le mot de passe ne reste pas en mémoire une fois la session ouverte
      router.push(safeNextPath(window.location.search) ?? "/dashboard");
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible de vérifier le code.");
      setBusy(false);
    }
  }

  async function resend() {
    setError(null);
    setNotice(null);
    try {
      await api("/auth/resend-verification", { method: "POST", body: { email } });
      setNotice("Un nouveau code vient d'être envoyé.");
      setCooldown(RESEND_SECONDS);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Impossible de renvoyer le code.");
    }
  }

  if (step === "code") {
    return (
      <form onSubmit={submitCode} className="mt-8 space-y-5">
        <p className="text-ink">
          Un code à 6 chiffres a été envoyé à <span className="font-medium break-all">{email}</span>. Saisissez-le pour vérifier votre adresse. Pensez à regarder dans les indésirables.
        </p>
        {error ? (
          <p role="alert" className={ALERT}>
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className={NOTICE}>
            {notice}
          </p>
        ) : null}
        <TextField id="verification-code" name="code" label="Code de vérification" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} autoFocus required />
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <Button variant="text" onClick={() => void resend()} disabled={cooldown > 0}>
            {cooldown > 0 ? `Renvoyer le code (${cooldown} s)` : "Renvoyer le code"}
          </Button>
          <Button type="submit" className="px-6" disabled={busy}>
            {busy ? "Vérification…" : "Vérifier"}
          </Button>
        </div>
        <p className="text-sm text-ink-2">
          Mauvaise adresse ?{" "}
          <button type="button" className="font-medium text-brand hover:underline" onClick={() => { setStep("form"); setError(null); setNotice(null); }}>
            Recommencer
          </button>
        </p>
      </form>
    );
  }

  return (
    <form onSubmit={submitForm} className="mt-8 space-y-5">
      {error ? (
        <p role="alert" className={ALERT}>
          {error}
        </p>
      ) : null}
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField id="first-name" name="firstName" label="Prénom" autoComplete="given-name" required />
        <TextField id="last-name" name="lastName" label="Nom" autoComplete="family-name" required />
      </div>
      <div>
        <label htmlFor="email" className="mb-1.5 block text-sm font-medium text-ink">
          Adresse e-mail
        </label>
        <input
          ref={emailField}
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          className="h-12 w-full rounded border border-line bg-white px-3 text-[15px] text-ink placeholder:text-ink-2 hover:border-ink-2 focus:border-brand focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-brand"
        />
      </div>
      <PasswordField id="password" name="password" label="Mot de passe" autoComplete="new-password" minLength={10} hint="10 caractères au minimum." required />
      <PasswordField id="confirm" name="confirm" label="Confirmer le mot de passe" autoComplete="new-password" minLength={10} required />
      <Checkbox
        id="terms"
        name="terms"
        required
        label={
          <>
            J&apos;accepte les{" "}
            <Link href="#" className="font-medium text-brand hover:underline">
              conditions d&apos;utilisation
            </Link>
          </>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
        <Link href="/login" className="inline-flex h-9 items-center rounded px-3 text-sm font-medium text-brand hover:bg-brand-soft">
          Se connecter
        </Link>
        <Button type="submit" className="px-6" disabled={busy}>
          {busy ? "Création…" : "Créer mon compte"}
        </Button>
      </div>
    </form>
  );
}
