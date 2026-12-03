# DocDoc, installation et déploiement

## En local (Windows, macOS, Linux)

Prérequis : Node.js 22.18 ou plus (24 recommandé), PostgreSQL 15 ou plus.

```bash
npm install                 # installe et génère le client Prisma (postinstall)
cp .env.example .env        # puis remplissez DATABASE_URL et AUTH_SECRET (openssl rand -hex 32)
npm run db:create           # crée les bases « docdoc » et « docdoc_test » si elles n'existent pas
npm run db:deploy           # applique les migrations
npm run db:seed             # copie les rôles, permissions et plans en base
npm run dev                 # http://localhost:3000
npm test                    # 300+ tests, sur la base docdoc_test
```

Sans `MAIL_PASSWORD`, les e-mails (codes de vérification, invitations) s'affichent dans la console du serveur : de quoi essayer l'inscription sans fournisseur d'e-mails. Les tests n'envoient jamais rien.

## Migrations

| Commande | Usage |
| --- | --- |
| `npm run db:migrate` | développement : crée et applique une migration après un changement de `prisma/schema.prisma` |
| `npm run db:deploy` | **production** et tests : applique les migrations existantes, sans en créer |
| `npm run db:seed` | rejoue les données de référence (sans danger : upsert) |

Une migration est un fichier SQL dans `prisma/migrations/`, commité. Les règles que Prisma ne sait pas exprimer (index unique partiel des invitations, immuabilité du journal d'audit, contraintes de positivité) sont écrites à la main dans `20261202165028_init/migration.sql`. Ne modifiez jamais une migration déjà appliquée quelque part : ajoutez-en une.

## Variables d'environnement

Le modèle complet et commenté est `.env.example`. Les obligatoires : `DATABASE_URL`, `AUTH_SECRET` (32 caractères au moins), `APP_URL`. En production, `APP_URL` doit être en `https`, `MAIL_HOST`, `MAIL_USER`, `MAIL_PASSWORD`, `MAIL_FROM` sont obligatoires, ainsi que `AWS_REGION` et `AWS_S3_BUCKET` : **le serveur refuse de démarrer** sans eux, avec un message qui nomme la variable fautive (jamais sa valeur).

`AUTH_SECRET` : ne le changez pas sans raison. Il chiffre les secrets de double authentification et signe les codes ; le changer force chaque utilisateur à réactiver sa double authentification et invalide les codes en cours.

## Serveur Ubuntu avec PM2

### 1. La base

```sql
CREATE USER docdoc_app WITH PASSWORD '<un mot de passe long et unique>';
CREATE DATABASE docdoc OWNER docdoc_app;
```

Ce compte n'a besoin d'aucun droit de plus (pas `CREATEDB`, pas superutilisateur). Mettez-le dans `DATABASE_URL` du fichier `.env` **du serveur**, jamais dans Git.

### 2. Le code

```bash
git clone <dépôt> /srv/docdoc && cd /srv/docdoc
cp .env.example .env && nano .env       # valeurs de production
npm ci
npm run db:deploy && npm run db:seed
npm run build
pm2 start ecosystem.config.js && pm2 save
```

Mises à jour : `git pull && npm ci && npm run db:deploy && npm run db:seed && npm run build && pm2 restart docdoc`. La migration `20261203060540_external_shares` crée la table des partages entre organisations et ajoute `EXTERNAL_SHARING` aux abonnements Business, Professional et Enterprise déjà existants ; `db:seed` crée la permission `external_sharing.manage`, que le redémarrage de PM2 charge en mémoire.

`ecosystem.config.js` lance `next start -p 3032` avec **une seule instance** : le limiteur de débit est en mémoire (voir `docs/ARCHITECTURE.md` §7). Ports déjà pris par les autres sites du serveur : 3014 à 3031.

### 3. nginx

nginx doit transmettre l'adresse du visiteur et l'hôte. Sans `X-Real-IP`, aucune limite par adresse IP ne s'applique (seules celles par adresse e-mail et par compte le font) ; sans `X-Forwarded-Proto`, les liens et le contrôle d'origine ne voient pas le https.

```nginx
server {
    server_name docdoc.codigone.com;
    # ... TLS ...

    client_max_body_size 1m;          # l'API n'accepte que du JSON de 64 Ko ; les fichiers iront directement à S3

    location / {
        proxy_pass http://127.0.0.1:3032;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Derrière Cloudflare, mettez `CLIENT_IP_HEADER=cf-connecting-ip` dans `.env`.

### 3 bis. Amazon S3

Un seul bucket pour toutes les organisations (`AWS_S3_BUCKET`, `AWS_REGION`). Réglages à garder : bucket **privé**, blocage de tout accès public, ACL désactivées, chiffrement par défaut **SSE-S3**, HTTPS seulement. Les identifiants (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) restent dans le `.env` du serveur ; sur une machine AWS, un rôle IAM les remplace (ne les mettez pas).

**Politique IAM** de l'utilisateur de l'application (remplacez le nom du bucket) :

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::docdoc-codigone-storage-2026/tenants/*" },
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::docdoc-codigone-storage-2026" }
  ]
}
```

La **copie** de fichiers et l'**archive ZIP** n'ont besoin d'aucun droit de plus : la copie se fait chez S3 (`GetObject` sur la source, `PutObject` sur la destination, toutes deux sous `tenants/`), et l'archive lit les objets avec `GetObject`, côté serveur. Les billets de téléchargement groupé périmés sont supprimés par `npm run maintenance:purge`.

`s3:ListBucket` n'est pas là pour lister : sans lui, S3 répond **403** (et non 404) à un HeadObject sur un objet absent, et DocDoc prendrait un envoi pas encore terminé pour une panne. Ne mettez pas de condition `s3:prefix` dessus : elle ne s'applique pas à HeadObject et le ferait refuser.

**CORS du bucket**, indispensable parce que le navigateur envoie et télécharge directement (remplacez l'origine par celle de `APP_URL` ; en développement, ajoutez `"http://localhost:3000"` à `AllowedOrigins`) :

```json
[
  {
    "AllowedOrigins": ["https://docdoc.codigone.com"],
    "AllowedMethods": ["PUT", "GET"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

**Vérifier le bucket réel** : `npm run s3:check` (sur le serveur ou en local, avec le `.env`). Il écrit un objet de 5 octets sous `tenants/_check/`, le relit par une adresse signée, regarde ses caractéristiques (taille, type, chiffrement), l'efface, et dit quelle étape échoue avec le code d'erreur AWS (jamais un secret). Il ne vérifie pas le CORS : un envoi depuis un navigateur est le seul vrai test.

### 4. Tâche quotidienne

```cron
17 3 * * *  cd /srv/docdoc && /usr/bin/npm run maintenance:purge >> logs/purge.log 2>&1
```

Supprime les sessions expirées ou révoquées, les codes et les défis périmés depuis plus de 30 jours ; abandonne les envois de documents jamais finalisés (la place réservée est rendue) ; efface de S3 les documents supprimés depuis plus de 7 jours. Le code de sortie est 1 si un effacement S3 a échoué (il sera retenté au passage suivant).

### 5. Vérifier après un déploiement

```bash
curl -s https://docdoc.codigone.com/api/v1/plans | head -c 300          # 200, les 4 offres
curl -si -X POST https://docdoc.codigone.com/api/v1/auth/login \
  -H 'content-type: application/json' -d '{}' | head -20                # 403 FORBIDDEN (pas d'en-tête Origin) : la protection CSRF répond
for i in $(seq 1 35); do curl -s -o /dev/null -w '%{http_code} ' https://docdoc.codigone.com/api/v1/plans; done   # 200 ... puis 429 : la limite par IP marche
```

Si les 35 réponses sont `200`, nginx ne transmet pas `X-Real-IP` (ou `CLIENT_IP_HEADER` ne correspond pas).

## Le premier SUPER_ADMIN

Le rôle SUPER_ADMIN n'est attribuable par aucune route de l'API : seulement par une commande exécutée **sur le serveur**, par quelqu'un qui y a accès.

1. La personne s'inscrit normalement (`POST /api/v1/auth/register`) et vérifie son adresse e-mail.
2. Elle se connecte et **active la double authentification** (`POST /api/v1/auth/2fa/setup`, puis `/enable` avec le code de son application ; elle conserve ses codes de secours).
3. Sur le serveur :

```bash
cd /srv/docdoc
npm run admin:grant-super-admin -- --email personne@exemple.fr          # simulation, ne change rien
npm run admin:grant-super-admin -- --email personne@exemple.fr --yes    # attribue
```

La commande refuse si le compte n'existe pas, est suspendu, n'a pas d'adresse vérifiée ou n'a pas la double authentification. Elle révoque toutes les sessions du compte (il se reconnecte, avec son second facteur) et écrit l'opération, avec le nom du compte système qui l'a lancée, dans `AdminAuditLog`, une table que la base refuse de modifier ou de vider.

Un SUPER_ADMIN ne peut pas désactiver sa double authentification, et ne peut pas se connecter sans elle.

## Sauvegardes

Sauvegardez la base (`pg_dump`) chaque jour, et testez la restauration. `AUTH_SECRET` doit être conservé à part avec les sauvegardes : sans lui, les secrets de double authentification d'une base restaurée seraient illisibles.

## Tests

`npm test` applique les migrations sur la base `<nom>_test` (même serveur que `DATABASE_URL`, nom suffixé), y copie les données de référence, puis exécute chaque fichier à la suite. Les tests appellent les vraies routes avec de vraies requêtes et la vraie base : aucune simulation de la base de données. Pour voir les journaux d'un test qui échoue : `LOG_LEVEL=error npm test`.

| Fichier | Ce qu'il vérifie |
| --- | --- |
| `lib.test.ts` | mots de passe, cryptographie, limiteur, blocage progressif, normalisation |
| `auth-registration.test.ts` | inscription, vérification par code, énumération, CSRF, corps |
| `auth-login-sessions.test.ts` | connexion, cookies, blocage, sessions, déconnexion |
| `auth-password.test.ts` | mot de passe oublié, réinitialisation, changement |
| `auth-two-factor.test.ts` | TOTP, codes de secours, rejeu, SUPER_ADMIN |
| `organizations.test.ts` | création, rôles, permissions, membres |
| `tenant-isolation.test.ts` | un utilisateur A ne peut rien sur l'organisation de B (IDOR), garde-fous de structure |
| `invitations.test.ts` | jeton, expiration, usage unique, places, concurrence |
| `plans.test.ts` | offres en FCFA, lots d'utilisateurs, abonnement d'archive, droits, abonnement |
| `documents.test.ts` | envoi en deux étapes, taille réelle, quota et concurrence, droits, isolation entre organisations, suppression, maintenance |
| `archive.test.ts` | archive : stockage séparé, archivage et restauration, archive pleine, concurrence |
| `documents-list.test.ts` | liste : pages et total, tri (accents, nombres), filtres par type, auteur et période, isolation |
| `shares.test.ts` | documents privés par défaut, partage avec un ou plusieurs membres, notifications dans l'application, « Partagés avec moi », retrait, isolation |
| `folders.test.ts` | dossiers : noms uniques, profondeur, déplacement, droits, isolation |
| `storage-s3.test.ts` | la vraie implémentation S3 contre un faux serveur : adresses signées (taille, type, clé, expiration), lecture en flux et copie signées par le kit |
| `http-framework.test.ts` | erreurs, limites, corps, journal |
| `admin-audit.test.ts` | SUPER_ADMIN, journal d'audit immuable, nettoyage |
| `items.test.ts` | déplacer, copier, supprimer et télécharger en ZIP une sélection : tout ou rien, droits par élément, visibilité, isolation entre organisations, quota réservé d'un coup, annulation si S3 échoue, archive vérifiée (contenu, chemins assainis, billet à usage unique, plafonds), copie de 300 fichiers |
| `folder-shares.test.ts` | partage d'un dossier : héritage (sous-dossiers, fichiers des autres, ajouts futurs), lecture et téléchargement seulement, retrait immédiat, notifications, droits, destinataires valides, isolation, ZIP d'un dossier partagé, copie sans partages |
| `external-shares.test.ts` | partage entre organisations (trois organisations) : accord des deux côtés, audience, durée de 1 à 90 jours (API et base), expiration et retrait immédiats, périmètre, lecture seule, pas d'énumération, interrupteur d'offre, droits, notifications et historique des deux côtés |
| `activity.test.ts` | l'historique des opérations : droits, catégories, personne, pagination, isolation, aucune clé S3 |
| `db-time.test.ts` | les heures écrites par l'application et par la base sont les mêmes, quel que soit le fuseau du serveur PostgreSQL (connexions en UTC) |
| `subscription-view.test.ts` | ce que voit l'organisation de son abonnement : résumé (état, date de fin, avertissement à 7 jours) pour tous les membres, historique filtré (sans motif ni nom) pour le propriétaire et les administrateurs, forfait par défaut d'un mois qui expire |
| `admin-subscriptions.test.ts` | administration des abonnements : accès réservé (403 et double authentification), liste, détail, offre (Enterprise sur mesure), statut, lots, archive, organisations suspendues, comptes, journal d'audit, aucun nom de document exposé |
