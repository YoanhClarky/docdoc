"use client";

import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";

/**
 * Un formulaire de gabarit : il ne fait rien d'autre que d'empêcher l'envoi réel et, si `to` est
 * donné, d'aller à cet écran (la connexion mène au tableau de bord). Le navigateur contrôle quand
 * même les champs `required` et les adresses e-mail avant. À remplacer par une vraie action quand
 * il y aura un serveur.
 */
export function StaticForm({ to, children, ...props }: Omit<ComponentProps<"form">, "onSubmit" | "action"> & { to?: string }) {
  const router = useRouter();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (to) router.push(to);
      }}
      {...props}
    >
      {children}
    </form>
  );
}
