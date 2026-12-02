import type { Metadata } from "next";
import Link from "next/link";

import { PasswordField } from "@/components/password-field";
import { StaticForm } from "@/components/static-form";
import { Button, Checkbox, TextField } from "@/components/ui";

export const metadata: Metadata = { title: "Créer un compte" };

export default function RegisterPage() {
  return (
    <>
      <h1 className="text-center text-2xl font-normal text-ink">Créer un compte</h1>
      <p className="mt-2 text-center text-base text-ink">pour partager et recevoir des fichiers</p>

      {/* Gabarit : aucun compte n'est créé, le bouton mène simplement au tableau de bord. */}
      <StaticForm to="/dashboard" className="mt-8 space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField id="first-name" name="firstName" label="Prénom" autoComplete="given-name" required />
          <TextField id="last-name" name="lastName" label="Nom" autoComplete="family-name" required />
        </div>
        <TextField id="email" name="email" type="email" label="Adresse e-mail" autoComplete="email" required />
        <PasswordField id="password" name="password" label="Mot de passe" autoComplete="new-password" minLength={8} hint="8 caractères au minimum." required />
        <PasswordField id="confirm" name="confirm" label="Confirmer le mot de passe" autoComplete="new-password" minLength={8} required />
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
          <Button type="submit" className="px-6">
            Créer mon compte
          </Button>
        </div>
      </StaticForm>
    </>
  );
}
