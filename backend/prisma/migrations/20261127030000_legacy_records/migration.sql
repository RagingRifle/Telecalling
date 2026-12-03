WITH matching_owners AS (
  SELECT record.id AS record_id, min(account.id) AS owner_id
  FROM "CrmRecord" AS record
  JOIN "User" AS account ON account."tenantId" = record."tenantId"
    AND lower(trim(account.name)) = lower(trim(coalesce(nullif(record.data->>'owner', ''), record.data->>'counsellor')))
    AND account."isActive" = true AND account.role <> 'PARTNER'
  WHERE record."ownerId" IS NULL AND record.type IN ('student', 'leads', 'applications', 'visa-tracker', 'tasks-workflows', 'communications')
  GROUP BY record.id
  HAVING count(*) = 1
)
UPDATE "CrmRecord" AS record
SET "ownerId" = account.id, branch = account.branch, data = record.data || jsonb_build_object('ownerId', account.id, 'owner', account.name)
FROM matching_owners JOIN "User" AS account ON account.id = matching_owners.owner_id
WHERE record.id = matching_owners.record_id;

UPDATE "CrmRecord" SET data = jsonb_set(data, '{status}', '"New enquiry"')
WHERE type = 'leads' AND data->>'status' = 'New';
