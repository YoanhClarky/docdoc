import type { Metadata } from "next";
import Link from "next/link";
import type { CSSProperties } from "react";

import { LandingActions } from "@/components/landing-actions";
import { LandingPlans } from "@/components/landing-plans";
import { ArtArchive, ArtExternal, ArtFolders, ArtHero, ArtSearch, ArtSecurity, ArtVisibility } from "@/components/getting-started-art";
import { ArrowDropDownIcon, CheckIcon } from "@/components/icons";
import { Logo } from "@/components/logo";

export const metadata: Metadata = {
  title: { absolute: "DocDoc : vos fichiers, partagés simplement" },
  description: "DocDoc range, protège et partage les documents de votre organisation : fichiers privés par défaut, partage choisi, archives, double authentification.",
};

const stagger = (index: number, base = 0) => ({ "--gs-delay": `${base + index * 0.1}s` }) as CSSProperties;

const FEATURES = [
  { key: "folders", art: <ArtFolders />, title: "Rangez, retrouvez", text: "Des dossiers et des sous-dossiers, le glisser-déposer, la recherche dans tous les dossiers, et le téléchargement d'une sélection d'un coup en ZIP." },
  { key: "visibility", art: <ArtVisibility />, title: "Privé par défaut", text: "Un fichier reste privé tant que vous ne le partagez pas. Choisissez qui le voit à l'envoi, pour un fichier ou un dossier entier ; les personnes choisies sont prévenues." },
  { key: "external", art: <ArtExternal />, title: "Partagez avec d'autres organisations", text: "Proposez un dossier à une autre organisation : elle doit accepter, c'est en lecture seule, pour 90 jours au plus, et vous le retirez quand vous voulez." },
  { key: "archive", art: <ArtArchive />, title: "Archivez sans encombrer", text: "Les fichiers archivés quittent votre stockage et occupent un espace d'archive séparé. Ils restent téléchargeables, et se restaurent en un clic." },
  { key: "history", art: <ArtSearch />, title: "Gardez la trace", text: "L'historique des opérations dit qui a envoyé, téléchargé, déplacé, partagé ou supprimé quoi, et quand." },
  { key: "security", art: <ArtSecurity />, title: "Pensé pour la sécurité", text: "Double authentification, droits selon le rôle (propriétaire, administrateur, membre), données isolées d'une organisation à l'autre, téléchargements par adresses signées de courte durée." },
];

const STEPS = [
  { title: "Créez votre organisation", text: "Inscrivez-vous avec votre e-mail (un code de vérification vous est envoyé), puis donnez un nom à votre organisation. Elle démarre avec l'offre Starter, pour un mois." },
  { title: "Invitez votre équipe", text: "Invitez par e-mail, avec le rôle de votre choix : administrateur ou membre. Chaque personne a son compte, et vos données restent isolées de celles des autres organisations." },
  { title: "Envoyez et partagez", text: "Déposez vos fichiers, rangez-les, et choisissez qui les voit. Vous gardez la main : un partage se retire tout de suite." },
];

const QUESTIONS = [
  { question: "Mes fichiers sont-ils privés ?", answer: "Oui. Un fichier reste privé tant que vous ne le partagez pas : seuls vous et les administrateurs de votre organisation le voient. Chaque organisation est isolée des autres." },
  { question: "Où sont stockés les fichiers ?", answer: "Sur Amazon S3. L'envoi se fait directement depuis votre navigateur, et un téléchargement passe par une adresse signée qui ne dure que quelques secondes." },
  { question: "Puis-je partager avec une autre organisation ?", answer: "Oui, avec l'offre Business ou supérieure : vous proposez un dossier ou un fichier à une autre organisation, elle doit accepter, c'est en lecture seule et pour 90 jours au plus, et vous pouvez le retirer à tout moment. Toutes les offres peuvent recevoir un partage." },
  { question: "Quelle taille de fichier puis-je envoyer ?", answer: "Jusqu'à 5 Go par fichier. La place disponible dépend de l'offre de votre organisation." },
  { question: "Comment passer à une autre offre ?", answer: "Les paiements se font hors de la plateforme : après règlement, un administrateur de DocDoc attribue ou renouvelle l'offre de votre organisation." },
];

/**
 * La page d'accueil de DocDoc, publique : ce que fait le produit, comment commencer, les offres, quelques réponses. Elle est la même pour tout le
 * monde et rendue à l'avance (indexable) ; seuls les boutons (selon la session) et les offres (lues dans le catalogue de l'API) se complètent dans
 * le navigateur. Les couleurs et les animations sont celles du reste de DocDoc (globals.css), coupées pour qui préfère moins de mouvement.
 * Rien n'est inventé : chaque phrase décrit ce que l'application fait réellement.
 */
export default function Home() {
  return (
    <>
      <a href="#contenu" className="skip-link">
        Aller au contenu
      </a>

      <header className="sticky top-0 z-30 border-b border-line bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Link href="/" aria-label="DocDoc, accueil" className="rounded">
            <Logo />
          </Link>
          <nav aria-label="Sections" className="ml-6 hidden items-center gap-1 text-sm md:flex">
            {[
              ["#fonctions", "Fonctions"],
              ["#fonctionnement", "Comment ça marche"],
              ["#offres", "Offres"],
              ["#questions", "Questions"],
            ].map(([href, label]) => (
              <a key={href} href={href} className="rounded px-3 py-2 font-medium text-ink-2 hover:bg-hover hover:text-ink">
                {label}
              </a>
            ))}
          </nav>
          <div className="ml-auto">
            <LandingActions where="header" />
          </div>
        </div>
      </header>

      <main id="contenu" className="flex-1">
        {/* ------------------------------------------------------------ l'accueil */}
        <section aria-labelledby="accueil-titre" className="bg-linear-to-b from-brand-soft to-white">
          <div className="mx-auto grid max-w-6xl items-center gap-8 px-4 py-12 sm:px-6 md:grid-cols-[1.1fr_1fr] md:py-20">
            <div>
              <p className="gs-reveal text-xs font-medium tracking-wide text-brand uppercase">Gestion de documents pour les organisations</p>
              <h1 id="accueil-titre" className="gs-reveal mt-3 text-[34px] leading-[42px] font-normal text-ink sm:text-[46px] sm:leading-[54px]" style={stagger(1)}>
                Vos fichiers,
                <br />
                <span className="text-brand">partagés simplement.</span>
              </h1>
              <p className="gs-reveal mt-5 max-w-xl text-[17px] leading-7 text-ink-2" style={stagger(2)}>
                DocDoc range, protège et partage les documents de votre organisation. Chaque fichier reste privé tant que vous ne décidez pas de le partager, et vous gardez la main à tout moment.
              </p>
              <div className="gs-reveal mt-8" style={stagger(3)}>
                <LandingActions where="hero" />
              </div>
              <ul className="gs-reveal mt-8 space-y-2 text-sm text-ink-2" style={stagger(4)}>
                {["Données isolées d'une organisation à l'autre", "Double authentification", "Fichiers stockés sur Amazon S3"].map((line) => (
                  <li key={line} className="flex items-center gap-2">
                    <span className="grid size-5 place-items-center rounded-full bg-ok-soft text-ok">
                      <CheckIcon width={14} height={14} />
                    </span>
                    {line}
                  </li>
                ))}
              </ul>
            </div>
            <div className="gs-reveal mx-auto w-full max-w-md rounded-2xl border border-line bg-white p-4 shadow-sm" style={stagger(2, 0.2)}>
              <div className="h-64 sm:h-72">
                <ArtHero />
              </div>
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------------ les fonctions */}
        <section id="fonctions" aria-labelledby="fonctions-titre" className="scroll-mt-20 px-4 py-14 sm:px-6 md:py-20">
          <div className="mx-auto max-w-6xl">
            <h2 id="fonctions-titre" className="gs-scroll text-center text-[28px] leading-9 font-normal text-ink">
              Tout ce qu&apos;il faut pour vos documents
            </h2>
            <p className="gs-scroll mx-auto mt-2 max-w-2xl text-center text-ink-2">Les fonctions essentielles, sans rien de superflu.</p>
            <ul className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => (
                <li key={feature.key} data-feature={feature.key} className="gs-scroll">
                  <article className="flex h-full flex-col overflow-hidden rounded-lg border border-line bg-white transition-shadow hover:shadow-md">
                    <div className="h-40 bg-brand-soft px-6 pt-3">{feature.art}</div>
                    <div className="p-5">
                      <h3 className="text-base font-medium text-ink">{feature.title}</h3>
                      <p className="mt-1.5 text-sm leading-5 text-ink-2">{feature.text}</p>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ------------------------------------------------------------ comment ça marche */}
        <section id="fonctionnement" aria-labelledby="fonctionnement-titre" className="scroll-mt-20 bg-surface px-4 py-14 sm:px-6 md:py-20">
          <div className="mx-auto max-w-6xl">
            <h2 id="fonctionnement-titre" className="gs-scroll text-center text-[28px] leading-9 font-normal text-ink">
              Prêt en trois étapes
            </h2>
            <ol className="mt-10 grid gap-6 md:grid-cols-3">
              {STEPS.map((step, index) => (
                <li key={step.title} data-step={index + 1} className="gs-scroll relative">
                  <div className="h-full rounded-lg border border-line bg-white p-6">
                    <span className="ob-pop grid size-10 place-items-center rounded-full bg-brand text-lg font-medium text-white" style={{ animationDelay: `${0.2 + index * 0.25}s` }}>
                      {index + 1}
                    </span>
                    <h3 className="mt-4 text-base font-medium text-ink">{step.title}</h3>
                    <p className="mt-1.5 text-sm leading-5 text-ink-2">{step.text}</p>
                  </div>
                  {index < STEPS.length - 1 ? (
                    <svg viewBox="0 0 40 8" aria-hidden="true" className="absolute top-12 -right-7 hidden h-2 w-8 md:block">
                      <path d="M0 4H40" className="gs-flow stroke-brand/60" strokeWidth="2" strokeLinecap="round" fill="none" />
                    </svg>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ------------------------------------------------------------ les offres */}
        <section id="offres" aria-labelledby="offres-titre" className="scroll-mt-20 px-4 py-14 sm:px-6 md:py-20">
          <div className="mx-auto max-w-6xl">
            <h2 id="offres-titre" className="gs-scroll text-center text-[28px] leading-9 font-normal text-ink">
              Des offres selon la taille de votre équipe
            </h2>
            <p className="gs-scroll mx-auto mt-2 max-w-2xl text-center text-ink-2">Toute nouvelle organisation démarre avec l&apos;offre Starter, pour un mois.</p>
            <LandingPlans />
          </div>
        </section>

        {/* ------------------------------------------------------------ les questions */}
        <section id="questions" aria-labelledby="questions-titre" className="scroll-mt-20 bg-surface px-4 py-14 sm:px-6 md:py-20">
          <div className="mx-auto max-w-3xl">
            <h2 id="questions-titre" className="gs-scroll text-center text-[28px] leading-9 font-normal text-ink">
              Questions fréquentes
            </h2>
            <div className="gs-scroll mt-8 overflow-hidden rounded-lg border border-line bg-white">
              {QUESTIONS.map((entry) => (
                <details key={entry.question} className="group border-b border-line last:border-b-0">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-medium text-ink hover:bg-hover [&::-webkit-details-marker]:hidden">
                    {entry.question}
                    <ArrowDropDownIcon className="shrink-0 text-ink-2 transition-transform duration-200 group-open:rotate-180" />
                  </summary>
                  <p className="px-5 pb-4 text-sm leading-5 text-ink-2">{entry.answer}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ------------------------------------------------------------ l'appel final */}
        <section aria-labelledby="appel-titre" className="bg-brand px-4 py-14 text-center text-white sm:px-6 md:py-20">
          <div className="mx-auto max-w-2xl">
            <h2 id="appel-titre" className="gs-scroll text-[28px] leading-9 font-normal">
              Prêt à ranger vos fichiers ?
            </h2>
            <p className="gs-scroll mt-2 text-white/85">Créez votre organisation et envoyez votre premier fichier en quelques minutes.</p>
            <div className="gs-scroll mt-7">
              <LandingActions where="band" />
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-line bg-white px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-ink-2">
          <Link href="/" aria-label="DocDoc, accueil" className="rounded">
            <Logo />
          </Link>
          <nav aria-label="Accès" className="flex items-center gap-1">
            <Link href="/login" className="rounded px-3 py-2 hover:bg-hover hover:text-ink">
              Se connecter
            </Link>
            <Link href="/register" className="rounded px-3 py-2 hover:bg-hover hover:text-ink">
              Créer un compte
            </Link>
          </nav>
        </div>
      </footer>
    </>
  );
}
