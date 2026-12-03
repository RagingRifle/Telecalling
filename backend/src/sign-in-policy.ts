import type { Prisma } from '@prisma/client';
import { z } from 'zod';

export const signInPolicy = z.object({ mfa: z.enum(['Optional', 'Administrators', 'All staff']) });
export const signInPolicyKey = (tenantId: string) => ({ tenantId, type: 'sign-in-policy', identity: 'workspace' });
export const requiresAuthenticator = (mfa: z.infer<typeof signInPolicy>['mfa'], role: string) =>
  mfa === 'Administrators' ? role === 'ADMIN' : mfa === 'All staff' && role !== 'PARTNER';

export async function readSignInPolicy(tx: Pick<Prisma.TransactionClient, 'crmRecord'>, tenantId: string) {
  const row = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: signInPolicyKey(tenantId) }, select: { data: true, updatedAt: true } });
  return { mfa: signInPolicy.safeParse(row?.data).data?.mfa || 'Optional', version: row?.updatedAt.toISOString() ?? null } as const;
}

export function lockSignInPolicy(tx: Prisma.TransactionClient, tenantId: string) {
  return tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${'sign-in-policy:' + tenantId}, 0))`;
}
