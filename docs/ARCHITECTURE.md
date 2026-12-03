# DocDoc, architecture du backend

Ce document fixe les choix avant le code, comme le demande le cahier des charges (`prompt.txt`, §22). Il est mis à jour à chaque module. **Fait et testé : socle, base de données, authentification, organisations, rôles, invitations, plans (en francs CFA, avec lots d'utilisateurs et archive), S3, documents, dossiers, quotas et archive, et l'attribution du premier SUPER_ADMIN.** Restent : partages, routes `/admin`, historique consultable, e-mails d'abonnement, OpenAPI.

## 1. Les trois couches

```
app/api/v1/**/route.ts      HTTP seulement : lit la requête, appelle un service, formate la réponse
server/modules/<domaine>/   règles métier (services) : ne connaissent ni Request ni Response
server/db/                  accès aux données (Prisma, requêtes de lecture réutilisées)
```

Un Route Handler ne contient jamais de règle métier ni de requête. Un service ne lit jamais un cookie ni un en-tête : il reçoit un **acteur** déjà authentifié (`{ userId, sessionId, ip }`) et les paramètres validés. C'est ce qui permet de tester les règles sans serveur HTTP.

## 2. Organisation des dossiers

```
app/api/v1/                 routes (auth/, organizations/ avec documents/, folders/, usage/, invitations/, plans/)
server/
  config/                   env.ts (variables validées), plans.ts (offres versionnées), permissions.ts
  db/client.ts              client Prisma (adaptateur pg), un par processus
  generated/prisma/         client généré (ignoré par Git)
  http/                     defineRoute (validation, authentification, limites, erreurs), cookies, origine
  lib/                      erreurs, journal pino, aléa et empreintes, limiteur de débit, mots de passe
  modules/
    auth/                   inscription, connexion, sessions, codes e-mail (OTP), TOTP, mot de passe
    organizations/          création, appartenances, changement d'organisation active
    permissions/            rôles, permissions, contrôle d'accès
    invitations/            invitations par e-mail
    plans/                  offres, lots d'utilisateurs, abonnement d'archive, droits (« entitlements »)
    documents/              documents, dossiers, archive, maintenance (envois abandonnés, effacement S3)
    storage/                S3 derrière une interface (adresses signées), comptabilité atomique des quotas
    audit/                  historique d'activité
    email/                  service d'envoi, gabarits, transports (console, SMTP, test)
prisma/                     schema.prisma, migrations, seed.ts
scripts/                    create-databases, grant-super-admin (exécutés sur le serveur, jamais via HTTP)
tests/                      Vitest, sur une vraie base PostgreSQL (docdoc_test)
docs/                       ce dossier
```

## 3. Authentification

**Sessions en base, pas de JWT.** Il faut pouvoir lister et révoquer les sessions (§5), ce qu'un JWT sans état ne permet pas. Auth.js n'est pas utilisé : il n'accepte pas les sessions en base avec un identifiant et un mot de passe, et il ne gère ni les codes e-mail, ni la révocation fine. À la place, les briques standard :

| Besoin | Brique |
| --- | --- |
| Mot de passe | Argon2id (`@node-rs/argon2`, paramètres OWASP : 19 Mio, 2 passes) |
| Jeton de session | 32 octets aléatoires (`crypto.randomBytes`), cookie HttpOnly ; **seule son empreinte SHA-256 est en base** |
| Code e-mail (OTP) | 6 chiffres tirés par `crypto.randomInt`, stocké en **HMAC-SHA256** (clé dérivée de `AUTH_SECRET`), 10 minutes, 5 essais, usage unique |
| TOTP (application d'authentification) | `otpauth` (RFC 6238), secret **chiffré** en AES-256-GCM (clé dérivée de `AUTH_SECRET`), codes de secours hachés |
| Jetons d'invitation | 32 octets aléatoires, empreinte seule en base, usage unique |

Aucun algorithme cryptographique n'est écrit à la main : ce sont les primitives de Node et des bibliothèques éprouvées.

**Cookie** : `__Host-docdoc_session` en production (Secure, Path=/, sans Domain), `docdoc_session` en développement (HTTP). `HttpOnly`, `SameSite=Lax`. Durée absolue 30 jours, expiration après 7 jours sans activité. Une nouvelle session est créée à chaque connexion (la précédente est révoquée) et après un changement de mot de passe (les autres sessions sont révoquées).

**CSRF** : toute requête qui modifie quelque chose doit porter un en-tête `Origin` égal à l'origine de `APP_URL`, sinon 403. En plus de `SameSite=Lax`. Les clients non navigateur doivent donc envoyer `Origin`.

**Énumération** : inscription, connexion, mot de passe oublié et renvoi de code répondent de la même façon qu'une adresse existe ou non (même texte, même code HTTP, calcul Argon2 fait dans les deux cas). Les e-mails inconnus ne reçoivent rien ; les adresses existantes reçoivent un e-mail adapté.

**Limitation et temporisation** : limiteur en mémoire par IP et par adresse (valable pour un processus unique, comme PM2 avec 1 instance, voir §7), et blocage progressif du compte en base après 5 échecs (1 minute, doublant jusqu'à 30).

**Double authentification (TOTP)** : obligatoire pour le SUPER_ADMIN (impossible de le désactiver), facultative pour les autres utilisateurs. Une connexion en deux temps (mot de passe, puis code) ne crée la session qu'après le second facteur. Un code TOTP déjà utilisé ne peut pas être rejoué.

## 4. Multi-tenant : comment l'isolation est garantie

1. **L'organisation active vient de la session**, jamais du corps de la requête. Quand l'adresse contient un identifiant d'organisation (`/organizations/:id/...`), il sert uniquement à choisir *parmi les organisations dont l'utilisateur est membre* : si l'utilisateur n'est pas membre, la réponse est un 404 `ORGANIZATION_NOT_FOUND`, identique à celle d'une organisation inexistante (pas d'indice, pas d'IDOR).
2. **Un seul point d'entrée** (`requireMembership`) charge l'appartenance de l'utilisateur à l'organisation avant toute opération ; les services reçoivent ce résultat, jamais un `organizationId` brut.
3. **Chaque requête sur une ressource d'organisation filtre par `organizationId`** (par exemple `findFirst({ where: { id, organizationId } })`, jamais `findUnique({ where: { id } })` seul).
4. **Les champs sensibles sont refusés**, pas ignorés : tous les schémas Zod sont `strict()`, donc un `role`, `isSuperAdmin`, `tenantId`, `permissions`, `storageLimit`... dans un corps donne une erreur 422.
5. **Des tests d'isolation** (utilisateur A contre organisation B, identifiant deviné, tentative de modifier les membres de B...) font partie de la suite.

## 5. Rôles et permissions

Rôles d'organisation (table `Role`) : `OWNER`, `ADMIN`, `MEMBER`. Les permissions (`Permission`) et leur lien aux rôles (`RolePermission`) sont définis une fois dans `server/config/permissions.ts`, puis copiés en base par `prisma/seed.ts`. Les règles qui dépendent de la *cible* (un ADMIN ne peut pas retirer un autre ADMIN ni un OWNER, le dernier OWNER ne peut pas être rétrogradé ou retiré) sont dans le service des membres.

`SUPER_ADMIN` est un rôle **de plateforme** (`User.platformRole`), sans aucun lien avec les rôles d'organisation. Aucune route HTTP ne peut l'attribuer : seul `npm run admin:grant-super-admin`, exécuté sur le serveur, le fait, à condition que le compte ait un e-mail vérifié et la double authentification activée, et l'opération est écrite dans `AdminAuditLog`. Cette table est protégée en base par un déclencheur qui refuse toute modification ou suppression.

## 6. Données (ce qui est créé dans cette phase)

`User`, `Session`, `OneTimeCode` (vérification d'e-mail et mot de passe oublié), `TwoFactorChallenge`, `TwoFactorBackupCode`, `Organization`, `Role`, `Permission`, `RolePermission`, `OrganizationMember`, `OrganizationInvitation`, `Plan`, `Subscription`, `SubscriptionHistory`, `SeatPackGrant` (lots d'utilisateurs), `ArchiveSubscription`, `StorageUsage`, `Folder`, `Document`, `DocumentUpload`, `DocumentShare` (partage d'un document avec un membre), `Notification` (dans l'application), `ActivityLog`, `AdminAuditLog`.

Écarts assumés avec la liste du §13, pour éviter les doublons inutiles :

- `VerificationToken`, `PasswordResetToken` et `EmailVerification` sont **une seule table**, `OneTimeCode`, avec un champ `purpose`.
- `Account` (comptes OAuth d'Auth.js) n'est pas créée : il n'y a pas de connexion par un fournisseur externe.
- `DocumentShare` et `DocumentShareAccess` arrivent avec le module des partages (migration suivante).

Identifiants : UUID v7 (colonne `uuid`), sauf `Document` : UUID v4 aléatoire, car la clé S3 en est faite avant l'insertion et ne doit rien révéler de l'ordre des envois. Prix : entiers, en francs CFA (le franc CFA n'a pas de centimes). Octets : `BigInt`. Adresses e-mail : stockées en minuscules, unicité sur la valeur normalisée. Contraintes qui dépassent Prisma (une seule invitation en attente par organisation et adresse, déclencheur d'immutabilité) : écrites en SQL dans la migration.

## 6 bis. Stockage S3, quotas et archive

**Le fichier ne passe pas par le serveur.** Le navigateur l'envoie directement à S3 par une adresse signée (PUT) de 15 minutes ; il le télécharge par une adresse signée (GET) de 60 secondes. Le serveur tient la base : droits, place, état. Un seul bucket pour toutes les organisations, clés `tenants/<organisation>/files/<document>` fabriquées par le serveur (jamais le nom du fichier, jamais une clé reçue du client). La clé S3 n'est jamais renvoyée. Avant tout accès à S3, la clé est recalculée depuis l'organisation et le document et comparée à celle de la base ; si elles diffèrent, on refuse.

**L'interface `ObjectStorage`** (`server/modules/storage/object-storage.ts`) est la seule porte vers S3 : adresse d'envoi, adresse de téléchargement, `head`, `delete`. L'implémentation réelle (`s3-storage.ts`, kit AWS officiel) règle `requestChecksumCalculation: WHEN_REQUIRED` (sans cela le kit met dans l'adresse signée la somme de contrôle CRC32 d'un corps vide et S3 refuse tout envoi) et signe `content-length` et `content-type` : S3 rejette un envoi d'une autre taille ou d'un autre type. Le chiffrement SSE-S3 est le réglage par défaut du bucket ; on le vérifie à la finalisation (HeadObject) et on journalise un objet non chiffré, plutôt que de signer un en-tête de plus que le navigateur devrait envoyer.

**Un envoi en 3 étapes** (`initiate`, envoi à S3, `complete`). `initiate` réserve la place et crée `Document` (PENDING) et `DocumentUpload` ; `complete` lit la taille et le type RÉELS (HeadObject), refuse et efface un objet qui ne correspond pas à l'annonce, puis fait passer la réservation en place utilisée. Un envoi non finalisé n'est pas un document (absent des listes, introuvable au téléchargement). La maintenance (`npm run maintenance:purge`) abandonne les envois dont la réservation (2 h) a expiré et efface de S3 les documents supprimés depuis plus de 7 jours.

**Quotas : une instruction SQL par décision.** `UPDATE "StorageUsage" ... FROM "Subscription" WHERE usedBytes + reservedBytes + demande <= storageLimitBytes AND abonnement actif`. La vérification de la limite et la modification du compteur sont la même instruction : il n'y a pas de « je lis, je compare, j'écris » que deux requêtes simultanées pourraient croiser (test : 10 demandes de 30 Mo en parallèle sur 100 Mo, exactement 3 passent). Une contrainte `CHECK` empêche tout compteur négatif, et `checkUsageConsistency` recalcule les compteurs d'après les documents pour détecter une dérive (les tests la vérifient après chaque scénario).

**L'archive est un espace séparé, avec son propre abonnement.** Trois compteurs : `usedBytes` (stockage de l'offre), `reservedBytes` (envois en cours, imputés à l'offre) et `archiveUsedBytes` (archive). Archiver déplace un document de l'un à l'autre dans une seule transaction (`tryMoveToArchive` vérifie l'archive, `tryRestoreFromArchive` vérifie l'offre) : l'archive n'ajoute rien à l'offre et inversement. L'archive est un état du document (`archivedAt`), pas un déplacement d'objet S3 : la clé ne change jamais.

**Offres, lots et archive** (`server/config/plans.ts`, version de configuration 2). Trois achats indépendants, attribués par le SUPER_ADMIN après paiement hors plateforme : une offre (Starter 3 000, Business 15 000, Professional 50 000 FCFA, Enterprise sur devis), des lots d'utilisateurs (+5 pour 5 000, +20 pour 18 000 FCFA, qui s'ajoutent aux utilisateurs de l'offre), un abonnement d'archive. Tout passe par `getEntitlements` : `maxUsers` = utilisateurs de l'offre + lots actifs.

## 6 ter. Partage, visibilité et notifications

**Un document est privé tant qu'il n'est pas partagé.** `visibleDocumentsWhere` (`server/modules/documents/visibility.ts`) est la seule définition : le propriétaire et les administrateurs (`documents.manage`) voient tous les documents de l'organisation, un membre simple voit les siens et ceux qu'on a partagés avec lui. Liste, détail et téléchargement l'ajoutent à leur condition dans un `AND` (jamais mélangée à un `OR` voisin) ; un document hors de cette règle répond 404, comme un document inexistant. Sans cette règle le partage ne servirait à rien : tout le monde verrait déjà tout.

**Partager** (`server/modules/shares/share.service.ts`) crée un `DocumentShare` par destinataire (un seul par document et destinataire, contrainte d'unicité) et sa `Notification` dans la même transaction. Le destinataire doit être un membre actif de CETTE organisation, vérifié en base ; tout identifiant qui ne l'est pas donne la même réponse. Un partage donne voir et télécharger, rien d'autre. Retirer un membre de l'organisation supprime ses partages ; supprimer un document les masque.

**Notifications** (`server/modules/notifications`) : une ligne par personne, avec les mots à afficher copiés au moment de l'événement (le nom du document, de la personne), jamais de clé S3. La liste ne montre que celles de la personne et des organisations dont elle est encore membre ; `unreadCount` alimente la pastille de la cloche, que l'écran relit toutes les 30 secondes.

**Liste des documents** : pagination par page (`page`, `pageSize`, total calculé par le serveur), recherche, filtres (type, auteur, période) et tri. Le tri par nom utilise `Document.sortName` (sans accents ni majuscules, nombres complétés de zéros), calculé par le code à la création et au renommage : l'ordre est le même sur toutes les machines, quelle que soit la collation de PostgreSQL. Les types de fichiers sont définis une seule fois (`lib/document-kinds.ts`) et servent à l'écran comme au filtre du serveur ; un test vérifie que les deux donnent le même classement sur la vraie base.

## 6 quinquies. Dossiers, opérations groupées et archives ZIP

**Dossiers logiques.** Des lignes de la base, jamais des préfixes S3 : renommer ou déplacer un dossier ne touche pas à S3 (la clé d'un fichier ne change jamais). Les opérations groupées (`server/modules/documents/items.service.ts`) travaillent sur une **sélection** résolue par `selection.ts` : chaque identifiant est cherché dans l'organisation de la personne ET passe par la règle de visibilité (un fichier privé d'un autre membre répond comme un fichier inexistant), un dossier choisi désigne son sous-arbre, mais seuls les fichiers que la personne voit sont lus ou copiés.

**Tout ou rien.** Déplacer et supprimer sont une transaction (délai explicite pour un millier de lignes). Copier se fait en trois temps : (1) une transaction réserve la place d'un coup (`tryReserve`, la même instruction SQL atomique que l'envoi) et crée les dossiers et les fichiers « en cours » en trois insertions groupées ; (2) S3 copie les objets (quatre à la fois, côté S3, rien ne transite par le serveur), la clé de destination étant fabriquée par le serveur et celle de la source recalculée et comparée à la base ; (3) une transaction rend les fichiers disponibles et transforme la place réservée en place utilisée. Si l'étape 2 échoue, une compensation rend la place, retire fichiers et dossiers créés et efface les objets déjà copiés (la maintenance finit le travail si cet effacement échoue).

**Archive ZIP en deux temps.** Le navigateur ne peut pas recevoir un gros fichier par une requête JSON : `POST /items/zip` vérifie tout (droits, visibilité, plafonds de 500 fichiers et 2 Gio) et émet un **billet** (`DownloadTicket`) lié à la personne ET à l'organisation, à usage unique, valable deux minutes ; `GET /downloads/:ticketId` le consomme par une mise à jour atomique (`usedAt IS NULL`), **revérifie la visibilité à cet instant** et renvoie un flux fabriqué par `zip.ts` (lecture S3 fichier par fichier, contre-pression, aucun fichier entier en mémoire). Les chemins de l'archive viennent de la base et sont assainis (`safeSegment` : ni `..`, ni barre, ni caractère de contrôle ou de direction, ni nom réservé de Windows ; les doublons reçoivent un suffixe). Le total est recompté pendant l'écriture. Une panne de S3 interrompt le flux. Au plus deux archives en même temps par personne, et des limites de débit par personne sur les billets et les flux.

**Partage d'un dossier** (`shares/folder-share.service.ts`, table `FolderShare`). La lecture reste définie en UN seul endroit, `documents/visibility.ts` : un membre simple voit ses fichiers, ceux partagés un à un, et ceux dont le dossier (ou un dossier parent) lui est partagé. `sharedFolderIds` calcule ces dossiers (les dossiers partagés avec lui et leurs sous-dossiers, une requête si rien n'est partagé) et la règle les ajoute à son `OR` ; liste, détail, téléchargement et archive ZIP en profitent sans y toucher. Partager exige `folders.manage` ET `documents.manage` (il expose les fichiers des autres). Les noms de dossiers sont visibles de tous les membres (la structure de l'organisation), pas le contenu qu'ils ne voient pas ; la liste donne `shareCount` et `sharedWithMe` pour que l'écran avertisse avant un dépôt dans un dossier partagé. Copier un dossier ne copie pas ses partages.

**Historique.** Chaque élément déplacé, copié, supprimé, chaque archive remise et chaque dossier créé est une ligne d'`ActivityLog` (une instruction groupée pour les copies). `GET /activity` ne sert que les lignes de l'organisation, à ceux qui ont `activity.read`.

## 6 sexies. Partage entre organisations

C'est la seule porte par laquelle des données d'une organisation sont lues par des membres d'une autre ; elle est donc **étroite et unique** (`server/modules/external-shares/external-share.service.ts`, table `ExternalShare`).

**Pas de contournement de l'isolation.** Les routes restent sous `/organizations/:id` avec `requireMembership` : `:id` est toujours l'organisation de la personne. Les données de l'expéditrice sont lues uniquement par ce service, avec **ses** identifiants d'organisation (jamais un identifiant reçu du client) et uniquement après `openShare`, qui revérifie à **chaque** requête : le partage appartient à l'organisation de la personne, il est accepté, non expiré, les deux organisations sont actives, la personne est dans l'audience. Tout échec répond par le même `404` : un tiers ne peut pas distinguer un partage inexistant d'un partage retiré ou d'un partage destiné à quelqu'un d'autre.

**Double consentement.** Une ligne naît `PENDING` ; seuls les administrateurs de la destinataire la font passer à `ACCEPTED` (mise à jour atomique `WHERE status = 'PENDING' AND expiresAt > now()` : une réponse, une seule). Si l'identifiant destinataire n'existe pas, la ligne est créée quand même (`recipientOrganizationId` nul) pour que la réponse ne dise pas quelles organisations existent ; une contrainte de base interdit qu'elle devienne `ACCEPTED`.

**Contraintes en base** (migration `20261203060540_external_shares`), pour tenir même si le code se trompait : une et une seule ressource (dossier OU fichier) ; `expiresAt > createdAt` et au plus 90 jours (plus une heure de tolérance d'horloge) ; une organisation ne se partage pas à elle-même ; `ACCEPTED` suppose une destinataire connue ; index unique partiel (un seul partage ouvert par expéditrice, destinataire et ressource). La suppression d'un dossier ou d'un fichier supprime ses partages (`ON DELETE CASCADE`).

**Périmètre.** Un dossier partagé donne son sous-arbre (calculé à chaque lecture : un fichier déplacé dehors disparaît, un fichier ajouté apparaît) ; un dossier ou un fichier hors du périmètre répond 404. Rien n'est copié et aucune clé S3 ne sort : le téléchargement est une adresse signée de quelques secondes, fabriquée à partir de la clé recalculée côté serveur. Lecture seule par construction : il n'existe aucune route d'écriture sur ce chemin, et un partage n'en crée pas d'autre (pas de repartage). Pas d'archive ZIP d'un partage externe (hors périmètre).

**Traçabilité.** Création, réponse, retrait et chaque téléchargement écrivent une ligne d'historique **dans les deux organisations**, dans la même transaction. Les administrateurs de l'autre organisation sont notifiés dans l'application. Le nom de l'organisation destinataire n'entre dans l'historique de l'expéditrice qu'après acceptation.

**Interrupteur par offre.** `EXTERNAL_SHARING` (Business et au-dessus) conditionne l'**envoi** ; la réception n'exige rien. Le SUPER_ADMIN peut l'ajouter ou le retirer d'un abonnement comme toute fonctionnalité.

## 6 quater. Administration de la plateforme

`server/modules/admin/admin.service.ts` et les routes `app/api/v1/admin/**` : le SUPER_ADMIN gère les abonnements (offre, lots d'utilisateurs, archive), suspend ou réactive les organisations, consulte les comptes et le journal d'audit. Quatre garanties, chacune vérifiée par un test :

- **Accès** : chaque gestionnaire commence par `requireSuperAdmin(auth)` (rôle de plateforme lu en base à chaque requête + double authentification active). Un test de structure lit tous les fichiers de `app/api/v1/admin` et échoue si un gestionnaire oublie cette ligne, si une écriture n'exige pas une adresse vérifiée ou si une route n'a pas de limite de débit. Le rôle SUPER_ADMIN lui-même ne s'attribue que par la commande du serveur : aucune route ne contient `platformRole`.
- **Pas d'accès aux documents** : le service ne fait que des `count` sur les documents. Un test lit son code et échoue s'il interroge un document, une clé S3 ou le module de stockage. Le rôle de plateforme n'ouvre aucune organisation : l'API des documents répond `404` à un SUPER_ADMIN qui n'en est pas membre.
- **Traçabilité** : chaque écriture ajoute une ligne à `AdminAuditLog` dans la même transaction que le changement (la base refuse de modifier ou de supprimer cette table) et une ligne à `SubscriptionHistory` quand l'abonnement change.
- **Rien n'est détruit** : une rétrogradation, une suspension ou l'annulation d'un lot ou de l'archive bloque les nouveaux envois, archivages ou invitations ; elle ne supprime ni document ni membre.

Côté écran, le menu « Administration » n'apparaît que pour le SUPER_ADMIN (confort : le serveur refuse de toute façon). L'identifiant de l'organisation passe dans l'adresse (`/admin/organization?id=…`) et est lu par le navigateur, pour que la page reste statique.

## 7. Risques identifiés et réponse

| Risque | Réponse |
| --- | --- |
| IDOR entre organisations | §4 : appartenance vérifiée d'abord, filtres par organisation, 404 uniforme, tests dédiés |
| Vol de la base | mots de passe en Argon2id, jetons et codes en empreintes (HMAC pour les codes courts), secrets TOTP chiffrés |
| Force brute d'un code à 6 chiffres | 5 essais par code, 10 minutes, usage unique, limiteur par IP et par adresse |
| Énumération des comptes | réponses identiques, calcul de hachage à vide, e-mails différenciés |
| CSRF | `SameSite=Lax` + `Origin` obligatoire sur toute requête qui modifie |
| Fixation / vol de session | nouvelle session à la connexion et au changement de privilège, révocation, expiration d'inactivité |
| Élévation de privilège | schémas stricts, aucun rôle global acceptable dans une requête, attribution du SUPER_ADMIN hors HTTP |
| Dépassement concurrent du nombre de places | verrou de ligne (`SELECT ... FOR UPDATE`) sur l'organisation pendant la création d'une invitation |
| Fuite par les journaux | pino avec masquage ; ni mot de passe, ni code, ni jeton, ni clé AWS dans les journaux ou l'historique |
| Limiteur en mémoire et plusieurs processus | à déployer avec **1 instance** PM2 (comme les autres sites Codigone) ; sinon passer le limiteur sur PostgreSQL ou Redis |
| Adresse IP inconnue derrière nginx | `CLIENT_IP_HEADER` (par défaut `x-real-ip`) : nginx doit le transmettre, sinon seules les limites par adresse e-mail s'appliquent |
| Corps de requête géant | lecture limitée à 64 Ko pour le JSON (les fichiers vont directement à S3) |
| Dépassement concurrent du quota | une instruction SQL qui vérifie la limite et modifie le compteur ; contrainte `CHECK` ; test de concurrence |
| Fichier d'une autre taille ou d'un autre type que celui annoncé | adresse signée liée à la taille et au type (S3 refuse), puis HeadObject à la finalisation : objet refusé et effacé |
| Accès ou effacement S3 sur une clé qui n'est pas celle de l'organisation | clé jamais reçue du client, recalculée et comparée avant chaque appel S3 ; effacement refusé si elles diffèrent |
| Adresse de téléchargement conservée ou partagée | 60 secondes, redemandée à chaque téléchargement, après vérification du droit ; téléchargement forcé (`attachment`) |
| Réservations orphelines (envoi jamais terminé) | réservation de 2 h, plafond de 50 envois en cours, nettoyage par la maintenance |
| Fuite de données entre organisations par un partage externe | §6 sexies : accord des deux côtés, revérification à chaque requête, périmètre recalculé, 404 uniforme, lecture seule, fin automatique (90 jours au plus, aussi en base), retrait immédiat, historique dans les deux organisations |
| Énumération des organisations par l'envoi d'un partage | même réponse pour un identifiant connu ou inconnu ; le nom du destinataire n'apparaît qu'après acceptation ; plafond de demandes en attente |

## 8. Hors périmètre de cette phase

Paiements (le SUPER_ADMIN enregistre ce qu'il a constaté hors plateforme), accès du SUPER_ADMIN au contenu d'une organisation (il n'existe volontairement aucune procédure), envoi en plusieurs parties des fichiers de plus de 5 Gio, envoi réel d'e-mails tant que `MAIL_PASSWORD` n'est pas renseigné (les messages sont alors écrits dans la console du serveur, en développement seulement).
