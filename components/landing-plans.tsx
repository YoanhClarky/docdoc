"use client";

import { useEffect, useState } from "react";

import { api, formatBytes } from "@/lib/api";

import { CheckIcon } from "./icons";
import { Card } from "./ui";

interface CataloguePlan {
  code: string;
  name: string;
  price: number | null;
  currency: string;
  storageLimitBytes: number | null;
  maxUsers: number | null;
  features: string[];
}
interface Catalogue {
  plans: CataloguePlan[];
  seatPacks: Array<{ code: string; name: string; seats: number; price: number | null; currency: string }>;
  archiveTiers: Array<{ code: string; name: string; storageLimitBytes: number; price: number | null; currency: string }>;
  billingPeriod: string;
}

const NUMBER = new Intl.NumberFormat("fr-FR");
const money = (price: number, currency: string) => `${NUMBER.format(price)} ${currency === "XOF" ? "FCFA" : currency}`;

/**
 * Les offres, lues dans le catalogue public de l'API (`GET /plans`) : prix, stockage et nombre d'utilisateurs viennent de la même source que
 * celle qui limite réellement chaque organisation, jamais d'un texte écrit à la main ici. Une offre sans prix (Enterprise) est « sur devis ».
 * Si la lecture échoue, la section le dit simplement : le reste de la page n'en dépend pas.
 */
export function LandingPlans() {
  const [state, setState] = useState<{ status: "loading" } | { status: "error" } | { status: "ready"; catalogue: Catalogue }>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    api<Catalogue>("/plans")
      .then(({ data }) => alive && setState({ status: "ready", catalogue: data }))
      .catch(() => alive && setState({ status: "error" }));
    return () => {
      alive = false;
    };
  }, []);

  if (state.status === "loading") {
    return (
      <ul aria-hidden="true" className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((index) => (
          <li key={index} className="h-56 animate-pulse rounded-lg border border-line bg-surface" />
        ))}
      </ul>
    );
  }
  if (state.status === "error") {
    return <p className="mt-8 rounded-lg border border-line bg-surface px-4 py-6 text-center text-ink-2">Les offres ne s&apos;affichent pas pour le moment. Créez un compte : vous verrez l&apos;offre de départ de votre organisation.</p>;
  }

  const { plans, seatPacks, archiveTiers, billingPeriod } = state.catalogue;
  const period = billingPeriod === "MONTH" ? "par mois" : null;

  return (
    <div data-testid="landing-plans">
      <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {plans.map((plan) => (
          <li key={plan.code} data-plan={plan.code} className="gs-scroll">
            <Card className="flex h-full flex-col p-5 transition-shadow hover:shadow-md">
              <h3 className="text-base font-medium text-ink">{plan.name}</h3>
              <p className="mt-3 text-ink">
                {plan.price === null ? (
                  <span className="text-[24px] leading-8">Sur devis</span>
                ) : (
                  <>
                    <span className="text-[26px] leading-8">{money(plan.price, plan.currency)}</span>
                    {period ? <span className="ml-1 text-sm text-ink-2">{period}</span> : null}
                  </>
                )}
              </p>
              <ul className="mt-4 space-y-2 text-sm text-ink-2">
                <Line>{plan.storageLimitBytes === null ? "Stockage défini selon vos besoins" : `${formatBytes(plan.storageLimitBytes)} de stockage`}</Line>
                <Line>{plan.maxUsers === null ? "Nombre d'utilisateurs défini selon vos besoins" : `${plan.maxUsers} utilisateurs`}</Line>
                {plan.features.includes("EXTERNAL_SHARING") ? <Line>Partage avec d&apos;autres organisations</Line> : null}
              </ul>
            </Card>
          </li>
        ))}
      </ul>
      <div className="mt-6 grid gap-4 text-sm text-ink-2 md:grid-cols-2">
        {seatPacks.length > 0 ? (
          <p className="rounded-lg border border-line bg-surface px-4 py-3">
            <strong className="font-medium text-ink">Plus de monde dans l&apos;équipe ?</strong> Ajoutez des utilisateurs par lots :{" "}
            {seatPacks.map((pack, index) => (
              <span key={pack.code}>
                {index > 0 ? ", " : ""}
                {pack.seats} utilisateurs{pack.price === null ? "" : ` pour ${money(pack.price, pack.currency)}`}
              </span>
            ))}
            .
          </p>
        ) : null}
        {archiveTiers.length > 0 ? (
          <p className="rounded-lg border border-line bg-surface px-4 py-3">
            <strong className="font-medium text-ink">Une archive en option.</strong> Un espace séparé de votre stockage, à partir de {formatBytes(archiveTiers[0]!.storageLimitBytes)}, pour garder des fichiers sans occuper votre espace.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Line({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <li className="flex items-start gap-2">
      <CheckIcon width={18} height={18} className="mt-0.5 shrink-0 text-brand" />
      <span>{children}</span>
    </li>
  );
}
