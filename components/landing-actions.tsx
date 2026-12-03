"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ButtonLink } from "./ui";

/**
 * Les boutons de la page d'accueil, selon la session : une personne déjà connectée voit « Ouvrir mon espace » ; les autres, « Créer un compte » et
 * « Se connecter ». La page est servie sans savoir qui la lit (elle est la même pour tous et reste indexable) : par défaut on montre les boutons
 * d'inscription, puis ils se changent si une session existe. Rien n'est écrit : c'est une simple lecture de `/auth/me`.
 */
export function LandingActions({ where }: Readonly<{ where: "header" | "hero" | "band" }>) {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/v1/auth/me", { credentials: "same-origin", cache: "no-store" })
      .then((response) => alive && setSignedIn(response.ok))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const large = where === "header" ? "" : "h-11! px-6! text-[15px]!";

  if (signedIn) {
    return (
      <ButtonLink href="/dashboard" variant={where === "band" ? "secondary" : "primary"} className={large}>
        Ouvrir mon espace
      </ButtonLink>
    );
  }
  if (where === "header") {
    return (
      <div className="flex items-center gap-1 sm:gap-2">
        <ButtonLink href="/login" variant="text">
          Se connecter
        </ButtonLink>
        <ButtonLink href="/register">Créer un compte</ButtonLink>
      </div>
    );
  }
  if (where === "band") {
    return (
      <div className="flex flex-wrap items-center justify-center gap-3">
        <ButtonLink href="/register" variant="secondary" className={large}>
          Créer un compte
        </ButtonLink>
        <Link href="/login" className="rounded px-3 py-2 text-[15px] font-medium text-white underline underline-offset-4 hover:bg-white/10">
          Se connecter
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ButtonLink href="/register" className={large}>
        Créer un compte
      </ButtonLink>
      <ButtonLink href="/login" variant="secondary" className={large}>
        Se connecter
      </ButtonLink>
    </div>
  );
}
