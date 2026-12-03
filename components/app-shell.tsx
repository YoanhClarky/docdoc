"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { formatBytes, planLabel } from "@/lib/api";
import { hasSeenOnboarding } from "@/lib/onboarding";

import { ArchiveIcon, CloseIcon, CreditCardIcon, FolderSharedIcon, GroupIcon, HelpIcon, HistoryIcon, HomeIcon, LogoutIcon, MenuIcon, PersonIcon, RocketIcon, SecurityIcon, ShareIcon } from "./icons";
import { LogoMark } from "./logo";
import { NotificationBell } from "./notification-bell";
import { Onboarding } from "./onboarding";
import { useSession } from "./session-provider";
import { SubscriptionBanner } from "./subscription-banner";
import { Avatar } from "./ui";

const NAV = [
  { href: "/dashboard", label: "Tableau de bord", Icon: HomeIcon },
  { href: "/onboarding", label: "Premiers pas", Icon: RocketIcon },
  { href: "/shared", label: "Partagés avec moi", Icon: FolderSharedIcon },
  { href: "/archive", label: "Archives", Icon: ArchiveIcon },
  { href: "/team", label: "Équipe", Icon: GroupIcon },
  { href: "/subscription", label: "Abonnement", Icon: CreditCardIcon },
  { href: "/profile", label: "Profil", Icon: PersonIcon },
] as const;

/** « Historique » : seulement pour le propriétaire et les administrateurs de l'organisation (permission activity.read, contrôlée par le serveur). */
const HISTORY_ITEM = { href: "/history", label: "Historique", Icon: HistoryIcon } as const;

/** « Partages externes » : les partages avec d'autres organisations, pour le propriétaire et les administrateurs (permission external_sharing.manage, contrôlée par le serveur). */
const EXTERNAL_ITEM = { href: "/external", label: "Partages externes", Icon: ShareIcon } as const;

/** L'entrée réservée au SUPER_ADMIN de la plateforme : les autres ne la voient pas (et le serveur refuserait de toute façon). */
const ADMIN_ITEM = { href: "/admin", label: "Administration", Icon: SecurityIcon } as const;
const isCurrent = (pathname: string, href: string) => pathname === href || ((href === "/admin" || href === "/external") && pathname.startsWith(href));

const ITEM =
  "group mr-3 flex h-12 items-center gap-6 rounded-r-full pr-4 pl-6 text-sm font-medium text-ink hover:bg-hover aria-[current=page]:bg-brand-soft aria-[current=page]:text-brand";
const ICON = "shrink-0 text-ink-2 group-aria-[current=page]:text-brand";

/**
 * La coque de tous les écrans connectés, sur le modèle de la maquette : une barre en haut (menu,
 * logo, titre de la page, aide, notifications, profil) et un menu à gauche dont l'élément actif a
 * une pastille bleue. Sur téléphone le menu devient un tiroir ; sur grand écran, le bouton le replie.
 * L'utilisateur et l'espace utilisé viennent de la session (voir session-provider.tsx).
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { session, logout } = useSession();
  const user = session.status === "ready" ? session.user : null;
  const usage = session.status === "ready" ? session.usage : null;
  const plan = session.status === "ready" ? session.plan : null;
  const [drawerOpen, setDrawerOpen] = useState(false); // tiroir, sur téléphone
  const [collapsed, setCollapsed] = useState(false); // menu replié, sur grand écran
  const menuButton = useRef<HTMLButtonElement>(null);
  const [tourOpen, setTourOpen] = useState(false); // la visite de bienvenue
  const userId = user?.id ?? null;
  const hasOrganization = session.status === "ready" && session.organization !== null;
  const inAdmin = pathname.startsWith("/admin");

  // La visite s'ouvre toute seule UNE fois par compte, une fois l'organisation connue (pas pendant la création de l'organisation, ni dans
  // l'administration de la plateforme), après un court instant pour que l'écran soit déjà posé. Le bouton d'aide la rouvre à tout moment.
  useEffect(() => {
    if (!userId || !hasOrganization || inAdmin || hasSeenOnboarding(userId)) return;
    const timer = setTimeout(() => setTourOpen(true), 700);
    return () => clearTimeout(timer);
  }, [userId, hasOrganization, inAdmin]);

  // La page « Premiers pas » peut rouvrir la visite guidée : elle le demande par cet événement (la visite appartient à cette coque).
  useEffect(() => {
    const open = () => setTourOpen(true);
    window.addEventListener("docdoc:open-tour", open);
    return () => window.removeEventListener("docdoc:open-tour", open);
  }, []);

  const canSeeHistory = session.status === "ready" && (session.organization?.role === "OWNER" || session.organization?.role === "ADMIN");
  const base = canSeeHistory ? [...NAV.slice(0, 4), HISTORY_ITEM, EXTERNAL_ITEM, ...NAV.slice(4)] : [...NAV];
  const items = user?.platformRole === "SUPER_ADMIN" ? [...base, ADMIN_ITEM] : base;
  // Un membre ouvre un partage reçu sans avoir l'entrée « Partages externes » dans son menu : l'écran garde pourtant son titre.
  const title = items.find((item) => isCurrent(pathname, item.href))?.label ?? (pathname.startsWith("/external") ? EXTERNAL_ITEM.label : "DocDoc");
  const percent = usage && usage.storage.limitBytes > 0 ? Math.min(100, Math.round((usage.storage.usedBytes / usage.storage.limitBytes) * 100)) : 0;

  // Échap ferme le tiroir et rend le focus au bouton qui l'a ouvert.
  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setDrawerOpen(false);
      menuButton.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  function toggleMenu() {
    // Le même bouton replie le menu sur grand écran et ouvre le tiroir sur téléphone.
    if (window.matchMedia("(min-width: 1024px)").matches) setCollapsed((value) => !value);
    else setDrawerOpen((value) => !value);
  }

  return (
    <>
      <a href="#main" className="skip-link">
        Aller au contenu
      </a>

      <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center border-b border-line bg-white">
        <div className="flex shrink-0 items-center gap-1 pr-2 pl-2 lg:w-64 lg:pl-3">
          <button
            ref={menuButton}
            type="button"
            onClick={toggleMenu}
            aria-label="Menu principal"
            aria-controls="sidebar"
            className="grid size-10 place-items-center rounded-full sm:size-12 text-ink-2 hover:bg-hover"
          >
            <MenuIcon />
          </button>
          <Link href="/dashboard" className="ml-1 inline-flex items-center gap-2.5 rounded" aria-label="DocDoc, tableau de bord">
            <LogoMark />
            <span className="text-[22px] leading-none font-medium tracking-tight text-ink-2 max-sm:sr-only">DocDoc</span>
          </Link>
        </div>
        <div className="hidden h-full border-l border-line lg:block" />

        <h1 className="min-w-0 flex-1 truncate px-3 text-lg text-ink lg:px-12">{title}</h1>

        <div className="flex shrink-0 items-center gap-1 pr-3 lg:pr-6">
          <button
            type="button"
            onClick={() => setTourOpen(true)}
            disabled={!user}
            aria-label="Aide : revoir la visite de bienvenue"
            title="Revoir la visite de bienvenue"
            className="grid size-10 place-items-center rounded-full sm:size-12 text-ink-2 hover:bg-hover disabled:opacity-50 max-sm:hidden"
          >
            <HelpIcon />
          </button>
          {user ? <NotificationBell /> : null}
          <Link href="/profile" aria-label={user ? `Profil de ${user.name}` : "Profil"} className="ml-1 grid size-10 place-items-center rounded-full sm:size-12 hover:bg-hover">
            <Avatar initials={user?.initials ?? "…"} />
          </Link>
        </div>
      </header>

      <div className="flex flex-1">
        {drawerOpen ? <div className="fixed inset-0 z-[35] bg-black/40 lg:hidden" onClick={() => setDrawerOpen(false)} aria-hidden="true" /> : null}

        {/* Fermé sur téléphone, le tiroir est « invisible » : ses liens ne reçoivent plus le focus du clavier. */}
        <nav
          id="sidebar"
          aria-label="Navigation principale"
          className={`z-40 flex w-64 shrink-0 flex-col border-r border-line bg-white py-2 transition-[transform,visibility] duration-200 max-lg:fixed max-lg:inset-y-0 max-lg:left-0 lg:sticky lg:top-16 lg:h-[calc(100dvh-4rem)] lg:overflow-y-auto ${
            drawerOpen ? "max-lg:translate-x-0 max-lg:shadow-xl" : "max-lg:invisible max-lg:-translate-x-full"
          } ${collapsed ? "lg:hidden" : ""}`}
        >
          <div className="mb-2 flex h-14 items-center justify-between pr-2 pl-4 lg:hidden">
            <span className="inline-flex items-center gap-2.5">
              <LogoMark />
              <span className="text-[22px] leading-none font-medium tracking-tight text-ink-2">DocDoc</span>
            </span>
            <button type="button" onClick={() => setDrawerOpen(false)} aria-label="Fermer le menu" className="grid size-12 place-items-center rounded-full text-ink-2 hover:bg-hover">
              <CloseIcon />
            </button>
          </div>

          <ul>
            {items.map(({ href, label, Icon }) => (
              <li key={href}>
                <Link href={href} aria-current={isCurrent(pathname, href) ? "page" : undefined} onClick={() => setDrawerOpen(false)} className={ITEM}>
                  <Icon className={ICON} />
                  {label}
                </Link>
              </li>
            ))}
          </ul>

          <hr className="my-2 border-line" />
          <button
            type="button"
            onClick={() => {
              setDrawerOpen(false);
              void logout();
            }}
            className={`${ITEM} w-[calc(100%-0.75rem)] text-left`}
          >
            <LogoutIcon className={ICON} />
            Se déconnecter
          </button>

          {usage ? (
            <div className="mt-auto px-6 pt-6 pb-4">
              <p className="text-xs font-medium text-ink">Stockage{plan ? ` · ${planLabel(plan)}` : ""}</p>
              <div
                role="progressbar"
                aria-label="Espace utilisé"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                className="mt-2 h-1 overflow-hidden rounded-full bg-line"
              >
                <div className="h-full rounded-full bg-brand" style={{ width: `${percent}%` }} />
              </div>
              <p className="mt-2 text-xs text-ink-2">
                {formatBytes(usage.storage.usedBytes)} utilisés sur {formatBytes(usage.storage.limitBytes)}
              </p>
            </div>
          ) : null}
        </nav>

        <main id="main" className="min-w-0 flex-1">
          <SubscriptionBanner />
          {children}
        </main>
      </div>

      {tourOpen && user ? <Onboarding onClose={() => setTourOpen(false)} /> : null}
    </>
  );
}
