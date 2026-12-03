CREATE TABLE "VaultDocument" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "studentId" TEXT NOT NULL, "applicationId" TEXT,
  "name" TEXT NOT NULL, "category" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'Pending review',
  "expiresAt" TIMESTAMP(3), "notes" TEXT NOT NULL DEFAULT '', "deletedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "VaultVersion" (
  "id" TEXT PRIMARY KEY, "documentId" TEXT NOT NULL, "name" TEXT NOT NULL, "contentType" TEXT NOT NULL,
  "bytes" INTEGER NOT NULL, "storageKey" TEXT NOT NULL UNIQUE, "encrypted" BYTEA,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VaultVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "VaultDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "VaultLink" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "studentId" TEXT NOT NULL, "documentId" TEXT,
  "tokenHash" TEXT NOT NULL UNIQUE, "password" TEXT, "permission" TEXT NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "VaultDocument_tenantId_studentId_deletedAt_idx" ON "VaultDocument"("tenantId", "studentId", "deletedAt");
CREATE INDEX "VaultVersion_documentId_createdAt_idx" ON "VaultVersion"("documentId", "createdAt");
CREATE INDEX "VaultLink_tenantId_studentId_idx" ON "VaultLink"("tenantId", "studentId");
