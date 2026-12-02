# DocDoc, architecture du backend

Ce document fixe les choix avant le code, comme le demande le cahier des charges (`prompt.txt`, §22). Il est mis à jour à chaque module. **Fait et testé : modules 1 à 7 (socle, base de données, authentification, organisations, rôles, invitations, plans) et l'attribution du premier SUPER_ADMIN.** Restent : S3, documents et quotas, partages, routes `/admin`, historique consultable, e-mails d'abonnement, OpenAPI.

## 1. Les trois couches

```
app/api/v1/**/route.ts      HTTP seulement : lit la requête, appelle un service, formate la réponse
server/modules/<domaine>/   règles métier (services) : ne connaissent ni Request ni Response
server/db/                  accès aux données (Prisma, requêtes de lecture réutilisées)
```

Un Route Handler ne contient jamais de règle métier ni de requête. Un service ne lit jamais un cookie ni un en-tête : il reçoit un **acteur** déjà authentifié (`{ userId, sessionId, ip }`) et les paramètres validés. C'est ce qui permet de tester les règles sans serveur HTTP.

## 2. Organisation des dossiers

```
app/api/v1/                 routes (auth/, organizations/, invitations/, plans/)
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
    plans/                  offres, abonnements, droits (« entitlements »)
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

`User`, `Session`, `OneTimeCode` (vérification d'e-mail et mot de passe oublié), `TwoFactorChallenge`, `TwoFactorBackupCode`, `Organization`, `Role`, `Permission`, `RolePermission`, `OrganizationMember`, `OrganizationInvitation`, `Plan`, `Subscription`, `SubscriptionHistory`, `StorageUsage`, `ActivityLog`, `AdminAuditLog`.

Écarts assumés avec la liste du §13, pour éviter les doublons inutiles :

- `VerificationToken`, `PasswordResetToken` et `EmailVerification` sont **une seule table**, `OneTimeCode`, avec un champ `purpose`.
- `Account` (comptes OAuth d'Auth.js) n'est pas créée : il n'y a pas de connexion par un fournisseur externe.
- `Document`, `DocumentUpload`, `DocumentShare`, `DocumentShareAccess`, `Folder` arrivent avec leurs modules (migrations suivantes).

Identifiants : UUID v7 (colonne `uuid`). Octets : `BigInt`. Adresses e-mail : stockées en minuscules, unicité sur la valeur normalisée. Contraintes qui dépassent Prisma (une seule invitation en attente par organisation et adresse, déclencheur d'immutabilité) : écrites en SQL dans la migration.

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
| Corps de requête géant | lecture limitée à 64 Ko pour le JSON |

## 8. Hors périmètre de cette phase

Paiements, interface, S3, documents, partages, routes `/admin` (le Super Admin n'a pour l'instant que son script d'attribution), envoi réel d'e-mails tant que `MAIL_PASSWORD` n'est pas renseigné (les messages sont alors écrits dans la console du serveur, en développement seulement).
