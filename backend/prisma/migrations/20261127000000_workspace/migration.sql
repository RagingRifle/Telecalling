ALTER TABLE "User" ADD COLUMN "branch" TEXT NOT NULL DEFAULT '', ADD COLUMN "department" TEXT NOT NULL DEFAULT '';
ALTER TABLE "CrmRecord" ADD COLUMN "ownerId" TEXT, ADD COLUMN "branch" TEXT NOT NULL DEFAULT '', ADD COLUMN "identity" TEXT;
CREATE INDEX "CrmRecord_tenantId_type_ownerId_idx" ON "CrmRecord"("tenantId", "type", "ownerId");
CREATE UNIQUE INDEX "CrmRecord_tenantId_type_identity_key" ON "CrmRecord"("tenantId", "type", "identity");

WITH ranked AS (
  SELECT id, lower(trim(data->>'email')) AS email,
         row_number() OVER (PARTITION BY "tenantId", lower(trim(data->>'email')) ORDER BY "createdAt", id) AS duplicate
  FROM "CrmRecord" WHERE type = 'student' AND nullif(trim(data->>'email'), '') IS NOT NULL
)
UPDATE "CrmRecord" AS record SET identity = ranked.email FROM ranked WHERE record.id = ranked.id AND ranked.duplicate = 1;
