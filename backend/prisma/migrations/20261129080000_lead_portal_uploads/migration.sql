ALTER TABLE "VaultDocument"
  ALTER COLUMN "studentId" DROP NOT NULL,
  ADD COLUMN "leadId" TEXT;

ALTER TABLE "VaultDocument" ADD CONSTRAINT "VaultDocument_folder_check"
  CHECK (("studentId" IS NOT NULL OR "leadId" IS NOT NULL)
    AND ("applicationId" IS NULL OR "studentId" IS NOT NULL));

CREATE INDEX "VaultDocument_tenantId_leadId_deletedAt_idx"
  ON "VaultDocument"("tenantId", "leadId", "deletedAt");
