import type { Metadata } from "next";
import Link from "next/link";

import { PasswordField } from "@/components/password-field";
import { StaticForm } from "@/components/static-form";
import { Button, TextField } from "@/components/ui";

export const metadata: Metadata = { title: "Connexion" };

export default function LoginPage() {
  return (
    <>
      <h1 className="text-center text-2xl font-normal text-ink">Connexion</h1>
      <p className="mt-2 text-center text-base text-ink">pour accéder à DocDoc</p>

      {/* Gabarit : aucun compte n'est vérifié, le bouton mène simplement au tableau de bord. */}
      <StaticForm to="/dashboard" className="mt-8 space-y-5">
        <TextField id="email" name="email" type="email" label="Adresse e-mail" autoComplete="email" placeholder="camille.martin@exemple.fr" required />
        <div>
          <PasswordField id="password" name="password" label="Mot de passe" autoComplete="current-password" required />
          <Link href="#" className="mt-1 inline-flex min-h-9 items-center rounded text-sm font-medium text-brand hover:underline">
            Mot de passe oublié ?
          </Link>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4">
          <Link href="/register" className="inline-flex h-9 items-center rounded px-3 text-sm font-medium text-brand hover:bg-brand-soft">
            Créer un compte
          </Link>
          <Button type="submit" className="px-6">
            Se connecter
          </Button>
        </div>
      </StaticForm>
    </>
  );
}
