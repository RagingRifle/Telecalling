import type { Prisma } from '@prisma/client';

export function lockPortal(tx: Prisma.TransactionClient, tenantId: string) {
  return tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${'lead-portal:' + tenantId}, 0))`;
}
