import { Body, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';

const prefix = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/);
const reminderDays = z.array(z.number().int().min(-30).max(90)).max(8).refine(days => new Set(days).size === days.length);
const profile = z.object({
  businessName: z.string().trim().max(150),
  businessAddress: z.string().trim().max(1000),
  taxRegistration: z.string().trim().max(80),
  accent: z.string().regex(/^#[0-9a-f]{6}$/i),
  quotePrefix: prefix, invoicePrefix: prefix, padding: z.number().int().min(3).max(8),
  invoiceReminderEnabled: z.boolean().default(false), invoiceReminderDays: reminderDays.default([-3, 0, 7]),
}).refine(data => !data.invoiceReminderEnabled || data.invoiceReminderDays.length > 0, 'Enter at least one reminder day');
const defaults: z.infer<typeof profile> = { businessName: '', businessAddress: '', taxRegistration: '', accent: '#1e374d', quotePrefix: 'QUO', invoicePrefix: 'INV', padding: 5, invoiceReminderEnabled: false, invoiceReminderDays: [-3, 0, 7] };
const setting = (tenantId: string) => ({ tenantId, type: 'billing-profile', identity: 'document' });
const documentFields = ['documentNumber', 'issuerName', 'issuerAddress', 'issuerTaxId', 'documentAccent'] as const;

export async function setBillingDocument(tx: Prisma.TransactionClient, tenantId: string, type: string, data: Record<string, unknown>, previous: Record<string, unknown> = {}) {
  if (type !== 'quote' && type !== 'sales-finance') return;
  for (const key of documentFields) {
    delete data[key];
    if (previous[key] !== undefined) data[key] = previous[key];
  }
  const ready = type === 'quote' ? ['Sent', 'Accepted', 'Declined'] : ['Issued', 'Partially paid', 'Paid'];
  if (data.documentNumber || !ready.includes(String(data.status))) return;

  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`billing-number:${type}`}))`;
  const counterKey = { tenantId, type: 'billing-counter', identity: type };
  const [counter, saved, workspace] = await Promise.all([
    tx.crmRecord.findUnique({ where: { tenantId_type_identity: counterKey } }),
    tx.crmRecord.findUnique({ where: { tenantId_type_identity: setting(tenantId) } }),
    tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } }),
  ]);
  const parsed = profile.safeParse(saved?.data);
  const config = parsed.success ? parsed.data : defaults;
  const number = Number((counter?.data as { last?: number } | undefined)?.last || 0) + 1;
  await tx.crmRecord.upsert({ where: { tenantId_type_identity: counterKey }, create: { ...counterKey, title: 'Billing sequence', data: { last: number } }, update: { data: { last: number } } });
  Object.assign(data, {
    documentNumber: `${type === 'quote' ? config.quotePrefix : config.invoicePrefix}-${String(number).padStart(config.padding, '0')}`,
    issuerName: config.businessName || workspace.name, issuerAddress: config.businessAddress,
    issuerTaxId: config.taxRegistration, documentAccent: config.accent,
  });
}

@Controller('api/billing-profile') @UseGuards(AuthGuard, StaffGuard)
export class BillingProfileController {
  constructor(private readonly db: PrismaService) {}

  @Get() async get(@CurrentUser() user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const saved = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: setting(user.tenantId) } });
    return profile.safeParse(saved?.data).data || defaults;
  }

  @Put() async save(@CurrentUser() user: SessionUser, @Body({ schema: profile }) input: z.infer<typeof profile>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const key = setting(user.tenantId);
    return this.db.$transaction(async tx => {
      const saved = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Billing document settings', data: input }, update: { data: input } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: key.type, resourceId: saved.id, action: 'configure' } });
      return saved.data;
    });
  }
}

export async function billingReminderProfiles(db: PrismaService) {
  const rows = await db.crmRecord.findMany({ where: { type: 'billing-profile', identity: 'document', data: { path: ['invoiceReminderEnabled'], equals: true } }, select: { tenantId: true, updatedAt: true, data: true } });
  return rows.flatMap(row => {
    const settings = profile.safeParse(row.data).data;
    return settings?.invoiceReminderEnabled && settings.invoiceReminderDays.length ? [{ tenantId: row.tenantId, updatedAt: row.updatedAt, days: settings.invoiceReminderDays }] : [];
  });
}
