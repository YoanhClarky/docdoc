# DocDoc

Plateforme SaaS multi-organisations de stockage et de partage de fichiers (`docdoc.codigone.com`). Next.js (App Router), TypeScript strict, PostgreSQL et Prisma, Tailwind CSS 4.

| | État |
| --- | --- |
| **Frontend** | **Tous les écrans sont branchés sur l'API** : inscription avec code par e-mail, connexion (avec double authentification), tableau de bord (envoyer vers S3, lister avec recherche, filtres, tri et pagination, télécharger, renommer, supprimer, partager avec un ou plusieurs membres), « Partagés avec moi », cloche de notifications, **équipe** (inviter par e-mail, renvoyer, changer un rôle, retirer), acceptation d'une invitation, **profil** (nom, mot de passe, double authentification, appareils connectés) et, pour le SUPER_ADMIN seulement, **administration** des abonnements (organisations, offres, lots d'utilisateurs, archive, comptes, journal d'audit) |
| **Backend** | Fait et testé : socle, base de données, authentification (avec codes par e-mail et double authentification), organisations, rôles et permissions, invitations, offres en francs CFA (avec lots d'utilisateurs et abonnement d'archive), S3, documents, dossiers, quotas et archive, partages et notifications, **administration SUPER_ADMIN** (`/api/v1/admin/**`, journal d'audit). À venir : historique consultable par les organisations, e-mails d'abonnement, OpenAPI |

## Démarrer

```bash
npm install
cp .env.example .env          # DATABASE_URL, AUTH_SECRET (openssl rand -hex 32)
npm run db:create && npm run db:deploy && npm run db:seed
npm run dev:create-account   # un compte fictif de développement (voir plus bas)
npm run dev                   # http://localhost:3000
npm test                      # sur la base docdoc_test
```

**Essayer l'application** : `npm run dev:create-account` crée le compte `camille.martin@exemple.fr` (mot de passe `Docdoc-Demo-2026!`), propriétaire (OWNER, l'administrateur du tenant) de l'organisation « Atelier Démo » en offre Starter, et un second utilisateur fictif, simple membre, dans la même organisation : `alex.moreau@exemple.fr` (mot de passe `Docdoc-Alex-2026!`), pour essayer le partage et les notifications (tout est fictif). Connectez-vous sur `/login`. Le navigateur envoie les fichiers directement à S3 : il faut un bucket réglé comme dans [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) (CORS avec `http://localhost:3000` comme origine), et `npm run s3:check` pour le vérifier. Ouvrez le site à l'adresse de `APP_URL` (`localhost`, pas `127.0.0.1`) : l'origine des requêtes est contrôlée.

Détails, variables, déploiement sur un serveur Ubuntu avec PM2 et nginx : [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Documentation

| Fichier | Contenu |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | les couches, les choix d'authentification, l'isolation multi-tenant, les risques et leur réponse |
| [docs/API.md](docs/API.md) | toutes les routes `/api/v1`, leurs corps, leurs erreurs, les rôles, les offres |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | installation, migrations, variables, PM2, nginx, premier SUPER_ADMIN, sauvegardes, tests |

## Le backend en trois lignes

- Les fichiers ne passent pas par le serveur : le navigateur les envoie à S3 par une adresse signée, le serveur réserve la place (une instruction SQL atomique) puis vérifie la taille réelle de l'objet.
- `app/api/v1/**/route.ts` : HTTP seulement (valider, appeler un service, répondre). `server/modules/*` : les règles métier. `server/db` : accès aux données.
- L'isolation entre organisations passe par un seul point (`requireMembership`) et est vérifiée par des tests qui tentent d'accéder aux données d'une autre organisation.
- Rien de secret dans Git : `.env` est ignoré, `.env.example` n'a que des modèles. Les mots de passe sont en Argon2id, les jetons et codes en empreinte, les secrets TOTP chiffrés.

## Commandes

| Commande | Rôle |
| --- | --- |
| `npm run dev`, `build`, `start` | Next.js (`build` génère aussi le client Prisma) |
| `npm run typecheck`, `lint`, `test` | contrôles |
| `npm run db:create`, `db:migrate`, `db:deploy`, `db:seed`, `db:generate` | base de données (voir docs/DEPLOYMENT.md) |
| `npm run admin:grant-super-admin -- --email ... --yes` | attribue le rôle SUPER_ADMIN, **sur le serveur** |
| `npm run maintenance:purge` | tâche quotidienne : sessions et codes périmés, envois de documents abandonnés, fichiers supprimés effacés de S3 |
| `npm run dev:create-account` | crée (ou remet d'aplomb) un compte fictif de développement ; refuse de tourner en production ou sur une base distante |
| `npm run s3:check` | vérifie le vrai bucket S3 avec les identifiants du `.env` (écrit puis efface un objet de 5 octets), **à lancer par vous** |

## Les écrans (frontend)

Tous les écrans parlent à l'API : `lib/api.ts` (le client, avec des messages d'erreur précis), `lib/upload.ts` (l'envoi en trois étapes vers S3), `lib/navigation.ts` (le retour après connexion, limité aux adresses du site), `components/session-provider.tsx` (qui est connecté, quelle organisation, combien d'espace, quel forfait). Les pages restent statiques (`cacheComponents`) : tout ce qui est personnel est chargé par le navigateur après l'affichage. Le style suit la maquette (un tableau de bord Google AdSense) : barre du haut de 64 px, menu de 256 px à pastille bleue, cartes à filet fin, tableaux, pagination, texte de 14 px en Roboto. Toutes les couleurs sont dans `app/globals.css`.

| Adresse | Écran |
| --- | --- |
| `/` | la **page d'accueil publique** (avant, l'adresse renvoyait directement vers la connexion) : ce que fait DocDoc, six fonctions animées, comment commencer en trois étapes, les offres, les questions fréquentes, et les boutons « Créer un compte » / « Se connecter » (« Ouvrir mon espace » pour une personne déjà connectée). Rendue à l'avance et indexable ; seuls les boutons (selon la session) et les offres (lues dans `GET /plans`, donc toujours celles de l'API) se complètent dans le navigateur. Animations en CSS pur, coupées avec « moins de mouvement » |
| `/login` | connexion, avec la seconde étape de la double authentification ; `?next=` renvoie ensuite à la page demandée |
| `/register` | inscription, puis code à 6 chiffres reçu par e-mail, puis ouverture de la session |
| `/invitations/accept?token=` | la page du lien de l'e-mail d'invitation : se connecter ou créer un compte, puis accepter |
| `/dashboard` | les fichiers et les **dossiers** : fil d'Ariane, envoi (dans le dossier ouvert), recherche, filtres, tri, pagination, **sélection multiple** (déplacer, copier, supprimer, télécharger en **ZIP**), **glisser-déposer** d'une ligne (ou de toute la sélection) sur un dossier ou sur le fil d'Ariane pour la déplacer (à la souris ; au clavier et au doigt, la boîte « Déplacer »), **choix de qui voit un fichier dès l'envoi** (privé par défaut), pastilles Privé / Partagé, partage d'un fichier ou d'un **dossier entier**, et vers une **autre organisation** (« Partager », puis « Autre organisation… ») |
| `/history` | **propriétaire et administrateurs** : l'historique des opérations (qui a envoyé, téléchargé, déplacé, copié, partagé, supprimé quoi) |
| `/external` | **propriétaire et administrateurs** : les partages avec d'autres organisations (identifiant de l'organisation à communiquer, demandes à accepter ou refuser, partages reçus, partages envoyés à retirer) |
| `/external/view` | tout membre dans l'audience choisie : parcourir et télécharger, en lecture seule, ce qu'une autre organisation partage avec la nôtre (aussi listé dans « Partagés avec moi ») |
| `/onboarding` | « Premiers pas » (tous les membres) : le guide d'accueil animé. Une liste d'étapes qui se coche toute seule d'après l'état réel de l'espace (premier fichier envoyé, dossier créé, collègue invité, fichier partagé, fichier archivé si l'organisation a une archive, double authentification), une carte animée par grande fonction (adaptées au rôle : un simple membre ne voit pas ce qui est réservé aux administrateurs) et un « Bon à savoir ». Elle rouvre la visite guidée, et la visite y renvoie. Animations en CSS pur, coupées avec « moins de mouvement » |
| `/archive` | « Archives » : les fichiers archivés (téléchargement, restauration par le propriétaire et les administrateurs, suppression), et l'espace d'archive ; on archive depuis le tableau de bord (bouton « Archiver » sur une ligne ou sur la sélection) |
| `/shared` | « Partagés avec moi » : les dossiers (ouverts dans le tableau de bord) et les fichiers que d'autres ont partagés |
| `/team` | l'équipe : membres, rôles, invitations, places occupées |
| `/subscription` | l'abonnement : propriétaire et administrateurs voient l'offre, les dates, le stockage et les places utilisés, l'archive et l'historique ; un simple membre voit l'état et la date de fin. Un bandeau prévient tous les membres à 7 jours de la fin |
| `/profile` | le nom, le mot de passe, la double authentification, les appareils connectés |
| `/admin` | **SUPER_ADMIN seulement** (double authentification obligatoire) : chiffres de la plateforme, liste des organisations avec recherche et filtres par offre et statut |
| `/admin/organization?id=` | une organisation : attribuer ou ajuster l'offre, suspendre, réactiver, annuler, lots d'utilisateurs, archive, historique. Jamais le nom ni le contenu des documents |
| `/admin/users`, `/admin/audit` | les comptes de la plateforme ; le journal d'audit (immuable) |

La **visite de bienvenue** (`components/onboarding.tsx`, quatre étapes animées centrées sur le stockage : envoyer, partager, suivre son espace) s'ouvre une fois par compte au premier passage, et se rouvre par le bouton d'aide `?` de la barre du haut. Le souvenir « déjà vue » est gardé dans le navigateur (`lib/onboarding.ts`). Les animations sont du CSS pur (`app/globals.css`) et sont coupées si le système demande moins de mouvement. Les noms de fichiers trop longs sont coupés par « … » en gardant l'extension (`components/file-name.tsx`).

`app/(auth)/` et `app/(app)/` sont les deux cadres ; `components/` les éléments d'interface.

Next.js 16 avec `cacheComponents` : avant de modifier des pages, lisez `node_modules/next/dist/docs/` (voir `AGENTS.md`). Les routes de l'API ne sont pas mises en cache.
