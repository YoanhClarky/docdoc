"use client";

import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";

import { api, type DocumentItem, type FolderItem, type InvitationItem, type MemberItem, type Usage } from "@/lib/api";

import { ArtArchive, ArtExternal, ArtFolders, ArtHero, ArtSearch, ArtSecurity, ArtVisibility } from "./getting-started-art";
import { ArrowDropDownIcon, CheckIcon } from "./icons";
import { useSession } from "./session-provider";
import { Badge, Button, ButtonLink, Card } from "./ui";

const SECTION = "px-4 py-6 sm:px-6 lg:px-12 lg:py-8";
const stagger = (index: number, base = 0) => ({ "--gs-delay": `${base + index * 0.08}s` }) as CSSProperties;

/** Ce que l'on sait de l'espace, lu auprès de l'API : de quoi cocher les étapes. Une lecture qui échoue compte pour « rien de fait » (on ne bloque jamais la page). */
interface Facts {
  documents: number;
  sharedDocuments: number;
  folders: number;
  members: number;
  invitations: number;
}

interface Task {
  key: string;
  title: string;
  text: string;
  href: string;
  cta: string;
  done: boolean;
}

/**
 * « Premiers pas » : le guide d'accueil de DocDoc, en une page. En haut, la progression ; puis une liste d'étapes qui se coche TOUTE SEULE d'après l'état
 * réel de l'espace (un fichier envoyé, un dossier créé, un collègue invité, un fichier partagé, un fichier archivé, la double authentification) ; puis une
 * carte animée par grande fonction ; puis quelques réponses. Le contenu suit le rôle : un simple membre ne voit pas ce qui est réservé au propriétaire et
 * aux administrateurs. Rien ici n'écrit quoi que ce soit : ce sont des liens vers les écrans où l'on agit, et le serveur contrôle les droits de toute façon.
 * Les animations sont du CSS pur (globals.css), coupées pour qui préfère moins de mouvement.
 */
export function GettingStarted() {
  const { session } = useSession();
  if (session.status === "loading") return <div className={`${SECTION} text-ink-2`}>Chargement…</div>;
  if (session.status === "error") return <div className={SECTION}>{session.message}</div>;
  const organization = session.organization;
  if (!organization) return <div className={`${SECTION} text-ink-2`}>Vous n&apos;avez pas encore d&apos;organisation : créez-la depuis le tableau de bord, puis revenez ici.</div>;
  return <Guide organizationId={organization.id} organizationName={organization.name} role={organization.role} userId={session.user.id} firstName={session.user.firstName} twoFactor={session.user.twoFactorEnabled} usage={session.usage} />;
}

function Guide({
  organizationId,
  organizationName,
  role,
  userId,
  firstName,
  twoFactor,
  usage,
}: Readonly<{ organizationId: string; organizationName: string; role: string; userId: string; firstName: string; twoFactor: boolean; usage: Usage | null }>) {
  const base = `/organizations/${organizationId}`;
  const manager = role === "OWNER" || role === "ADMIN";
  const [facts, setFacts] = useState<Facts | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.allSettled([
      api<{ documents: DocumentItem[] }>(`${base}/documents?pageSize=100`),
      api<{ members: MemberItem[] }>(`${base}/members`),
      manager ? api<{ folders: FolderItem[] }>(`${base}/folders`) : Promise.resolve(null),
      manager ? api<{ invitations: InvitationItem[] }>(`${base}/invitations`) : Promise.resolve(null),
    ]).then(([documents, members, folders, invitations]) => {
      if (!alive) return;
      setFacts({
        // Les fichiers que CETTE personne a envoyés (la liste montre aussi ce qu'on a partagé avec elle, qui ne compte pas).
        documents: documents.status === "fulfilled" ? documents.value.data.documents.filter((item) => item.createdBy?.id === userId).length : 0,
        sharedDocuments: documents.status === "fulfilled" ? documents.value.data.documents.filter((item) => (item.shareCount ?? 0) > 0).length : 0,
        folders: folders.status === "fulfilled" && folders.value ? folders.value.data.folders.length : 0,
        members: members.status === "fulfilled" ? members.value.data.members.length : 0,
        invitations: invitations.status === "fulfilled" && invitations.value ? invitations.value.data.invitations.length : 0,
      });
    });
    return () => {
      alive = false;
    };
  }, [base, manager, userId]);

  const archived = usage?.documents.archived ?? 0;
  const archiveActive = manager && usage?.archive?.status === "ACTIVE";
  const alone = facts !== null && facts.members <= 1;

  const tasks: Task[] = facts
    ? [
        { key: "upload", title: "Envoyer un premier fichier", text: "Glissez-le sur le tableau de bord ou utilisez « Importer un fichier ». Il reste privé tant que vous ne le partagez pas.", href: "/dashboard", cta: "Envoyer un fichier", done: facts.documents > 0 || archived > 0 },
        ...(manager
          ? [
              { key: "folder", title: "Créer un dossier", text: "Un dossier range ses fichiers et ses sous-dossiers, et se partage d'un coup. Choisissez « Nouveau dossier » sur le tableau de bord.", href: "/dashboard", cta: "Créer un dossier", done: facts.folders > 0 },
              { key: "invite", title: "Inviter un collègue", text: "Invitez par e-mail, avec le rôle de votre choix : administrateur ou membre. Une invitation en attente occupe une place de l'offre.", href: "/team", cta: "Inviter", done: facts.members > 1 || facts.invitations > 0 },
            ]
          : []),
        {
          key: "share",
          title: "Partager un fichier",
          text: alone ? "Une fois un collègue dans l'organisation, choisissez avec qui partager : seules les personnes choisies le voient, en plus des administrateurs." : "Choisissez avec qui partager, à l'envoi ou plus tard avec « Partager » : seules les personnes choisies le voient, en plus des administrateurs.",
          href: alone && manager ? "/team" : "/dashboard",
          cta: alone && manager ? "Inviter d'abord" : "Partager un fichier",
          done: facts.sharedDocuments > 0,
        },
        ...(archiveActive ? [{ key: "archive", title: "Archiver un fichier", text: "L'archive est un espace à part : un fichier archivé libère de la place dans votre offre. Choisissez « Archiver » sur une ligne du tableau de bord.", href: "/dashboard", cta: "Archiver", done: archived > 0 }] : []),
        { key: "twofa", title: "Protéger votre compte", text: "Activez la double authentification : un code à six chiffres en plus du mot de passe, depuis une application d'authentification.", href: "/profile", cta: "Activer", done: twoFactor },
      ]
    : [];

  const doneCount = tasks.filter((task) => task.done).length;
  const ratio = tasks.length > 0 ? doneCount / tasks.length : 0;
  const allDone = tasks.length > 0 && doneCount === tasks.length;

  const cards = [
    {
      key: "folders",
      art: <ArtFolders />,
      title: "Rangez vos fichiers",
      text: manager
        ? "Créez des dossiers et des sous-dossiers, puis glissez un fichier (ou toute une sélection) sur un dossier pour l'y ranger. Téléchargez une sélection d'un coup en ZIP."
        : "Rangez vos fichiers dans les dossiers de l'organisation en les glissant dessus, et téléchargez une sélection d'un coup en ZIP.",
      href: "/dashboard",
      cta: "Ouvrir le tableau de bord",
    },
    {
      key: "visibility",
      art: <ArtVisibility />,
      title: "Vous décidez qui voit quoi",
      text: `Un fichier est privé tant que vous ne le partagez pas : choisissez les personnes à l'envoi, ou plus tard avec « Partager », pour un fichier ou un dossier entier. Elles sont notifiées, voient et téléchargent, sans rien modifier.${manager ? " Le propriétaire et les administrateurs voient tous les fichiers." : ""}`,
      href: "/shared",
      cta: "Partagés avec moi",
    },
    ...(manager
      ? [
          {
            key: "external",
            art: <ArtExternal />,
            title: "Partagez avec une autre organisation",
            text: "Proposez un dossier ou un fichier avec l'identifiant d'une autre organisation. Elle doit accepter ; c'est en lecture seule, pour 90 jours au plus, et vous le retirez quand vous voulez. Envoyer demande l'offre Business ou supérieure ; recevoir est possible avec toutes les offres.",
            href: "/external",
            cta: "Partages externes",
            badge: "Propriétaire et administrateurs",
          },
          {
            key: "archive",
            art: <ArtArchive />,
            title: "Archivez ce que vous gardez",
            text: "Un fichier archivé quitte votre stockage, qui retrouve sa place, et occupe l'espace d'archive, un abonnement à part. Il reste téléchargeable ; restaurez-le pour le renommer ou le déplacer.",
            href: "/archive",
            cta: "Archives",
            badge: "Propriétaire et administrateurs",
          },
        ]
      : []),
    {
      key: "search",
      art: <ArtSearch />,
      title: "Retrouvez et suivez",
      text: `Cherchez par nom dans tous les dossiers, filtrez par type, auteur ou date, triez les colonnes.${manager ? " L'historique dit qui a envoyé, téléchargé, déplacé, partagé ou supprimé quoi." : ""}`,
      href: manager ? "/history" : "/dashboard",
      cta: manager ? "Historique" : "Tableau de bord",
    },
    {
      key: "security",
      art: <ArtSecurity />,
      title: "Protégez votre compte",
      text: "Activez la double authentification dans votre profil : un code à six chiffres en plus du mot de passe. Les droits dépendent de votre rôle, et chaque organisation reste isolée des autres.",
      href: "/profile",
      cta: "Mon profil",
    },
  ];

  const answers = [
    { question: "Quelle taille de fichier puis-je envoyer ?", answer: "Jusqu'à 5 Go par fichier, avec une barre de progression pour chaque envoi. Ce qui compte, c'est la place qui reste dans l'abonnement de votre organisation." },
    { question: "Où voir ma place restante et la date de fin de l'abonnement ?", answer: "Dans « Abonnement ». Tous les membres voient l'état et la date de fin, et une bannière prévient 7 jours avant. Le propriétaire et les administrateurs voient aussi l'offre, les limites et l'historique." },
    { question: "Je ne retrouve plus un fichier", answer: "Tapez son nom dans la recherche du tableau de bord : elle cherche dans tous les dossiers. Un fichier archivé est dans « Archives », et ce qu'on a partagé avec vous est dans « Partagés avec moi »." },
    { question: "Que devient un fichier supprimé ?", answer: "La place est libérée tout de suite. Le fichier reste récupérable par le support pendant une courte période, puis il est effacé." },
  ];

  return (
    <div className={`${SECTION} mx-auto max-w-5xl space-y-8`}>
      {/* ------------------------------------------------------------ l'accueil */}
      <section aria-labelledby="gs-title" className="gs-reveal overflow-hidden rounded-xl border border-line bg-brand-soft">
        <div className="grid items-center gap-2 p-5 sm:p-8 md:grid-cols-[1fr_20rem]">
          <div>
            <p className="text-xs font-medium tracking-wide text-brand uppercase">Premiers pas</p>
            <h2 id="gs-title" className="mt-1 text-[26px] leading-8 font-normal text-ink">
              {allDone ? `Tout est en place, ${firstName} !` : `Bienvenue sur DocDoc, ${firstName}`}
            </h2>
            <p className="mt-2 max-w-xl text-[15px] leading-6 text-ink-2">
              {allDone
                ? `Vous avez fait le tour de l'essentiel pour « ${organizationName} ». Cette page reste là si vous voulez revoir une fonction.`
                : `Voici comment tirer le meilleur de l'espace de « ${organizationName} » : envoyer, ranger, partager et garder vos fichiers en sécurité. Les étapes ci-dessous se cochent toutes seules.`}
            </p>

            <div className="mt-5 max-w-md">
              <div className="flex items-baseline justify-between text-sm">
                <span className="font-medium text-ink">Votre progression</span>
                <span className="text-ink-2" data-testid="gs-progress-text">
                  {facts ? `${doneCount} sur ${tasks.length}` : "…"}
                </span>
              </div>
              <div role="progressbar" aria-label="Progression des premiers pas" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} className="mt-2 h-2.5 overflow-hidden rounded-full bg-white">
                <div key={doneCount} className={`ob-fill h-full rounded-full ${allDone ? "bg-ok" : "bg-brand"}`} style={{ "--ob-fill": ratio } as CSSProperties} />
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-2">
              <ButtonLink href="/dashboard">Aller au tableau de bord</ButtonLink>
              <Button variant="secondary" onClick={() => window.dispatchEvent(new Event("docdoc:open-tour"))}>
                Revoir la visite guidée
              </Button>
            </div>
          </div>
          <div className="mx-auto h-44 w-full max-w-xs md:h-52">
            <ArtHero />
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------ la liste d'étapes */}
      <section aria-labelledby="gs-steps-title" className="gs-reveal" style={stagger(1, 0.1)}>
        <h2 id="gs-steps-title" className="text-[22px] leading-7 font-normal text-ink">
          Vos premiers pas
        </h2>
        <p className="mt-1 text-ink-2">Chaque étape se coche dès que c&apos;est fait.</p>
        <Card className="mt-4">
          {facts === null ? (
            <ul aria-hidden="true" className="divide-y divide-line">
              {[0, 1, 2, 3].map((row) => (
                <li key={row} className="flex items-center gap-4 px-4 py-4">
                  <span className="size-8 animate-pulse rounded-full bg-hover" />
                  <span className="h-3 w-56 animate-pulse rounded bg-hover" />
                </li>
              ))}
            </ul>
          ) : (
            <ol className="divide-y divide-line" data-testid="gs-tasks">
              {tasks.map((task, index) => (
                <li key={task.key} data-task={task.key} data-done={task.done ? "true" : "false"} className="gs-reveal flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4" style={stagger(index, 0.3)}>
                  {task.done ? (
                    <span className="ob-pop grid size-8 shrink-0 place-items-center rounded-full bg-ok-soft text-ok">
                      <CheckIcon width={18} height={18} />
                      <span className="sr-only">Fait</span>
                    </span>
                  ) : (
                    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full border border-line text-sm font-medium text-ink-2">
                      {index + 1}
                    </span>
                  )}
                  <div className="min-w-0 flex-1 basis-64">
                    <p className={`font-medium ${task.done ? "text-ink-2" : "text-ink"}`}>{task.title}</p>
                    <p className="mt-0.5 text-sm text-ink-2">{task.text}</p>
                  </div>
                  {task.done ? <Badge tone="ok">Fait</Badge> : <ButtonLink href={task.href} variant="secondary">{task.cta}</ButtonLink>}
                </li>
              ))}
            </ol>
          )}
        </Card>
      </section>

      {/* ------------------------------------------------------------ une carte par grande fonction */}
      <section aria-labelledby="gs-features-title">
        <h2 id="gs-features-title" className="text-[22px] leading-7 font-normal text-ink">
          Ce que vous pouvez faire
        </h2>
        <p className="mt-1 text-ink-2">Les grandes fonctions de DocDoc, en un coup d&apos;œil.</p>
        <ul className="mt-4 grid gap-4 md:grid-cols-2">
          {cards.map((card) => (
            <li key={card.key} data-card={card.key} className="gs-scroll">
              <Card className="flex h-full flex-col overflow-hidden transition-shadow hover:shadow-md">
                <div className="h-36 bg-brand-soft px-6 pt-3">{card.art}</div>
                <div className="flex flex-1 flex-col p-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-medium text-ink">{card.title}</h3>
                    {"badge" in card && card.badge ? <Badge tone="info">{card.badge}</Badge> : null}
                  </div>
                  <p className="mt-1.5 text-sm leading-5 text-ink-2">{card.text}</p>
                  <Link href={card.href} className="mt-auto inline-flex items-center gap-1 pt-4 text-sm font-medium text-brand hover:text-brand-hover hover:underline">
                    {card.cta}
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      {/* ------------------------------------------------------------ quelques réponses */}
      <section aria-labelledby="gs-faq-title" className="gs-scroll">
        <h2 id="gs-faq-title" className="text-[22px] leading-7 font-normal text-ink">
          Bon à savoir
        </h2>
        <Card className="mt-4">
          {answers.map((entry) => (
            <details key={entry.question} className="group border-b border-line last:border-b-0">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-4 font-medium text-ink hover:bg-hover [&::-webkit-details-marker]:hidden">
                {entry.question}
                <ArrowDropDownIcon className="shrink-0 text-ink-2 transition-transform duration-200 group-open:rotate-180" />
              </summary>
              <p className="px-4 pb-4 text-sm leading-5 text-ink-2">{entry.answer}</p>
            </details>
          ))}
        </Card>
      </section>
    </div>
  );
}
