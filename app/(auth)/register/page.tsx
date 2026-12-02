import type { Metadata } from "next";

import { RegisterForm } from "@/components/register-form";

export const metadata: Metadata = { title: "Créer un compte" };

export default function RegisterPage() {
  return (
    <>
      <h1 className="text-center text-2xl font-normal text-ink">Créer un compte</h1>
      <p className="mt-2 text-center text-base text-ink">pour partager et recevoir des fichiers</p>
      <RegisterForm />
    </>
  );
}
