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
| `POST /organizations` | e-mail vérifié | `name`, `contactEmail` (facultatif) | `201 { organization }`. L'utilisateur est OWNER, Starter est attribué, l'organisation devient active. 5 organisations au plus par propriétaire |
| `GET /organizations` | | | les organisations de l'utilisateur |
| `GET /organizations/:id` | `organization.read` | | `{ organization }` |
| `PATCH /organizations/:id` | `organization.update` | `name`, `contactEmail`, `settings` (au moins un) | `{ organization }`. Le `slug` ne change jamais |
| `POST /organizations/:id/switch` | membre | | change l'organisation active de la session |
| `GET /organizations/:id/members` | `members.read` | | `{ members: [{ id, userId, name, email, role, joinedAt }] }` (`email` : `null` sauf pour OWNER et ADMIN) |
| `PATCH /organizations/:id/members/:memberId` | `members.update_role` | `role` : `ADMIN` ou `MEMBER` | `{ member }`. Le rôle du propriétaire ne change pas |
| `DELETE /organizations/:id/members/:memberId` | `members.remove` | | `200`. Pas le propriétaire, pas soi-même ; un ADMIN ne retire qu'un MEMBER |
| `GET /organizations/:id/subscription` | `subscription.read` | | plan, limites, places (`seats`), `overLimits` |
| `GET /plans` | public | | les quatre offres |

## Invitations

| Route | Permission | Corps | Réponse |
| --- | --- | --- | --- |
| `POST /organizations/:id/invitations` | `members.invite` | `email`, `role` : `ADMIN` ou `MEMBER` | `201 { invitation }`. Le lien part par e-mail ; le jeton n'est jamais dans la réponse. Un ADMIN n'invite que des MEMBER |
| `GET /organizations/:id/invitations?status=` | `invitations.read` | | l'historique (`PENDING`, `ACCEPTED`, `REVOKED`, `EXPIRED`) |
| `POST /organizations/:id/invitations/:invitationId/resend` | `invitations.manage` | | nouveau lien, l'ancien est invalidé. 1 par minute, 5 envois au plus |
| `DELETE /organizations/:id/invitations/:invitationId` | `invitations.manage` | | révoque une invitation en attente |
| `POST /invitations/accept` | session, e-mail vérifié | `token` | `{ organization }`. Il faut être connecté avec l'adresse invitée |

Le lien de l'e-mail pointe vers `${APP_URL}/invitations/accept?token=...` : c'est une page du frontend, qui appelle `POST /invitations/accept` avec le jeton (après connexion ou inscription avec la même adresse).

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
| `INTERNAL_SERVER_ERROR` | 500 | jamais de détail : voir `X-Request-Id` dans les journaux |

## Rôles et permissions

| Permission | OWNER | ADMIN | MEMBER |
| --- | :-: | :-: | :-: |
| `organization.read`, `members.read` | oui | oui | oui |
| `members.invite`, `members.remove`, `invitations.read`, `invitations.manage`, `activity.read` | oui | oui | non |
| `organization.update`, `members.update_role`, `subscription.read` | oui | non | non |

Règles qui dépendent de la personne visée, dans `member.service.ts` et `invitation.service.ts` : un ADMIN n'invite et ne retire que des MEMBER ; personne ne change le rôle du propriétaire ni ne le retire ; personne ne se retire soi-même par cette route. Le SUPER_ADMIN est un rôle de **plateforme**, sans effet sur les organisations : il n'ouvre l'accès à aucune d'elles.

## Offres

| | Starter | Business | Professional | Enterprise |
| --- | --- | --- | --- | --- |
| Prix | gratuit | 5 € / mois | 12 € / mois | sur devis |
| Stockage | 500 Mo | 20 Go | 100 Go | à définir |
| Utilisateurs | 2 | 5 | 15 | à définir |

(1 Go = 1024 Mo.) Aucun paiement dans DocDoc : un SUPER_ADMIN attribue le plan. Les fonctionnalités de chaque offre sont dans `server/config/plans.ts`. Une invitation en attente occupe une place. Après une rétrogradation au-dessus de la limite, rien n'est supprimé : les nouvelles invitations sont bloquées et `overLimits.users` passe à `true`.
