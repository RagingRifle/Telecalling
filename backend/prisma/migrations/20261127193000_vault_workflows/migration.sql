ALTER TABLE "VaultLink"
  ADD COLUMN "applicationId" TEXT,
  ADD COLUMN "studentFolderOnly" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "recipientEmail" TEXT,
  ADD COLUMN "otpHash" TEXT,
  ADD COLUMN "otpExpiresAt" TIMESTAMP(3),
  ADD COLUMN "otpNextSendAt" TIMESTAMP(3),
  ADD COLUMN "otpAttempts" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "AuditEvent" ADD COLUMN "targetId" TEXT;
CREATE INDEX "AuditEvent_tenantId_resource_resourceId_id_idx" ON "AuditEvent"("tenantId", "resource", "resourceId", "id");

CREATE TABLE "VaultComment" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "authorId" TEXT NOT NULL,
  "authorName" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VaultComment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "VaultComment_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "VaultDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "VaultComment_documentId_createdAt_id_idx" ON "VaultComment"("documentId", "createdAt", "id");
