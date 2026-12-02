import type { Metadata } from "next";

import { LoginForm } from "@/components/login-form";

export const metadata: Metadata = { title: "Connexion" };

export default function LoginPage() {
  return (
    <>
      <h1 className="text-center text-2xl font-normal text-ink">Connexion</h1>
      <p className="mt-2 text-center text-base text-ink">pour accéder à DocDoc</p>
      <LoginForm />
    </>
  );
}
