import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

const ruleType = 'lead-routing';
const cursorType = 'lead-routing-cursor';
const config = z.object({
  status: z.enum(['Active', 'Paused']),
  source: z.enum(['', 'Website', 'Meta Ads', 'Google Ads', 'External form', 'WhatsApp']).default(''),
  routeMembers: z.array(z.string().min(1).max(80)).min(1).max(30).refine(ids => new Set(ids).size === ids.length),
});

const eligible = (tenantId: string, ids: string[]): Prisma.UserWhereInput => ({
  tenantId, id: { in: ids }, isActive: true, role: { in: ['ADMIN', 'MANAGER', 'CALLER'] },
  OR: [{ role: 'ADMIN' }, { NOT: { accessRestrictions: { has: 'leads' } } }],
});

export async function validateLeadRouting(tx: Prisma.TransactionClient, tenantId: string, data: Record<string, unknown>) {
  const rule = config.safeParse({ status: 'Paused', ...data });
  if (!rule.success) throw new BadRequestException('Select at least one lead owner and an intake source');
  if (rule.data.status === 'Active' && await tx.user.count({ where: eligible(tenantId, rule.data.routeMembers) }) !== rule.data.routeMembers.length) {
    throw new BadRequestException('Choose active staff with access to leads');
  }
  Object.assign(data, rule.data);
}

export async function routeIncomingLead(tx: Prisma.TransactionClient, tenantId: string, source: string) {
  const rules = await tx.crmRecord.findMany({
    where: { tenantId, type: ruleType, identity: { in: [source, '*'] }, data: { path: ['status'], equals: 'Active' } },
    select: { id: true, identity: true, data: true },
  });
  for (const match of [source, '*']) {
    const rule = rules.find(row => row.identity === match);
    const members = config.safeParse(rule?.data).data?.routeMembers;
    if (!rule || !members) continue;
    await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${'lead-routing:' + rule.id}, 0))`;
    const staff = await tx.user.findMany({ where: eligible(tenantId, members), select: { id: true, name: true, branch: true } });
    if (!staff.length) continue;
    const key = { tenantId, type: cursorType, identity: rule.id };
    const cursor = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key }, select: { data: true } });
    const previous = (cursor?.data as { lastOwner?: string } | undefined)?.lastOwner;
    const start = previous ? members.indexOf(previous) + 1 : 0;
    const owner = [...members.slice(start), ...members.slice(0, start)].map(id => staff.find(person => person.id === id)).find(person => person !== undefined)!;
    const data = { lastOwner: owner.id };
    await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Lead routing rotation', data }, update: { data } });
    return owner;
  }
}
