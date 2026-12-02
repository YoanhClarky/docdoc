-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('PENDING', 'AVAILABLE', 'DELETED');

-- CreateEnum
CREATE TYPE "UploadStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED', 'EXPIRED');

-- AlterTable : les prix passent des centimes d'euro aux francs CFA. On renomme la colonne (pas de perte) et on
-- efface les anciens montants, qui ne sont plus dans la bonne unité : `npm run db:seed` écrit les nouveaux aussitôt.
ALTER TABLE "Plan" RENAME COLUMN "priceMonthlyCents" TO "price";
ALTER TABLE "Plan" ALTER COLUMN "currency" SET DEFAULT 'XOF';
UPDATE "Plan" SET "price" = NULL, "currency" = 'XOF';

-- AlterTable
ALTER TABLE "StorageUsage" ADD COLUMN     "archiveUsedBytes" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "SubscriptionHistory" ADD COLUMN     "kind" VARCHAR(16) NOT NULL DEFAULT 'PLAN';

-- CreateTable
CREATE TABLE "SeatPackGrant" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "packCode" VARCHAR(20) NOT NULL,
    "seats" INTEGER NOT NULL,
    "price" INTEGER NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "startsAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMPTZ(3),
    "assignedById" UUID,
    "adminNotes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeatPackGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchiveSubscription" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "tierCode" VARCHAR(20),
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "storageLimitBytes" BIGINT NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMPTZ(3),
    "assignedById" UUID,
    "adminNotes" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ArchiveSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Folder" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "parentId" UUID,
    "name" VARCHAR(120) NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Folder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "folderId" UUID,
    "name" VARCHAR(255) NOT NULL,
    "contentType" VARCHAR(127) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "storageKey" VARCHAR(200) NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'PENDING',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "availableAt" TIMESTAMPTZ(3),
    "archivedAt" TIMESTAMPTZ(3),
    "archivedById" UUID,
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" UUID,
    "purgeAfter" TIMESTAMPTZ(3),
    "purgedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentUpload" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID,
    "declaredSizeBytes" BIGINT NOT NULL,
    "declaredContentType" VARCHAR(127) NOT NULL,
    "reservedBytes" BIGINT NOT NULL,
    "status" "UploadStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "completedAt" TIMESTAMPTZ(3),
    "failureReason" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentUpload_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SeatPackGrant_organizationId_status_idx" ON "SeatPackGrant"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ArchiveSubscription_organizationId_key" ON "ArchiveSubscription"("organizationId");

-- CreateIndex
CREATE INDEX "Folder_organizationId_parentId_idx" ON "Folder"("organizationId", "parentId");

-- CreateIndex
CREATE UNIQUE INDEX "Document_storageKey_key" ON "Document"("storageKey");

-- CreateIndex
CREATE INDEX "Document_organizationId_status_createdAt_id_idx" ON "Document"("organizationId", "status", "createdAt" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "Document_organizationId_folderId_idx" ON "Document"("organizationId", "folderId");

-- CreateIndex
CREATE INDEX "Document_status_purgeAfter_idx" ON "Document"("status", "purgeAfter");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentUpload_documentId_key" ON "DocumentUpload"("documentId");

-- CreateIndex
CREATE INDEX "DocumentUpload_organizationId_status_idx" ON "DocumentUpload"("organizationId", "status");

-- CreateIndex
CREATE INDEX "DocumentUpload_status_expiresAt_idx" ON "DocumentUpload"("status", "expiresAt");

-- AddForeignKey
ALTER TABLE "SeatPackGrant" ADD CONSTRAINT "SeatPackGrant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArchiveSubscription" ADD CONSTRAINT "ArchiveSubscription_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Folder" ADD CONSTRAINT "Folder_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Folder" ADD CONSTRAINT "Folder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Folder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentUpload" ADD CONSTRAINT "DocumentUpload_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentUpload" ADD CONSTRAINT "DocumentUpload_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------
-- Ce que Prisma ne sait pas exprimer : contraintes de valeur et index uniques partiels.
-- ---------------------------------------------------------------------------------------------------------------

-- Les compteurs de stockage ne descendent jamais sous zéro : un bogue de comptabilité échoue bruyamment au lieu de
-- fausser le quota en silence.
ALTER TABLE "StorageUsage" ADD CONSTRAINT "StorageUsage_non_negative" CHECK ("usedBytes" >= 0 AND "reservedBytes" >= 0 AND "archiveUsedBytes" >= 0);

ALTER TABLE "SeatPackGrant" ADD CONSTRAINT "SeatPackGrant_positive" CHECK ("seats" > 0 AND "price" >= 0);
ALTER TABLE "ArchiveSubscription" ADD CONSTRAINT "ArchiveSubscription_non_negative" CHECK ("storageLimitBytes" >= 0);

-- Un document a au moins un octet ; un document disponible a sa date de disponibilité, un document supprimé sa date de suppression.
ALTER TABLE "Document" ADD CONSTRAINT "Document_size_positive" CHECK ("sizeBytes" > 0);
ALTER TABLE "Document" ADD CONSTRAINT "Document_state_dates" CHECK (
  ("status" <> 'AVAILABLE' OR "availableAt" IS NOT NULL) AND ("status" <> 'DELETED' OR "deletedAt" IS NOT NULL)
);
ALTER TABLE "DocumentUpload" ADD CONSTRAINT "DocumentUpload_sizes" CHECK ("declaredSizeBytes" > 0 AND "reservedBytes" >= 0);

-- Un nom de dossier est unique dans son dossier parent, sans tenir compte de la casse. Deux index, car NULL (la racine)
-- n'est jamais égal à NULL pour un index unique ordinaire.
CREATE UNIQUE INDEX "Folder_unique_name_in_parent" ON "Folder"("organizationId", "parentId", lower("name")) WHERE "parentId" IS NOT NULL;
CREATE UNIQUE INDEX "Folder_unique_name_at_root" ON "Folder"("organizationId", lower("name")) WHERE "parentId" IS NULL;
