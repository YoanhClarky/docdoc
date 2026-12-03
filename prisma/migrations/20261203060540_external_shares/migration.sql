-- CreateEnum
CREATE TYPE "ExternalShareStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ExternalShareAudience" AS ENUM ('ADMINS', 'ALL_MEMBERS');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE 'EXTERNAL_SHARE_REQUESTED';
ALTER TYPE "NotificationType" ADD VALUE 'EXTERNAL_SHARE_ACCEPTED';
ALTER TYPE "NotificationType" ADD VALUE 'EXTERNAL_SHARE_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE 'EXTERNAL_SHARE_REVOKED';

-- CreateTable
CREATE TABLE "ExternalShare" (
    "id" UUID NOT NULL,
    "ownerOrganizationId" UUID NOT NULL,
    "recipientOrganizationId" UUID,
    "recipientSlug" VARCHAR(80) NOT NULL,
    "folderId" UUID,
    "documentId" UUID,
    "status" "ExternalShareStatus" NOT NULL DEFAULT 'PENDING',
    "audience" "ExternalShareAudience" NOT NULL DEFAULT 'ADMINS',
    "message" VARCHAR(300),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "respondedById" UUID,
    "respondedAt" TIMESTAMPTZ(3),
    "revokedById" UUID,
    "revokedAt" TIMESTAMPTZ(3),
    "lastAccessAt" TIMESTAMPTZ(3),

    CONSTRAINT "ExternalShare_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExternalShare_ownerOrganizationId_createdAt_idx" ON "ExternalShare"("ownerOrganizationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ExternalShare_recipientOrganizationId_status_idx" ON "ExternalShare"("recipientOrganizationId", "status");

-- AddForeignKey
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_ownerOrganizationId_fkey" FOREIGN KEY ("ownerOrganizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_recipientOrganizationId_fkey" FOREIGN KEY ("recipientOrganizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_respondedById_fkey" FOREIGN KEY ("respondedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------------
-- Garde-fous que Prisma ne sait pas exprimer : ils sont dans la base, donc valables quel que soit le code qui écrit.
-- ---------------------------------------------------------------------------------------------------------------------

-- Un partage externe porte sur UN fichier OU UN dossier, jamais les deux ni aucun.
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_one_resource"
  CHECK (("folderId" IS NOT NULL AND "documentId" IS NULL) OR ("folderId" IS NULL AND "documentId" IS NOT NULL));

-- Une date de fin obligatoire, après la création et au plus 90 jours plus tard (une heure de marge pour l'horloge).
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_expiry_window"
  CHECK ("expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + INTERVAL '90 days 1 hour');

-- Une organisation ne se partage rien à elle-même.
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_not_self"
  CHECK ("recipientOrganizationId" IS NULL OR "recipientOrganizationId" <> "ownerOrganizationId");

-- Accepté : il faut un destinataire connu et quelqu'un qui a accepté. Un partage sans destinataire connu ne peut donc jamais s'ouvrir.
ALTER TABLE "ExternalShare" ADD CONSTRAINT "ExternalShare_accepted_has_recipient"
  CHECK ("status" <> 'ACCEPTED' OR ("recipientOrganizationId" IS NOT NULL AND "respondedAt" IS NOT NULL));

-- Un seul partage en cours (en attente ou accepté) par ressource et par destinataire saisi.
CREATE UNIQUE INDEX "ExternalShare_one_open_per_resource"
  ON "ExternalShare" ("ownerOrganizationId", "recipientSlug", COALESCE("folderId", "documentId"))
  WHERE "status" IN ('PENDING', 'ACCEPTED');

-- Les organisations qui existent déjà : la nouvelle fonctionnalité d'offre est ajoutée aux abonnements Business, Professional et Enterprise
-- (les fonctionnalités sont copiées dans l'abonnement à l'attribution : sans cela, seules les offres attribuées après ce changement l'auraient).
UPDATE "Subscription" AS s
   SET "features" = array_append(s."features", 'EXTERNAL_SHARING')
  FROM "Plan" AS p
 WHERE s."planId" = p."id"
   AND p."code" IN ('BUSINESS', 'PROFESSIONAL', 'ENTERPRISE')
   AND NOT ('EXTERNAL_SHARING' = ANY (s."features"));
