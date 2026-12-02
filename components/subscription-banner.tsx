"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { subscriptionWarning } from "@/lib/api";

import { useSession } from "./session-provider";

/**
 * Le bandeau d'avertissement sur tous les écrans : l'abonnement se termine dans 7 jours ou moins, ou n'est plus actif (expiré, suspendu,
 * annulé). TOUS les membres le voient, avec un texte adapté : les administrateurs savent quoi faire, les autres préviennent un administrateur.
 * Il ne s'affiche pas sur la page « Abonnement » (elle a déjà le même message, en grand) ni dans l'administration de la plateforme.
 */
export function SubscriptionBanner() {
  const pathname = usePathname();
  const { session } = useSession();
  if (session.status !== "ready" || !session.organization || !session.subscription) return null;
  if (pathname === "/subscription" || pathname.startsWith("/admin")) return null;

  const canManage = session.organization.role === "OWNER" || session.organization.role === "ADMIN";
  const warning = subscriptionWarning(session.subscription, canManage);
  if (!warning) return null;

  const colors = warning.tone === "bad" ? "border-bad bg-bad-soft text-bad" : "border-warn/40 bg-warn-soft text-warn";
  return (
    <div role={warning.tone === "bad" ? "alert" : "status"} data-testid="subscription-banner" className={`flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-4 py-2.5 text-sm sm:px-6 lg:px-12 ${colors}`}>
      <p className="min-w-0 flex-1">{warning.text}</p>
      <Link href="/subscription" className="font-medium whitespace-nowrap underline underline-offset-2">
        Voir l&apos;abonnement
      </Link>
    </div>
  );
}
