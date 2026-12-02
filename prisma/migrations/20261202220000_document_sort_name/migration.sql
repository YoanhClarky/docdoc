-- Le nom préparé pour le tri de la liste des documents (sans accents ni majuscules, nombres complétés de zéros).
-- Les documents déjà là reçoivent leur nom en minuscules : une approximation suffisante, le code recalcule la valeur exacte au prochain renommage.
ALTER TABLE "Document" ADD COLUMN "sortName" VARCHAR(255) NOT NULL DEFAULT '';
UPDATE "Document" SET "sortName" = lower("name");

-- CreateIndex
CREATE INDEX "Document_organizationId_status_sortName_idx" ON "Document"("organizationId", "status", "sortName");
