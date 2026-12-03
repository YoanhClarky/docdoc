# DocDoc, API v1

Toutes les routes sont sous `/api/v1/`. Elles sont écrites avec `publicRoute` ou `sessionRoute` (`server/http/define-route.ts`) : aucune route n'existe sans avoir déclaré ce qu'elle accepte et si elle exige une session. Une description OpenAPI (Swagger) sera générée au module de documentation ; ce fichier fait foi en attendant.

## Conventions

**Réponses.** Toujours un JSON de la même forme :

```json
{ "success": true, "data": { }, "meta": { } }
{ "success": false, "error": { "code": "INVALID_CODE", "message": "Ce code est incorrect ou a expiré.", "details": [ ] } }
```

`details` n'existe que pour les erreurs de validation (`[{ "path": "email", "message": "..." }]`) et pour quelques limites (`SUBSCRIPTION_LIMIT_REACHED` : `{ limit, members, pendingInvitations }`). Chaque réponse porte `X-Request-Id`, à donner pour retrouver une erreur interne dans les journaux. Les tailles sont en octets (nombres).

**Authentification.** Un cookie de session `HttpOnly` (`docdoc_session`, `__Host-docdoc_session` en production), posé par la connexion. Aucun jeton à manipuler côté frontend : le navigateur l'envoie tout seul (`fetch(..., { credentials: "same-origin" })`).

**Origine (CSRF).** Toute requête qui modifie quelque chose (POST, PATCH, PUT, DELETE) doit porter l'en-tête `Origin` égal à l'origine de `APP_URL`, sinon `403 FORBIDDEN`. Les navigateurs l'envoient d'eux-mêmes ; un client qui n'en est pas un (curl, test) doit l'ajouter.

**Corps.** `Content-Type: application/json`, 64 Ko au plus. Les objets sont stricts : une propriété inconnue est refusée avec `422 VALIDATION_ERROR`, jamais ignorée. En particulier `role`, `platformRole`, `isSuperAdmin`, `tenantId`, `organizationId`, `plan`, `storageLimit`, `permissions` n'ont aucune route qui les accepte.

**Limites de débit.** `429 RATE_LIMIT_EXCEEDED` avec l'en-tête `Retry-After` (secondes). Les limites sont par adresse IP, par adresse e-mail ou par utilisateur selon la route (indiquées ci-dessous). Un compte est de plus bloqué après 5 mots de passe faux de suite : 1 minute, puis 2, 4... jusqu'à 30.

**Organisations.** L'identifiant d'organisation dans l'adresse sert à choisir parmi celles dont l'utilisateur est membre. Sinon `404 ORGANIZATION_NOT_FOUND`, identique à une organisation inexistante.

## Authentification

| Route | Session | Corps | Réponse |
| --- | --- | --- | --- |
| `POST /auth/register` | non | `email`, `password` (10 à 128 caractères), `name` | `202`, toujours la même réponse. Un code à 6 chiffres est envoyé par e-mail. Limite : 3/h par adresse, 10/h par IP |
| `POST /auth/verify-email` | non | `email`, `code` | `200 { verified }`. Code : 10 min, 5 essais, usage unique. Limite : 10/15 min par adresse |
| `POST /auth/resend-verification` | non | `email` | `202`, toujours la même réponse. 1 code par minute, 5 par heure |
| `POST /auth/login` | non | `email`, `password` | `200 { user }` et cookie ; ou `200 { twoFactorRequired: true, challengeToken, expiresAt }` si la double authentification est active (aucun cookie) |
| `POST /auth/2fa/verify` | non | `challengeToken`, `code` (TOTP à 6 chiffres ou code de secours) | `200 { user }` et cookie. Défi : 5 min, 5 essais, usage unique |
| `POST /auth/logout` | oui | | `200`, cookie effacé |
| `GET /auth/me` | oui | | `{ user, activeOrganizationId, organizations: [{ id, name, slug, status, role }] }` |
| `PATCH /auth/me` | oui | `name` | `{ user }`. Seul le nom est modifiable |
| `POST /auth/forgot-password` | non | `email` | `202`, toujours la même réponse. Un code est envoyé si un compte actif existe |
| `POST /auth/reset-password` | non | `email`, `code`, `newPassword` | `200`. Déconnecte toutes les sessions et lève un blocage |
| `POST /auth/change-password` | oui | `currentPassword`, `newPassword` | `200`, nouveau cookie ; les autres sessions sont déconnectées. 5 essais/15 min |
| `GET /auth/sessions` | oui | | `{ sessions: [{ id, createdAt, lastSeenAt, expiresAt, ipAddress, userAgent, current }] }` |
| `DELETE /auth/sessions/:id` | oui | | `200`. Une session d'un autre utilisateur donne `404` |
| `DELETE /auth/sessions` | oui | | `200 { revoked }`, session courante comprise |
| `POST /auth/2fa/setup` | oui | `password` | `{ secret, otpauthUri }` (pour un code QR). Rien n'est actif encore |
| `POST /auth/2fa/enable` | oui | `code` | `{ backupCodes: [10 codes] }`, montrés une seule fois |
| `POST /auth/2fa/disable` | oui | `password`, `code` | `200`. Refusé (`403 TWO_FACTOR_MANDATORY`) pour un SUPER_ADMIN |

Parcours d'inscription : `register` → l'utilisateur reçoit un code → `verify-email` → `login`. Une connexion avant la vérification donne `403 EMAIL_NOT_VERIFIED`.

## Organisations

| Route | Permission | Corps | Réponse |
| --- | --- | --- | --- |
| `POST /organizations` | e-mail vérifié | `name`, `contactEmail` (facultatif) | `201 { organization }`. L'utilisateur est OWNER, Starter est attribué **pour un mois** (`endsAt` = création + 1 mois civil, `DEFAULT_PLAN_DURATION_MONTHS`), l'organisation devient active. 5 organisations au plus par propriétaire |
| `GET /organizations` | | | les organisations de l'utilisateur |
| `GET /organizations/:id` | `organization.read` | | `{ organization }` |
| `PATCH /organizations/:id` | `organization.update` | `name`, `contactEmail`, `settings` (au moins un) | `{ organization }`. Le `slug` ne change jamais |
| `POST /organizations/:id/switch` | membre | | change l'organisation active de la session |
| `GET /organizations/:id/members` | `members.read` | | `{ members: [{ id, userId, name, email, role, joinedAt }] }` (`email` : `null` sauf pour OWNER et ADMIN) |
| `PATCH /organizations/:id/members/:memberId` | `members.update_role` | `role` : `ADMIN` ou `MEMBER` | `{ member }`. Le rôle du propriétaire ne change pas |
| `DELETE /organizations/:id/members/:memberId` | `members.remove` | | `200`. Pas le propriétaire, pas soi-même ; un ADMIN ne retire qu'un MEMBER |
| `GET /organizations/:id/subscription` | `subscription.read` (propriétaire et administrateurs) | | plan, dates, limites, places (`seats` : `limit`, `planSeats`, `extraSeats`, `members`, `pendingInvitations`), abonnement d'archive (`archive`, `null` s'il n'y en a jamais eu), `overLimits`. Jamais les notes internes |
| `GET /organizations/:id/subscription/summary` | **tout membre** | | `{ summary: { status, endsAt, daysRemaining, expiringSoon } }` : l'état et la date de fin, rien d'autre (ni offre, ni limites). `expiringSoon` : actif et fin dans **7 jours ou moins** (`SUBSCRIPTION_WARNING_DAYS`). `daysRemaining` arrondi au jour supérieur, `0` une fois la date passée. C'est ce qui alimente le bandeau d'avertissement de tous les écrans |
| `GET /organizations/:id/subscription/history` | `subscription.read` (propriétaire et administrateurs) | | `{ history: [{ id, kind: PLAN \| SEATS \| ARCHIVE, createdAt, source: AUTOMATIC \| PLATFORM, previous, next }] }`, du plus récent au plus ancien (50 au plus), avec des noms lisibles (« Business », « Lot de 5 utilisateurs ») et des tailles en octets. **Jamais le motif ni le nom de la personne** qui a fait le changement : ils restent internes |
| `GET /organizations/:id/usage` | `subscription.read` | | le stockage utilisé, réservé, disponible, et l'archive : voir « Documents » |
| `GET /plans` | public | | le catalogue : `plans` (les quatre offres), `seatPacks` (lots d'utilisateurs), `archiveTiers` (paliers d'archive), `billingPeriod`. Prix en francs CFA (`currency: "XOF"`), `null` : sur devis ou pas encore défini |

## Invitations

| Route | Permission | Corps | Réponse |
| --- | --- | --- | --- |
| `POST /organizations/:id/invitations` | `members.invite` | `email`, `role` : `ADMIN` ou `MEMBER` | `201 { invitation }`. Le lien part par e-mail ; le jeton n'est jamais dans la réponse. Un ADMIN n'invite que des MEMBER |
| `GET /organizations/:id/invitations?status=` | `invitations.read` | | l'historique (`PENDING`, `ACCEPTED`, `REVOKED`, `EXPIRED`) |
| `POST /organizations/:id/invitations/:invitationId/resend` | `invitations.manage` | | nouveau lien, l'ancien est invalidé. 1 par minute, 5 envois au plus |
| `DELETE /organizations/:id/invitations/:invitationId` | `invitations.manage` | | révoque une invitation en attente |
| `POST /invitations/accept` | session, e-mail vérifié | `token` | `{ organization }`. Il faut être connecté avec l'adresse invitée |

Le lien de l'e-mail pointe vers `${APP_URL}/invitations/accept?token=...` : c'est une page du frontend, qui appelle `POST /invitations/accept` avec le jeton (après connexion ou inscription avec la même adresse).

## Documents

Le fichier ne passe **jamais** par l'API : il voyage directement entre le navigateur et Amazon S3, par une adresse signée de courte durée. L'API tient la base : droits, place restante, état de chaque document. Toutes ces routes sont sous `/organizations/:id/` ; un document n'est jamais cherché par son seul identifiant, toujours dans l'organisation du membre (un document d'une autre organisation donne `404 DOCUMENT_NOT_FOUND`, comme un document inexistant). La clé S3 n'est jamais renvoyée.

### Envoyer un document (3 étapes)

```text
1. POST /organizations/:id/documents/upload/initiate   { name, size, contentType?, folderId? }
   -> 201 { document: { id, status: "PENDING", ... }, upload: { url, method: "PUT", headers, expiresAt, completeBefore } }
2. PUT  <upload.url>   avec les en-têtes de upload.headers (Content-Type), et un corps de EXACTEMENT `size` octets   (navigateur -> S3)
3. POST /organizations/:id/documents/upload/complete   { documentId }
   -> 200 { document: { status: "AVAILABLE", ... } }
```

À l'étape 1, le serveur vérifie le droit (`documents.upload`) et l'abonnement, **réserve** la place (la taille annoncée, d'un seul coup sous la ligne de l'organisation : deux envois simultanés ne peuvent pas dépasser le quota à eux deux), choisit lui-même la clé (`tenants/<organisation>/files/<document>`, jamais le nom du fichier) et signe l'adresse d'envoi. S3 refuse tout envoi d'une autre taille ou d'un autre type que ceux annoncés. À l'étape 3, le serveur lit la taille et le type **réels** de l'objet (HeadObject) : s'ils ne correspondent pas, l'objet est effacé et l'envoi refusé (`422 UPLOAD_INVALID`). Un envoi non finalisé n'est pas un document : il n'apparaît dans aucune liste et ne se télécharge pas. Répéter l'étape 3 est sans danger. La réservation dure 2 heures ; passé ce délai (`410 UPLOAD_EXPIRED`), il faut recommencer, et la place est rendue.

| Route | Permission | Corps / paramètres | Réponse |
| --- | --- | --- | --- |
| `POST …/documents/upload/initiate` | `documents.upload`, e-mail vérifié | `name` (1 à 255 caractères, sans `/` ni `\`), `size` (entier, 1 octet à 5 Gio), `contentType` (facultatif, `type/sous-type` sans paramètre ; défaut `application/octet-stream`), `folderId` (facultatif) | `201` voir ci-dessus. 300/h par utilisateur. 50 envois en cours au plus par organisation (`429 TOO_MANY_PENDING_UPLOADS`) |
| `POST …/documents/upload/complete` | `documents.upload` (auteur de l'envoi ou `documents.manage`) | `documentId` | `200 { document }` |
| `GET …/documents` | `documents.read` | **Recherche** `q` (dans le nom). **Filtres** : `folderId` (`root`, un dossier, ou absent : tous), `archived` (`true` : l'archive), `kind` (`pdf`, `image`, `video`, `audio`, `spreadsheet`, `document`, `text`, `archive`, `other`), `uploadedBy` (identifiant de l'auteur de l'envoi), `from` et `to` (période d'ajout, dates ISO 8601, bornes incluses). **Tri** : `sort` (`date` par défaut, `name`, `size`) et `order` (`desc` par défaut, `asc`). **Pagination** : `page` (à partir de 1), `pageSize` (1 à 100, 25 par défaut) | `{ documents }` ; `meta : { page, pageSize, total, totalPages }`. Une page au-delà de la dernière renvoie une liste vide avec le vrai `total`. Le tri par nom ignore les accents et la casse et range « fichier2 » avant « fichier10 » ; chaque tri se termine par l'identifiant, donc aucun document ne change de page d'une requête à l'autre. Un paramètre inconnu (l'ancien `limit`, `cursor`...) est refusé (`422`) |
| `GET …/documents/:documentId` | `documents.read` | | `{ document }` : `id, name, contentType, sizeBytes, status, folderId, archived, archivedAt, createdAt, updatedAt, createdBy: { id, name }` |
| `GET …/documents/:documentId/download` | `documents.download` | | `{ download: { url, expiresAt, filename, contentType, sizeBytes } }`. L'adresse est valable `DOWNLOAD_URL_TTL_SECONDS` (60 s par défaut) et force l'enregistrement du fichier : à redemander à chaque téléchargement. Une organisation suspendue ne télécharge pas ; un abonnement expiré n'empêche jamais de récupérer ses documents |
| `PATCH …/documents/:documentId` | auteur du document (`documents.upload`) ou `documents.manage`, e-mail vérifié | `name` et/ou `folderId` (`null` : retour à la racine) | `{ document }`. Impossible sur un document archivé (`409 INVALID_STATE`) ou pas encore disponible |
| `DELETE …/documents/:documentId` | auteur ou `documents.manage`, e-mail vérifié | | `200 { deleted: true }`. Suppression **logique** : le document disparaît et sa place est rendue tout de suite ; le fichier S3 est effacé après 7 jours (`maintenance:purge`) |
| `POST …/documents/:documentId/archive` | `documents.archive`, e-mail vérifié | | `{ document }`. Voir « Archive » |
| `POST …/documents/:documentId/restore` | `documents.archive`, e-mail vérifié | | `{ document }`. Remet le document dans le stockage de l'offre, s'il y a la place |
| `GET …/usage` | `subscription.read` | | `{ usage: { storage: { limitBytes, usedBytes, reservedBytes, availableBytes }, archive: { status, limitBytes, usedBytes, availableBytes } ou null, documents: { available, archived } } }` |

### Dossiers

Des dossiers **logiques** (des lignes de la base : dans S3, tout est à plat). Un nom est unique dans son dossier parent, sans tenir compte de la casse. 8 niveaux au plus, 2 000 dossiers par organisation.

| Route | Permission | Corps | Réponse |
| --- | --- | --- | --- |
| `GET …/folders` | `documents.read` | | `{ folders: [{ id, name, parentId, createdAt, updatedAt, shareCount, sharedWithMe }] }`, à plat (le client reconstruit l'arbre avec `parentId`). `shareCount` : avec combien de personnes le dossier est partagé directement (jamais lesquelles) ; `sharedWithMe` : ce dossier, ou un dossier qui le contient, est partagé AVEC moi |
| `POST …/folders` | `folders.manage`, e-mail vérifié | `name`, `parentId` (facultatif) | `201 { folder }`. `409 NAME_ALREADY_USED` |
| `PATCH …/folders/:folderId` | `folders.manage`, e-mail vérifié | `name` et/ou `parentId` (`null` : racine) | `{ folder }`. Jamais dans lui-même ni dans un de ses sous-dossiers |
| `DELETE …/folders/:folderId` | `folders.manage`, e-mail vérifié | | `200`. Un dossier qui contient quelque chose est refusé : `409 FOLDER_NOT_EMPTY` (`details : { folders, documents }`). Pour supprimer un dossier avec son contenu : `POST …/items/delete` |

La liste des documents (`GET …/documents`) accepte `folderId` : `root` (la racine seulement), l'identifiant d'un dossier (son contenu), ou rien (tous les dossiers : c'est ce que fait l'écran pendant une recherche ou avec un filtre). Les membres simples ne gèrent pas la structure (`folders.manage`) mais **rangent** leurs fichiers dans les dossiers existants. Les noms de dossiers sont visibles de tous les membres, jamais le contenu des fichiers qu'ils ne voient pas.

### Partager un dossier

Partager un dossier avec des **membres de la même organisation** leur donne de **voir et de télécharger tout ce qu'il contient**, sous-dossiers compris, **y compris les fichiers qu'on y ajoutera plus tard**, tant que le partage existe. Rien d'autre : ni modifier, ni supprimer, ni déplacer, ni repartager. L'accès suit le contenu : un fichier qui sort du dossier n'est plus visible, un fichier ou un dossier déplacé dedans le devient. Le partage est attaché au dossier : le déplacer ne le retire pas ; le supprimer, ou retirer un membre de l'organisation, supprime ses partages. **Copier un dossier ne copie pas ses partages** : la copie est privée.

Comme il expose aussi les fichiers envoyés par d'autres membres, il exige `folders.manage` **et** `documents.manage` (propriétaire et administrateurs), et un abonnement actif qui inclut `BASIC_SHARING`. Un fichier ajouté par un membre dans un dossier partagé devient visible des destinataires : les listes de dossiers disent qu'un dossier est partagé (`shareCount`, `sharedWithMe`, jamais avec qui) pour que l'écran puisse l'indiquer avant un dépôt ou un déplacement.

| Route | Permission | Corps | Réponse |
| --- | --- | --- | --- |
| `GET …/folders/:folderId/shares` | `folders.manage` + `documents.manage` | | `{ shares: [{ id, recipient, sharedBy, message, createdAt }] }` |
| `POST …/folders/:folderId/shares` | idem, e-mail vérifié | `recipientIds` (1 à 20), `message` (300 caractères, facultatif) | `201 { shares }`, `meta.created` : seuls les NOUVEAUX destinataires sont notifiés (partager deux fois ne notifie pas deux fois). `422 RECIPIENT_NOT_FOUND` pour tout destinataire qui n'est pas un membre actif de l'organisation (même réponse qu'un identifiant inconnu), `400` pour soi-même |
| `DELETE …/folders/:folderId/shares/:shareId` | gestionnaire, **ou** la personne qui avait partagé, **ou** le destinataire lui-même | | `200`. L'accès disparaît tout de suite ; le destinataire est prévenu si ce n'est pas lui (`FOLDER_SHARE_REVOKED`) |
| `GET …/shared-folders-with-me` | tout membre | | `{ folders: [{ share: { id, sharedAt, message, sharedBy }, folder: { id, name, parentId } }] }` : les dossiers partagés directement (leurs sous-dossiers en héritent) |

Notifications : `FOLDER_SHARED` (« X a partagé le dossier « Y » avec vous. ») et `FOLDER_SHARE_REVOKED`. Historique : `folder.shared`, `folder.share_revoked` (catégorie `sharing`).

### Opérations groupées : déplacer, copier, supprimer, télécharger en ZIP

Toutes prennent une **sélection** : `{ documentIds: [uuid], folderIds: [uuid] }` (200 fichiers et 100 dossiers choisis au plus, au moins un élément, objets stricts). Un dossier désigne **tout son contenu** (sous-dossiers compris) ; au plus **1 000 fichiers** au total par opération. Règles communes :

- **Tout ou rien** : si un seul élément est refusé (droit, nom déjà pris, quota, panne de S3), rien n'est modifié.
- Un identifiant inconnu, d'une autre organisation ou **qu'on n'a pas le droit de voir** (fichier privé d'un autre membre) fait échouer toute l'opération avec la **même réponse qu'un identifiant inexistant** (`404`) : on ne révèle pas lequel.
- Choisir un dossier **ne donne pas accès** aux fichiers des autres membres qu'il contient : seuls ceux qu'on voit sont lus, copiés ou archivés.
- Les droits sont ceux des opérations à l'unité, vérifiés pour chaque élément : un fichier n'est déplaçable et supprimable que par son auteur ou par ceux qui gèrent les documents ; les **dossiers exigent `folders.manage`** (propriétaire et administrateurs), et supprimer un dossier exige en plus `documents.manage`.
- Chaque élément déplacé, copié ou supprimé est écrit dans l'historique (une ligne par élément).

| Route | Permission | Corps | Réponse |
| --- | --- | --- | --- |
| `POST …/items/move` | e-mail vérifié | sélection + `targetFolderId` (`null` : racine) | `{ moved: { documents, folders } }`. Refus : un dossier dans lui-même ou un de ses sous-dossiers (`400`), plus de 8 niveaux (`400`), un nom de dossier déjà pris à l'arrivée (`409 NAME_ALREADY_USED`, `details : { names }`), un fichier archivé (`409 INVALID_STATE`), un dossier et un de ses fichiers choisis ensemble (`400`) |
| `POST …/items/copy` | `documents.upload` (+ `folders.manage` pour un dossier), e-mail vérifié | sélection + `targetFolderId` | `201 { copied: { documents, folders, bytes } }`. La copie se fait **chez S3** (rien ne transite par le serveur). Les copies appartiennent à la personne qui copie, ne gardent aucun partage, et se nomment « nom (copie).ext », « nom (copie 2).ext »... si le nom est pris. La place est **réservée d'un coup** (`403 STORAGE_QUOTA_EXCEEDED` sinon) ; si une copie échoue (`503`), la place est rendue et rien n'est créé |
| `POST …/items/delete` | e-mail vérifié | sélection | `{ deleted: { documents, folders } }`. Les dossiers sont supprimés **avec** tout leur contenu (envois en cours compris) ; les fichiers sont supprimés « logiquement » (place rendue tout de suite, effacement S3 après la période de conservation) |
| `POST …/items/archive` | `documents.archive`, e-mail vérifié | `documentIds` (1 à 200, fichiers seulement) | `{ archived: { documents, bytes } }`. **Tout ou rien** : si un seul fichier est refusé, rien ne change. La place est déplacée de l'offre vers l'archive en **une** instruction SQL pour le total (la même qui vérifie la limite). `403 ARCHIVE_NOT_AVAILABLE`, `403 ARCHIVE_QUOTA_EXCEEDED` (`details : { limitBytes, usedBytes, availableBytes, requestedBytes }`), `409 INVALID_STATE` si un fichier est déjà archivé, `404` pour un identifiant inconnu ou d'une autre organisation |
| `POST …/items/restore` | `documents.archive`, e-mail vérifié | idem | `{ restored: { documents, bytes } }`, tout ou rien : l'offre doit avoir la place pour **tous** (`403 STORAGE_QUOTA_EXCEEDED`, sinon rien ne bouge), `409` si un fichier n'est pas archivé |
| `POST …/items/zip` | `documents.download`, e-mail vérifié | sélection | `201 { download: { url, expiresAt, files, bytes, filename } }` : un **billet** à usage unique, valable deux minutes. `400` si aucun fichier (les dossiers vides ne sont pas inclus), `413 ARCHIVE_TOO_LARGE` au-delà de **500 fichiers ou 2 Gio** (`details : { files, bytes, maxFiles, maxBytes }`) |
| `GET …/downloads/:ticketId` | `documents.download` | | **L'archive ZIP, en flux** (`application/zip`, `Content-Disposition: attachment`). À ouvrir comme un lien (le navigateur la télécharge en flux), pas avec `fetch`. Le billet est consommé : inconnu, déjà utilisé, expiré, d'une autre personne ou d'une autre organisation : `404`. La visibilité des fichiers est **revérifiée à cet instant** ; au plus 2 archives en même temps par personne (`429`) |

L'archive est fabriquée en flux (les fichiers sont lus un à un depuis S3, jamais gardés en entier en mémoire), sans compression, sans Zip64. Les chemins viennent de la base : pas de `..`, pas de barre initiale, pas de caractère de contrôle ni de caractère interdit sous Windows, et deux fichiers du même nom ne s'écrasent pas (« doublon (2).txt »). Une panne de S3 en cours de route **interrompt** le flux (jamais une archive silencieusement incomplète). Chaque archive remise est écrite dans l'historique (`document.zip_downloaded`).

### Historique des opérations

`GET …/activity` (`activity.read` : propriétaire et administrateurs) : `{ activity: [{ id, action, actor: { id, name } ou null, resourceType, resourceId, metadata, createdAt }] }`, du plus récent au plus ancien, avec `meta` de pagination. Filtres : `category` (`all`, `files`, `folders`, `sharing`, `team`), `actorId`, `from`, `to`, `page`, `pageSize` (100 au plus). Les lignes sont celles de **cette** organisation ; ni clé S3, ni adresse signée, ni adresse IP. Actions : `document.uploaded`, `upload_failed`, `downloaded`, `zip_downloaded`, `renamed`, `moved`, `copied`, `deleted`, `archived`, `restored`, `purged`, `shared`, `share_revoked`, `folder.created`, `renamed`, `moved`, `copied`, `deleted`, et celles de l'équipe.

### Qui voit quels documents

Un document est **privé tant qu'il n'est pas partagé**. Un membre simple (`MEMBER`) voit les documents qu'il a lui-même envoyés, ceux qu'on a **partagés avec lui** un à un, et **tout ce qui est dans un dossier partagé avec lui** (sous-dossiers compris) ; le propriétaire (`OWNER`) et les administrateurs (`ADMIN`) voient tous ceux de l'organisation (permission `documents.manage`). Un document que l'on ne voit pas répond comme un document inexistant (`404 DOCUMENT_NOT_FOUND`) sur toutes les routes, liste et filtres compris. Un destinataire peut **voir et télécharger** le document partagé, rien d'autre : ni le modifier, ni le supprimer, ni l'archiver, ni le repartager.

**Choisir à l'envoi.** L'écran d'envoi demande « Qui pourra le voir ? » avant de partir : **« Moi seul » par défaut** (le propriétaire et les administrateurs voient tout, ce qui est écrit dans la fenêtre), ou des membres cochés. L'API n'a pas de champ de partage dans l'envoi : le fichier naît **toujours privé**, puis l'écran appelle `POST …/documents/:documentId/shares` une fois le fichier disponible. Si ce partage échoue, le fichier reste privé (jamais l'inverse) et l'écran le dit. Un fichier envoyé dans un dossier partagé est visible des destinataires du dossier, et la fenêtre le dit avant l'envoi.

`GET …/documents` ajoute `shareCount` à chaque document : avec combien de personnes il est partagé un à un (`0` : privé). Il n'est donné qu'à **son auteur et à ceux qui gèrent les documents** (jamais lesquelles, jamais aux destinataires), et sert aux pastilles « Privé », « Partagé · n » et « Dossier partagé » du tableau.

### Quota et réservation

Trois compteurs par organisation (`StorageUsage`) : `usedBytes` (documents disponibles et non archivés), `reservedBytes` (envois en cours) et `archiveUsedBytes` (documents archivés). Chaque changement est **une seule instruction SQL** qui vérifie la limite de l'abonnement et modifie le compteur en même temps ; une contrainte `CHECK` interdit tout compteur négatif. Refus : `403 STORAGE_QUOTA_EXCEEDED` avec `details : { limitBytes, usedBytes, reservedBytes, availableBytes, requestedBytes }`, ou `403 SUBSCRIPTION_INACTIVE`. Après une rétrogradation sous l'utilisé, rien n'est supprimé : les envois sont bloqués, la lecture et la suppression restent possibles.

### Archive

L'archive est un **stockage séparé** de celui de l'offre, avec son **propre abonnement** (acheté à part, attribué par le SUPER_ADMIN). Archiver un document le fait quitter le stockage de l'offre (qui retrouve sa place) et occupe l'espace d'archive : l'archive n'ajoute **rien** au stockage de l'offre, et le stockage de l'offre n'entame jamais l'archive.

- **Dans l'application.** Menu « Archives » (tous les membres) : la liste des fichiers archivés avec recherche, tri et pagination, l'espace d'archive (propriétaire et administrateurs), et pour chaque fichier « Télécharger », « Restaurer » (propriétaire et administrateurs) et « Supprimer » (l'auteur ou ceux qui gèrent les documents). Sur le tableau de bord, « Archiver » existe sur chaque ligne et dans la barre de la sélection (fichiers seulement : un dossier ne s'archive pas) ; la carte « Stockage » montre l'archive et renvoie vers « Archives ». L'écran passe par `POST …/items/archive` et `…/items/restore` (tout ou rien) et affiche tel quel le message du serveur quand il refuse.
- Sans abonnement d'archive actif : `403 ARCHIVE_NOT_AVAILABLE`. Archive pleine : `403 ARCHIVE_QUOTA_EXCEEDED` (`details : { limitBytes, usedBytes, availableBytes, requestedBytes }`), et le document reste actif.
- Un document archivé se télécharge et se supprime, mais ne se renomme ni ne se déplace (restaurez-le d'abord). Il est dans `GET …/documents?archived=true`.
- Restaurer demande un abonnement d'offre actif et assez de place dans le stockage de l'offre (sinon `403 STORAGE_QUOTA_EXCEEDED`, et le document reste archivé).
- Archive expirée, suspendue ou réduite sous l'utilisé : plus de nouvel archivage, mais rien n'est supprimé et les documents archivés restent téléchargeables.

## Partages

Le partage est **interne** : on partage avec un ou plusieurs **membres de la même organisation**, jamais en dehors. Il demande un abonnement actif qui inclut `BASIC_SHARING` (toutes les offres) et une organisation non suspendue ; lire ses partages et télécharger ce qui a déjà été partagé restent possibles quel que soit l'abonnement.

| Route | Qui | Corps / paramètres | Réponse |
| --- | --- | --- | --- |
| `POST /organizations/:id/documents/:documentId/shares` | l'auteur du document, ou `documents.manage` ; e-mail vérifié | `recipientIds` (1 à 20 identifiants d'utilisateurs, membres actifs de l'organisation), `message` (facultatif, 300 caractères) | `201 { shares }` si au moins un nouveau destinataire (`meta.created`), `200` sinon. Chaque **nouveau** destinataire reçoit une notification dans l'application ; partager de nouveau avec quelqu'un qui a déjà accès ne le prévient pas une seconde fois. 120/h par utilisateur |
| `GET …/documents/:documentId/shares` | l'auteur, ou `documents.manage` | | `{ shares: [{ id, recipient: { id, name }, sharedBy, message, createdAt }] }` : avec qui c'est partagé |
| `DELETE …/documents/:documentId/shares/:shareId` | l'auteur, la personne qui a partagé, `documents.manage`, **ou le destinataire lui-même** (il se retire de sa liste) | | `200 { revoked }`. Si ce n'est pas le destinataire qui retire, il reçoit une notification « ne partage plus » |
| `GET /organizations/:id/shared-with-me` | tout membre | `q`, `sort` (`date`, `name`, `size`), `order`, `page`, `pageSize` | `{ items: [{ share: { id, sharedAt, message, sharedBy }, document }] }`, `meta` : page, pageSize, total, totalPages. Les documents supprimés n'y sont plus |

Erreurs propres au partage : `422 RECIPIENT_NOT_FOUND` (`details : { invalid }`) pour un destinataire qui n'est pas un membre actif de l'organisation (même réponse pour un identifiant inconnu : on ne dit pas qui existe ailleurs), `400` pour soi-même, `409 INVALID_STATE` pour un envoi non finalisé, `403 SUBSCRIPTION_INACTIVE` et `403 ORGANIZATION_SUSPENDED`. Retirer un membre de l'organisation retire les partages dont il était destinataire.

## Partages entre organisations

On peut proposer un dossier ou un fichier à **une autre organisation**, mais jamais sans l'accord des deux côtés, jamais en écriture et jamais sans date de fin.

**Principe.** L'organisation qui partage (l'expéditrice) désigne l'organisation destinataire par son **identifiant** (`slug`, que la destinataire communique elle-même : il est affiché sur sa page « Partages externes »). Rien ne s'ouvre tant que **les administrateurs de la destinataire** n'ont pas accepté ; en acceptant ils choisissent qui, chez eux, voit le partage : les administrateurs seulement (`ADMINS`, par défaut) ou tous les membres (`ALL_MEMBERS`). L'accès est en **lecture seule** (voir et télécharger), sans repartage, et prend fin tout seul à la date choisie : **de 1 à 90 jours, obligatoire**, et imposé aussi par la base (contrainte `CHECK`). Les octets restent chez l'expéditrice (son préfixe S3, son quota) : rien n'est copié. Un dossier partagé donne tout son contenu, sous-dossiers compris, y compris ce qu'on y ajoute ensuite ; un fichier sorti du dossier n'est plus visible.

**Règles, vérifiées à chaque requête** (pas seulement à la création) :

- le partage appartient bien à l'organisation de la personne, est accepté, n'est ni retiré ni expiré ; l'organisation expéditrice et la destinataire sont toutes deux actives ; la personne est dans l'audience choisie. Sinon la réponse est toujours `404 NOT_FOUND` « Ce partage n'est pas disponible. », la même pour un partage inexistant, pas encore accepté, refusé, retiré, expiré, ou d'une autre organisation : on ne révèle pas lequel ;
- le fichier ou le dossier demandé est **dans** le partage (sinon le même 404) ; la clé S3, l'organisation expéditrice et les identifiants internes ne sont jamais renvoyés ;
- **envoyer** exige `external_sharing.manage` + `documents.manage` (+ `folders.manage` pour un dossier), l'e-mail vérifié et un abonnement actif qui inclut `EXTERNAL_SHARING` (à partir de Business). **Accepter, refuser, quitter** exige `external_sharing.manage` et une organisation active, mais aucune fonctionnalité d'offre : une organisation Starter peut recevoir ;
- **pas d'énumération** : proposer à un identifiant qui n'existe pas donne la même réponse que pour une organisation qui existe (le nom du destinataire n'apparaît chez l'expéditrice qu'**après acceptation**, jamais dans son historique avant) ; une proposition vers un identifiant inconnu ne peut jamais être acceptée (contrainte en base) ;
- plafonds : 20 demandes en attente vers une même organisation, 200 partages en cours par organisation expéditrice ; proposer deux fois la même chose à la même organisation est idempotent (`200`, `meta.created: false`, une seule notification) ; une organisation ne se partage rien à elle-même (`400`) ;
- **retrait immédiat des deux côtés** : l'expéditrice retire, la destinataire quitte ; l'accès disparaît à la requête suivante et l'autre organisation est prévenue ;
- chaque téléchargement est écrit dans l'historique **des deux organisations** (avec la personne et l'autre organisation).

| Route | Permission | Corps / paramètres | Réponse |
| --- | --- | --- | --- |
| `POST …/folders/:folderId/external-shares` | `external_sharing.manage` + `documents.manage` + `folders.manage`, e-mail vérifié, `EXTERNAL_SHARING` | `recipientSlug`, `expiresInDays` (entier de 1 à 90, obligatoire), `message` (300 caractères, facultatif) | `201 { share }` (`200` si déjà proposé, `meta.created`). `400` : soi-même, plafond atteint ; `403 FEATURE_NOT_AVAILABLE`, `SUBSCRIPTION_INACTIVE`, `ORGANIZATION_SUSPENDED` ; `422` pour toute propriété inconnue, durée absente ou hors de 1 à 90. 30/h par utilisateur |
| `POST …/documents/:documentId/external-shares` | idem sans `folders.manage` | idem | idem ; `409 INVALID_STATE` si le fichier n'est pas encore disponible |
| `GET …/external-shares?direction=sent\|received` | `sent` : `external_sharing.manage` ; `received` : tout membre | `direction` (`received` par défaut) | `{ shares: [{ id, direction, status, audience, message, expiresAt, createdAt, respondedAt, lastAccessAt, resource: { type, name }, counterpart: { name, slug }, createdBy }] }`. `status` : `PENDING`, `ACCEPTED`, `REJECTED`, `REVOKED`, ou `EXPIRED` (déduit de la date, sans attendre un traitement). `received` : les administrateurs voient les demandes et tout ce qui a été accepté ; un simple membre voit seulement ce qui est accepté, ouvert à tous les membres et encore valable |
| `POST …/external-shares/:shareId/respond` | `external_sharing.manage` (organisation destinataire) | `accept` (booléen), `audience` (`ADMINS` ou `ALL_MEMBERS`, seulement avec `accept: true`) | `200 { share }`. `409 INVALID_STATE` : déjà traitée, expirée, ou organisation expéditrice inactive. Une seule réponse compte (mise à jour atomique). L'expéditeur et les administrateurs de l'expéditrice sont notifiés |
| `DELETE …/external-shares/:shareId` | `external_sharing.manage` (l'une ou l'autre organisation) | | `200 { revoked }`. `409` si le partage n'est plus actif. Côté destinataire, c'est « quitter » |
| `GET …/external-shares/:shareId/content?folderId=` | tout membre dans l'audience (de l'organisation **destinataire**) | `folderId` (un dossier DANS le partage ; par défaut sa racine) | `{ content: { share: { id, ownerName, resource, expiresAt }, path, folders, documents } }`. `path` commence par la racine du partage ; vide pour un fichier partagé seul. 600 requêtes / 10 min |
| `GET …/external-shares/:shareId/documents/:documentId/download` | `documents.download`, dans l'audience | | `{ download: { url, expiresAt, filename, contentType, sizeBytes } }`. Adresse S3 signée de quelques secondes, après contrôle. 300 / 10 min |

Toutes ces routes sont sous `/organizations/:id`, où `:id` est l'organisation **de la personne** (la destinataire pour `content` et `download`), jamais celle qui partage : l'accès à l'organisation expéditrice ne passe que par le partage.

Notifications : `EXTERNAL_SHARE_REQUESTED` (aux administrateurs de la destinataire), `EXTERNAL_SHARE_ACCEPTED` et `EXTERNAL_SHARE_REJECTED` (à l'expéditeur et aux administrateurs de l'expéditrice), `EXTERNAL_SHARE_REVOKED` (aux administrateurs de l'autre organisation). Historique (catégorie `sharing`, dans les deux organisations) : `external_share.created`, `accepted`, `rejected`, `revoked`, `downloaded`. L'historique de l'une affiche le **nom** de la personne de l'autre qui a accepté ou téléchargé, et le nom de l'autre organisation seulement une fois le partage accepté.

## Notifications (dans l'application)

Une notification est écrite dans la **même transaction** que l'événement qui la cause (pas de partage sans notification, ni l'inverse). Elles appartiennent à la personne : chacun ne lit, ne marque et ne compte que les siennes, et ne voit que celles des organisations dont il est encore membre. Types : `DOCUMENT_SHARED` (« X a partagé « document » avec vous »), `SHARE_REVOKED` (« X ne partage plus « document » avec vous »), `FOLDER_SHARED`, `FOLDER_SHARE_REVOKED`, et pour les partages entre organisations `EXTERNAL_SHARE_REQUESTED`, `EXTERNAL_SHARE_ACCEPTED`, `EXTERNAL_SHARE_REJECTED`, `EXTERNAL_SHARE_REVOKED` (« L'organisation « A » vous propose de partager « B ». »). Elles ne contiennent jamais de clé S3 ni de contenu. Pas d'e-mail.

| Route | Paramètres | Réponse |
| --- | --- | --- |
| `GET /notifications` | `unread` (`true` : les non lues), `page`, `pageSize` (50 au plus, 10 par défaut) | `{ notifications: [{ id, type, text, message, read, createdAt, organizationId, resource: { type, id } }] }`, `meta` : page, pageSize, total, totalPages, **`unreadCount`** (la pastille de la cloche). L'écran interroge toutes les 30 s |
| `POST /notifications/:id/read` | | `200`. Sans effet si déjà lue ; la notification d'un autre utilisateur donne `404` |
| `POST /notifications/read-all` | | `200 { marked }` |

## Administration de la plateforme (SUPER_ADMIN)

Réservée au rôle de plateforme `SUPER_ADMIN`, qui s'attribue **uniquement** par la commande du serveur (`npm run admin:grant-super-admin`), jamais par une route. Chaque route commence par `requireSuperAdmin` : le rôle est relu en base à chaque requête (le retirer coupe l'accès tout de suite) et la **double authentification doit être active** (`TWO_FACTOR_MANDATORY` sinon). Un utilisateur ordinaire, même propriétaire d'une organisation, reçoit `403` ; sans session, `401`. Ces routes ne passent pas par `requireMembership` : le rôle de plateforme n'ouvre **aucune** organisation (`GET /organizations/:id/documents` répond `404` à un SUPER_ADMIN qui n'en est pas membre).

**Ce que l'administration ne montre jamais** : le nom, le contenu ou la clé S3 d'un document (seulement des compteurs), un mot de passe, un secret ou un jeton. Un test lit le code du service pour vérifier qu'il n'interroge pas les documents.

**Chaque écriture est inscrite dans le journal d'audit** (`AdminAuditLog`, que la base refuse de modifier ou de supprimer), **dans la même transaction** que le changement : pas de changement sans trace, ni de trace sans changement. Les écritures exigent une adresse vérifiée ; chaque route est limitée à 600 appels par 10 minutes et par administrateur. Les tailles sont en **octets**. Les paiements se font hors plateforme : ces routes enregistrent ce que l'administrateur a constaté. Le champ facultatif `reason` (300 caractères) est gardé dans l'historique et le journal ; `notes` (1 000 caractères) est une note interne, **jamais montrée à l'organisation**.

| Route | Corps ou paramètres | Effet |
| --- | --- | --- |
| `GET /admin/dashboard` | | `{ dashboard }` : organisations (total, actives, suspendues), comptes, documents (compteurs), stockage utilisé, répartition des offres, abonnements à renouveler sous 30 jours |
| `GET /admin/organizations` | `q` (nom, identifiant, e-mail de contact), `plan`, `status` (`ACTIVE`, `SUSPENDED`), `page`, `pageSize` (100 au plus, 25 par défaut) | `{ organizations: [{ id, name, owner, members, plan, subscriptionStatus, endsAt, storageUsedBytes, storageLimitBytes, maxUsers, hasArchive, status }] }`, `meta` de pagination |
| `GET /admin/organizations/:id` | | `{ organization }` : abonnement, lots, archive, usage, compteurs, droits réels (`effective`). `404` si inconnue |
| `PATCH /admin/organizations/:id/status` | `{ status: "ACTIVE" \| "SUSPENDED", reason? }` | Suspend ou réactive. Une organisation suspendue ne modifie ni ne télécharge plus rien, et ses sessions perdent leur organisation active. `409` si l'état est déjà celui demandé |
| `POST /admin/organizations/:id/subscription` | `{ planCode, endsAt?, storageLimitBytes?, maxUsers?, features?, notes?, reason? }` | Attribue ou change l'offre (`201`). Les limites de l'offre sont **copiées** dans l'abonnement ; les champs facultatifs les personnalisent, et sont **obligatoires pour Enterprise** (`422`). Sans personnalisation, celle d'une attribution précédente est effacée. Une rétrogradation ne supprime rien |
| `PATCH /admin/organizations/:id/subscription` | `{ status?: "ACTIVE" \| "SUSPENDED" \| "CANCELLED", endsAt? (ISO ou `null`), storageLimitBytes?, maxUsers?, features?, notes?, reason? }`, au moins un champ | Suspend, réactive, annule, change la date de fin ou les limites. `404` si l'organisation n'a pas d'abonnement |
| `GET /admin/organizations/:id/subscription-history` | | `{ history: [{ kind: PLAN \| SEATS \| ARCHIVE, previous, next, reason, changedBy, createdAt }] }`, du plus récent au plus ancien |
| `POST /admin/organizations/:id/seat-packs` | `{ packCode: "SEATS_5" \| "SEATS_20", endsAt?, notes? }` | Ajoute un lot d'utilisateurs (`201`) |
| `DELETE /admin/organizations/:id/seat-packs/:grantId` | | Annule un lot. Les membres présents restent ; seules les nouvelles invitations sont bloquées. `404` si le lot n'est pas celui de cette organisation |
| `PUT /admin/organizations/:id/archive` | `{ tierCode?, storageLimitBytes?, status?, endsAt?, notes? }`, un palier **ou** une taille | Attribue ou modifie l'abonnement d'archive. Réduire ou annuler ne supprime rien : l'archivé reste téléchargeable |
| `GET /admin/users` | `q` (nom, e-mail), `page`, `pageSize` | `{ users: [{ id, name, email, platformRole, emailVerified, twoFactorEnabled, organizations, createdAt, lastLoginAt }] }` |
| `GET /admin/audit-logs` | `action`, `page`, `pageSize` | `{ logs: [{ action, admin, targetType, targetId, organizationName, metadata, createdAt }] }`, du plus récent au plus ancien |

Actions du journal : `organization.status_changed`, `subscription.assigned`, `subscription.updated`, `seat_pack.granted`, `seat_pack.cancelled`, `archive.set`. Chaque entrée porte l'administrateur, l'organisation visée, son adresse IP et des métadonnées sans secret (de, vers, limites, motif).

Écrans correspondants (visibles du seul SUPER_ADMIN, menu « Administration ») : `/admin` (chiffres, liste avec recherche et filtres), `/admin/organization?id=…` (attribuer, ajuster, suspendre, lots, archive, historique), `/admin/users`, `/admin/audit`.

## Codes d'erreur

| Code | Statut | Quand |
| --- | --- | --- |
| `UNAUTHORIZED` | 401 | pas de session valide |
| `FORBIDDEN` | 403 | session valide, droit insuffisant ; ou origine de la requête refusée |
| `VALIDATION_ERROR` | 422 | données invalides ou propriété inconnue |
| `INVALID_REQUEST`, `PAYLOAD_TOO_LARGE` | 400, 413 | corps absent, pas du JSON, plus de 64 Ko |
| `RATE_LIMIT_EXCEEDED` | 429 | trop de tentatives (`Retry-After`) |
| `INVALID_CREDENTIALS` | 401, 403 | adresse ou mot de passe incorrect (identique pour une adresse inconnue) ; 403 pour un mot de passe actuel faux |
| `EMAIL_NOT_VERIFIED`, `ACCOUNT_SUSPENDED` | 403 | après un bon mot de passe seulement |
| `INVALID_CODE` | 400 | code (e-mail, double authentification) faux, expiré ou épuisé |
| `WEAK_PASSWORD` | 422 | mot de passe trop court, trop courant ou tiré de l'identité |
| `TWO_FACTOR_ALREADY_ENABLED`, `TWO_FACTOR_NOT_ENABLED` | 409 | |
| `TWO_FACTOR_MANDATORY` | 403 | SUPER_ADMIN sans double authentification |
| `ORGANIZATION_NOT_FOUND`, `MEMBER_NOT_FOUND`, `NOT_FOUND` | 404 | inexistant **ou** inaccessible (même réponse) |
| `ORGANIZATION_SUSPENDED` | 403 | modification d'une organisation suspendue |
| `ORGANIZATION_LIMIT_REACHED` | 403 | 5 organisations déjà possédées |
| `LAST_OWNER` | 409 | modifier ou retirer le propriétaire |
| `ALREADY_MEMBER`, `INVITATION_ALREADY_PENDING` | 409 | |
| `INVALID_INVITATION` | 400, 409 | jeton inconnu, pour une autre adresse, déjà utilisé ou révoqué (une seule réponse) |
| `INVITATION_EXPIRED` | 410 | |
| `SUBSCRIPTION_LIMIT_REACHED` | 403 | plus de place dans l'offre (`details`) |
| `SUBSCRIPTION_INACTIVE` | 403 | abonnement suspendu, expiré ou annulé |
| `FEATURE_NOT_AVAILABLE` | 403 | fonctionnalité hors de l'offre |
| `STORAGE_QUOTA_EXCEEDED` | 403 | plus de place dans le stockage de l'offre (`details`) |
| `ARCHIVE_TOO_LARGE` | 413 | archive ZIP au-delà de 500 fichiers ou de 2 Gio (`details`) |
| `ARCHIVE_NOT_AVAILABLE`, `ARCHIVE_QUOTA_EXCEEDED` | 403 | pas d'abonnement d'archive actif ; archive pleine (`details`) |
| `DOCUMENT_NOT_FOUND`, `FOLDER_NOT_FOUND` | 404 | inexistant **ou** d'une autre organisation (même réponse) |
| `RECIPIENT_NOT_FOUND` | 422 | destinataire d'un partage qui n'est pas un membre actif de l'organisation (`details : { invalid }`) |
| `FOLDER_NOT_EMPTY`, `NAME_ALREADY_USED`, `INVALID_STATE` | 409 | dossier plein ; nom déjà pris dans ce dossier ; opération impossible dans l'état actuel (document archivé, déjà archivé...) |
| `UPLOAD_INVALID` | 409, 422 | 409 : le fichier n'est pas encore arrivé sur S3 (réessayez) ; 422 : sa taille ou son type ne correspondent pas à l'annonce, il est refusé et effacé |
| `UPLOAD_EXPIRED` | 410 | la réservation de l'envoi a expiré : recommencez |
| `TOO_MANY_PENDING_UPLOADS` | 429 | 50 envois déjà en cours dans l'organisation |
| `STORAGE_UNAVAILABLE` | 503 | S3 ne répond pas ou n'est pas configuré (jamais de détail) |
| `INTERNAL_SERVER_ERROR` | 500 | jamais de détail : voir `X-Request-Id` dans les journaux |

## Rôles et permissions

| Permission | OWNER | ADMIN | MEMBER |
| --- | :-: | :-: | :-: |
| `organization.read`, `members.read` | oui | oui | oui |
| `documents.read`, `documents.upload`, `documents.download` | oui | oui | oui |
| `members.invite`, `members.remove`, `invitations.read`, `invitations.manage`, `activity.read` | oui | oui | non |
| `documents.manage`, `documents.archive`, `folders.manage` | oui | oui | non |
| `external_sharing.manage` (envoyer, accepter, refuser, retirer un partage avec une autre organisation) | oui | oui | non |
| `subscription.read` (offre, limites, dates, historique, usage) | oui | oui | non |
| `organization.update`, `members.update_role` | oui | non | non |

Un simple membre voit tout de même **l'état et la date de fin** de l'abonnement (`GET /subscription/summary`), pour être prévenu quand elle approche. Le changement de permission d'un rôle passe par `npm run db:seed` (qui synchronise les tables de rôles), puis un redémarrage du serveur (les permissions sont gardées en mémoire).

Un membre dépose et télécharge, et ne renomme, déplace ou supprime que **ses propres** documents (`documents.upload`) ; `documents.manage` ouvre ceux des autres. Règles qui dépendent de la personne visée, dans `member.service.ts` et `invitation.service.ts` : un ADMIN n'invite et ne retire que des MEMBER ; personne ne change le rôle du propriétaire ni ne le retire ; personne ne se retire soi-même par cette route. Le SUPER_ADMIN est un rôle de **plateforme**, sans effet sur les organisations : il n'ouvre l'accès à aucune d'elles.

## Offres

Les prix sont en **francs CFA (XOF)**, sans centimes. HYPOTHÈSE à confirmer : chaque prix est **par mois** (`BILLING_PERIOD` dans `server/config/plans.ts`).

| | Starter | Business | Professional | Enterprise |
| --- | --- | --- | --- | --- |
| Prix | 3 000 FCFA | 15 000 FCFA | 50 000 FCFA | sur devis |
| Stockage actif | 100 Mo | 20 Go | 100 Go | à définir |
| Utilisateurs | 2 | 5 | 15 | à définir |

**Lots d'utilisateurs** (s'ajoutent aux utilisateurs de l'offre, tant que l'offre est active) : **5 utilisateurs pour 5 000 FCFA**, **20 utilisateurs pour 18 000 FCFA**. Au-delà : sur devis (offre Enterprise ou limite personnalisée accordée par le SUPER_ADMIN). Les lots se cumulent ; l'API ne plafonne pas leur nombre, c'est le SUPER_ADMIN qui les attribue.

**Archive** (abonnement séparé, stockage séparé) : un premier palier de **500 Mo**, ses prix et les paliers suivants ne sont **pas encore définis** (`price: null` dans `GET /plans`). Le SUPER_ADMIN peut attribuer une taille libre.

(1 Go = 1024 Mo.) Aucun paiement dans DocDoc : un SUPER_ADMIN attribue l'offre, les lots et l'archive après avoir constaté le paiement (fonctions `assignDefaultPlan`, `grantSeatPack`, `cancelSeatPack`, `setArchiveSubscription` de `subscription.service.ts`, qu'appellent les routes `/admin/...`, voir la section « Administration de la plateforme »). Starter est attribué automatiquement à toute nouvelle organisation, **pour un mois** : à la date de fin l'abonnement devient « expiré » (les envois et les invitations sont bloqués, rien n'est supprimé) jusqu'à ce qu'un SUPER_ADMIN attribue ou renouvelle une offre. Les organisations créées avant ce changement n'ont pas de date de fin. Les fonctionnalités de chaque offre sont dans `server/config/plans.ts` ; `EXTERNAL_SHARING` (envoyer un partage à une autre organisation) est incluse à partir de **Business** (HYPOTHÈSE à confirmer : recevoir n'exige aucune offre). Une invitation en attente occupe une place. Après une rétrogradation au-dessus de la limite, rien n'est supprimé : les nouvelles invitations et les nouveaux envois sont bloqués et `overLimits.users` passe à `true`.
