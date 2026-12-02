"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useSession } from "../session-provider";

const TABS = [
  { href: "/admin", label: "Organisations" },
  { href: "/admin/users", label: "Comptes" },
  { href: "/admin/audit", label: "Journal d'audit" },
] as const;

const isCurrent = (pathname: string, href: string) => (href === "/admin" ? pathname === "/admin" || pathname.startsWith("/admin/organization") : pathname === href);

const MESSAGE = "px-4 py-6 sm:px-6 lg:px-12";

/**
 * Qui peut voir l'administration ? Renvoie ce qu'il faut afficher À LA PLACE de l'écran (chargement, accès réservé, double authentification
 * à activer), ou `null` quand la personne est SUPER_ADMIN avec la double authentification : l'écran peut alors se monter et appeler l'API.
 * Chaque écran d'administration s'arrête là tant que ce n'est pas `null` : aucun appel d'administration ne part avant. Ce n'est qu'un
 * confort d'affichage, le serveur refuse de toute façon chaque appel (rôle relu en base, double authentification vérifiée).
 */
export function useAdminBlock(): React.ReactNode {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${MESSAGE} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={MESSAGE}>{session.message}</div>;
  if (session.user.platformRole !== "SUPER_ADMIN") {
    return (
      <div className={MESSAGE}>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Accès réservé</h2>
        <p className="mt-2 text-ink-2">Cette partie est réservée aux administrateurs de la plateforme.</p>
      </div>
    );
  }
  if (!session.user.twoFactorEnabled) {
    return (
      <div className={MESSAGE}>
        <h2 className="text-[22px] leading-7 font-normal text-ink">Double authentification requise</h2>
        <p className="mt-2 max-w-2xl text-ink-2">
          L&apos;administration de la plateforme n&apos;est ouverte qu&apos;aux comptes protégés par la double authentification. Activez-la depuis votre{" "}
          <Link href="/profile" className="text-brand underline underline-offset-2">
            profil
          </Link>
          , puis revenez ici.
        </p>
      </div>
    );
  }
  return null;
}

/** Les onglets de l'administration, montrés au seul SUPER_ADMIN. Le contenu de chaque écran reste monté (la page est statique) et se garde lui-même. */
export function AdminFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { session } = useSession();
  const allowed = session.status === "ready" && session.user.platformRole === "SUPER_ADMIN" && session.user.twoFactorEnabled;

  return (
    <div>
      {allowed ? (
        <nav aria-label="Administration" className="flex gap-1 overflow-x-auto border-b border-line px-4 sm:px-6 lg:px-12">
          {TABS.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={isCurrent(pathname, tab.href) ? "page" : undefined}
              className="-mb-px border-b-2 border-transparent px-4 py-3 text-sm font-medium whitespace-nowrap text-ink-2 hover:text-ink aria-[current=page]:border-brand aria-[current=page]:text-brand"
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      ) : null}
      {children}
    </div>
  );
}
