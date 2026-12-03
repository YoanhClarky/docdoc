import Link from "next/link";

import { Logo } from "@/components/logo";

/**
 * Le cadre des écrans d'authentification : un fond gris très clair, une carte blanche à filet fin
 * (comme les cartes de la maquette) et les liens de bas de page. Le contenu est celui de chaque écran.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        <div className="w-full max-w-[440px]">
          <div className="mb-6 flex justify-center">
            <Link href="/" aria-label="DocDoc, accueil">
              <Logo />
            </Link>
          </div>
          <div className="rounded-lg border border-line bg-white px-6 py-8 sm:px-10 sm:py-10">{children}</div>
        </div>
      </main>
      <footer className="flex flex-wrap items-center justify-center gap-x-6 gap-y-1 px-4 pb-8 text-xs text-ink-2">
        <span>Français</span>
        <a href="#" className="rounded px-1 py-2 hover:text-ink hover:underline">
          Aide
        </a>
        <a href="#" className="rounded px-1 py-2 hover:text-ink hover:underline">
          Confidentialité
        </a>
        <a href="#" className="rounded px-1 py-2 hover:text-ink hover:underline">
          Conditions
        </a>
      </footer>
    </div>
  );
}
