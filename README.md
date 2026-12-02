# DocDoc

Plateforme SaaS multi-organisations de stockage et de partage de fichiers (`docdoc.codigone.com`). Next.js (App Router), TypeScript strict, PostgreSQL et Prisma, Tailwind CSS 4.

| | État |
| --- | --- |
| **Frontend** | Gabarit statique des écrans (connexion, inscription, tableau de bord, fichiers partagés, profil), pas encore branché sur l'API |
| **Backend** | Fait et testé : socle, base de données, authentification (avec codes par e-mail et double authentification), organisations, rôles et permissions, invitations, offres en francs CFA (avec lots d'utilisateurs et abonnement d'archive), S3, documents, dossiers, quotas et archive. À venir : SUPER_ADMIN (API), partages, historique consultable, e-mails d'abonnement, OpenAPI |

## Démarrer

```bash
npm install
cp .env.example .env          # DATABASE_URL, AUTH_SECRET (openssl rand -hex 32)
npm run db:create && npm run db:deploy && npm run db:seed
npm run dev                   # http://localhost:3000
npm test                      # sur la base docdoc_test
```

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
| `npm run s3:check` | vérifie le vrai bucket S3 avec les identifiants du `.env` (écrit puis efface un objet de 5 octets), **à lancer par vous** |

## Le gabarit des écrans (frontend)

Statique : les données sont dans `lib/data.ts`, rien n'est vérifié ni enregistré. Le style suit la maquette (un tableau de bord Google AdSense) : barre du haut de 64 px, menu de 256 px à pastille bleue, cartes à filet fin, tableaux, pagination, texte de 14 px en Roboto. Toutes les couleurs sont dans `app/globals.css`.

| Adresse | Écran |
| --- | --- |
| `/login`, `/register` | authentification |
| `/dashboard` | tableau de bord |
| `/shared` | fichiers partagés avec moi (recherche, filtres, tri) |
| `/profile` | profil |

`app/(auth)/` et `app/(app)/` sont les deux cadres ; `components/` les éléments d'interface ; `StaticForm` remplace les vraies actions de formulaire tant que le frontend n'est pas branché sur l'API.

Next.js 16 avec `cacheComponents` : avant de modifier des pages, lisez `node_modules/next/dist/docs/` (voir `AGENTS.md`). Les routes de l'API ne sont pas mises en cache.
