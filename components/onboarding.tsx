"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { formatBytes, formatDay } from "@/lib/api";
import { markOnboardingSeen } from "@/lib/onboarding";

import { CloseIcon } from "./icons";
import { useSession } from "./session-provider";
import { Button } from "./ui";

/* ------------------------------------------------------------------ les illustrations (SVG animé, couleurs du thème) */

const CLOUD = "M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z";
const BELL = "M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z";

function DocShape({ x, y, delay, className }: Readonly<{ x: number; y: number; delay: string; className: string }>) {
  return (
    <g className={className} style={{ animationDelay: delay }}>
      <rect x={x} y={y} width="20" height="26" rx="3" className="fill-white stroke-brand" strokeWidth="1.5" />
      <path d={`M${x + 4} ${y + 8}h12M${x + 4} ${y + 13}h12M${x + 4} ${y + 18}h7`} className="stroke-brand/60" strokeWidth="1.5" strokeLinecap="round" />
    </g>
  );
}

function Person({ x, y, delay }: Readonly<{ x: number; y: number; delay: string }>) {
  return (
    <g className="ob-pop" style={{ animationDelay: delay }}>
      <circle cx={x} cy={y} r="16" className="fill-white stroke-brand" strokeWidth="1.5" />
      <circle cx={x} cy={y - 4} r="5" className="fill-brand" />
      <path d={`M${x - 9} ${y + 10}c1-6 4-8 9-8s8 2 9 8`} className="fill-brand" />
    </g>
  );
}

/** Étape 1 : un nuage qui flotte, des fichiers qui y tombent. */
function ArtWelcome() {
  return (
    <svg viewBox="0 0 240 150" className="h-full w-full" role="img" aria-label="Un nuage dans lequel tombent des fichiers">
      <ellipse cx="120" cy="138" rx="58" ry="5" className="fill-brand/10" />
      <DocShape x={80} y={10} delay="0s" className="ob-drop" />
      <DocShape x={110} y={4} delay="0.8s" className="ob-drop" />
      <DocShape x={140} y={12} delay="1.6s" className="ob-drop" />
      <g className="ob-float">
        <g transform="translate(60 30) scale(5)">
          <path d={CLOUD} className="fill-white stroke-brand" strokeWidth="0.45" />
        </g>
        <path d="M96 100c8 6 40 6 48 0" className="stroke-brand/40" strokeWidth="2" strokeLinecap="round" fill="none" />
      </g>
    </svg>
  );
}

/** Étape 2 : un fichier qui monte dans le nuage, une barre de progression qui se remplit. */
function ArtUpload() {
  return (
    <svg viewBox="0 0 240 150" className="h-full w-full" role="img" aria-label="Un fichier monte vers le nuage pendant que la barre de progression se remplit">
      <g transform="translate(78 6) scale(3.5)">
        <path d={CLOUD} className="fill-white stroke-brand" strokeWidth="0.55" />
      </g>
      <path d="M120 66V40M109 51l11-11 11 11" pathLength={1} className="ob-draw stroke-brand" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <DocShape x={110} y={86} delay="0.4s" className="ob-rise" />
      <rect x="40" y="130" width="160" height="8" rx="4" className="fill-hover" />
      <rect x="40" y="130" width="160" height="8" rx="4" className="ob-fill fill-brand" style={{ "--ob-fill": 0.78 } as React.CSSProperties} />
    </svg>
  );
}

/** Étape 3 : un fichier partagé avec des personnes, et la cloche qui sonne. */
function ArtShare() {
  return (
    <svg viewBox="0 0 240 150" className="h-full w-full" role="img" aria-label="Un fichier partagé avec trois personnes, la cloche des notifications sonne">
      <path d="M104 68L56 44M136 68L184 44M120 106V114" pathLength={1} className="ob-draw stroke-brand/50" strokeWidth="2" strokeLinecap="round" fill="none" />
      <rect x="100" y="52" width="40" height="52" rx="5" className="fill-white stroke-brand" strokeWidth="2" />
      <path d="M108 66h24M108 76h24M108 86h14" className="stroke-brand/60" strokeWidth="2" strokeLinecap="round" />
      <Person x={44} y={40} delay="0.3s" />
      <Person x={196} y={40} delay="0.6s" />
      <Person x={120} y={128} delay="0.9s" />
      <g transform="translate(198 82)">
        <circle cx="12" cy="12" r="9" className="ob-pulse fill-brand/30" />
        <g className="ob-ring">
          <path d={BELL} className="fill-brand" />
        </g>
        <circle cx="19" cy="5" r="4" className="fill-bad" />
      </g>
    </svg>
  );
}

/** Étape 4 : le stockage qui se remplit, à la hauteur réelle quand elle est connue. */
function ArtStorage({ fill }: Readonly<{ fill: number }>) {
  return (
    <svg viewBox="0 0 240 150" className="h-full w-full" role="img" aria-label="Une jauge de stockage qui se remplit">
      <rect x="30" y="40" width="180" height="70" rx="12" className="fill-white stroke-brand" strokeWidth="2" />
      <rect x="46" y="60" width="148" height="16" rx="8" className="fill-hover" />
      <rect x="46" y="60" width="148" height="16" rx="8" className="ob-fill fill-brand" style={{ "--ob-fill": fill } as React.CSSProperties} />
      <path d="M46 94h60M46 100h38" className="stroke-line" strokeWidth="3" strokeLinecap="round" />
      <circle cx="188" cy="98" r="9" className="ob-pulse fill-ok/40" />
      <circle cx="188" cy="98" r="4" className="fill-ok" />
      <g className="ob-float">
        <g transform="translate(94 4) scale(2)">
          <path d={CLOUD} className="fill-brand-soft stroke-brand" strokeWidth="0.7" />
        </g>
      </g>
    </svg>
  );
}

/* ------------------------------------------------------------------ la visite */

interface Step {
  key: string;
  title: string;
  art: React.ReactNode;
  body: React.ReactNode;
}

/**
 * La visite de bienvenue, centrée sur le stockage : envoyer, partager, suivre son espace. Elle s'ouvre toute seule à la première visite
 * de chaque compte (voir app-shell.tsx), et se rouvre par le bouton d'aide. Le texte s'adapte au rôle : le propriétaire et les administrateurs
 * voient leurs chiffres et l'équipe, un simple membre ne voit que la date de fin de l'abonnement. Fermer, passer ou terminer la marque comme vue.
 * Les mouvements sont de légères animations CSS, coupées pour qui préfère moins de mouvement.
 */
export function Onboarding({ onClose }: Readonly<{ onClose: () => void }>) {
  const { session } = useSession();
  const dialog = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<"next" | "prev">("next");

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) {
      element.showModal();
      primary.current?.focus();
    }
  }, []);

  if (session.status !== "ready") return null;
  const { user, organization, usage, plan, subscription } = session;
  const canManage = organization?.role === "OWNER" || organization?.role === "ADMIN";
  const used = usage ? usage.storage.usedBytes : null;
  const limit = usage ? usage.storage.limitBytes : null;
  const realFill = used !== null && limit !== null && limit > 0 ? Math.min(1, Math.max(0.04, used / limit)) : 0.42; // sans chiffres : une jauge d'illustration
  const endLine = subscription?.endsAt ? `Fin de l'abonnement de l'organisation : ${formatDay(subscription.endsAt)}.` : null;

  const steps: Step[] = [
    {
      key: "welcome",
      title: `Bienvenue, ${user.firstName}`,
      art: <ArtWelcome />,
      body: (
        <p>
          Voici votre espace de stockage sécurisé{organization ? ` pour « ${organization.name} »` : ""}. En quelques secondes, voyons comment envoyer, partager et suivre vos fichiers.
        </p>
      ),
    },
    {
      key: "upload",
      title: "Envoyez vos fichiers",
      art: <ArtUpload />,
      body: (
        <p>
          Glissez-déposez vos fichiers sur le tableau de bord, ou utilisez « Importer un fichier » : jusqu&apos;à 5 Go par fichier, avec une barre de progression pour chaque envoi. Rangez-les dans des dossiers, cochez plusieurs éléments pour les déplacer, les copier, les supprimer ou les télécharger d&apos;un coup en ZIP : la place d&apos;un fichier supprimé est libérée tout de suite.
        </p>
      ),
    },
    {
      key: "share",
      title: "Vous décidez qui voit quoi",
      art: <ArtShare />,
      body: (
        <p>
          Un fichier reste privé tant que vous ne le partagez pas. Partagez-le avec une ou plusieurs personnes de votre organisation : elles le voient, le téléchargent et reçoivent une notification dans la cloche. Ce qu&apos;on partage avec vous est dans « Partagés avec moi ».
          {canManage ? " Comme administrateur, vous voyez tous les fichiers de l'organisation." : ""}
        </p>
      ),
    },
    {
      key: "storage",
      title: "Gardez un œil sur votre espace",
      art: <ArtStorage fill={realFill} />,
      body: (
        <div className="space-y-2">
          {used !== null && limit !== null ? (
            <p>
              Vous avez utilisé <strong className="font-medium text-ink">{formatBytes(used)}</strong> sur <strong className="font-medium text-ink">{formatBytes(limit)}</strong>
              {plan ? ` (forfait ${plan.name})` : ""}.
            </p>
          ) : (
            <p>La place disponible dépend de l&apos;abonnement de votre organisation.</p>
          )}
          {endLine ? <p>{endLine}</p> : null}
          <p>
            {canManage
              ? "Retrouvez l'offre, les limites, la date de fin et l'historique dans « Abonnement », et invitez votre équipe depuis « Équipe »."
              : "Cette date et l'état de l'abonnement sont dans « Abonnement » : vous êtes prévenu quand elle approche."}
          </p>
          <p>
            <Link href="/onboarding" onClick={() => dialog.current?.close()} className="font-medium text-brand underline underline-offset-2 hover:text-brand-hover">
              Voir le guide « Premiers pas »
            </Link>{" "}
            pour aller plus loin : dossiers, partage, archives.
          </p>
        </div>
      ),
    },
  ];

  const step = steps[index]!;
  const last = index === steps.length - 1;

  const go = (next: number) => {
    setDirection(next > index ? "next" : "prev");
    setIndex(Math.min(steps.length - 1, Math.max(0, next)));
  };
  /** Fermer passe toujours par <dialog>.close() : l'événement `close` (aussi déclenché par Échap) marque la visite comme vue. */
  const finish = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      aria-labelledby="onboarding-title"
      onClose={() => {
        markOnboardingSeen(user.id);
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialog.current) finish(); // un clic sur le fond ferme
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight" && !last) go(index + 1);
        if (event.key === "ArrowLeft" && index > 0) go(index - 1);
      }}
      className="ob-dialog m-auto max-h-[94dvh] w-[min(94vw,32rem)] overflow-hidden rounded-xl border border-line bg-white p-0 text-ink shadow-2xl"
    >
      <div className="relative bg-brand-soft">
        <button type="button" onClick={finish} aria-label="Fermer la visite" className="absolute top-2 right-2 z-10 grid size-10 place-items-center rounded-full text-ink-2 hover:bg-white/70">
          <CloseIcon />
        </button>
        <div key={`${step.key}-art`} className="mx-auto h-44 max-w-sm px-6 pt-4">
          {step.art}
        </div>
      </div>

      <div className="max-h-[48dvh] overflow-y-auto px-6 pt-5 pb-4">
        <div key={step.key} className={direction === "next" ? "ob-slide-next" : "ob-slide-prev"} aria-live="polite">
          <p className="text-xs font-medium tracking-wide text-brand uppercase">
            Étape {index + 1} sur {steps.length}
          </p>
          <h2 id="onboarding-title" className="mt-1 text-[22px] leading-7 font-normal text-ink">
            {step.title}
          </h2>
          <div className="mt-2 text-[15px] leading-6 text-ink-2">{step.body}</div>
        </div>
      </div>

      <div className="flex items-center gap-3 border-t border-line px-4 py-3">
        {last ? null : (
          <Button variant="text" onClick={finish}>
            Passer
          </Button>
        )}
        <div className="mx-auto flex items-center gap-2" role="group" aria-label="Étapes de la visite">
          {steps.map((entry, position) => (
            <button
              key={entry.key}
              type="button"
              onClick={() => go(position)}
              aria-label={`Étape ${position + 1} : ${entry.title}`}
              aria-current={position === index ? "step" : undefined}
              className={`h-2 rounded-full transition-all duration-300 ${position === index ? "w-6 bg-brand" : "w-2 bg-line hover:bg-ink-2"}`}
            />
          ))}
        </div>
        <div className="flex items-center gap-2">
          {index > 0 ? (
            <Button variant="secondary" onClick={() => go(index - 1)}>
              Précédent
            </Button>
          ) : null}
          <Button ref={primary} onClick={() => (last ? finish() : go(index + 1))}>
            {last ? "Commencer" : "Suivant"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
