import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { lockInvoice } from './billing-payment-state.js';
import { billingReminderProfiles } from './billing-profile.js';
import { deliverEmail, hasEmailSender } from './email-delivery.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const day = 86_400_000;
const reference = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const openStates = ['Issued', 'Partially paid'];
const reminderType = 'invoice-reminder-delivery';
const dateKey = (instant: number) => {
  const parts = Object.fromEntries(reference.formatToParts(instant).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};

@Injectable()
export class InvoiceReminders {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly events: WorkspaceEvents) {}

  async sweep(now = Date.now()) {
    const today = dateKey(now);
    const midnight = Date.parse(today + 'T00:00:00Z');
    for (const profile of await billingReminderProfiles(this.db)) {
      const byDue = new Map(profile.days.map(offset => [new Date(midnight - offset * day).toISOString().slice(0, 10), offset]));
      const connection = await this.config.resolve(profile.tenantId, 'email');
      if (!hasEmailSender(connection)) continue;
      const invoices = await this.db.crmRecord.findMany({
        where: { tenantId: profile.tenantId, type: 'sales-finance',
          AND: [{ OR: [...byDue.keys()].map(due => ({ data: { path: ['due'], equals: due } })) },
            { OR: openStates.map(status => ({ data: { path: ['status'], equals: status } })) }] },
        select: { id: true, data: true },
      });
      const previous = await this.db.crmRecord.findMany({
        where: { tenantId: profile.tenantId, type: reminderType, OR: [...byDue.keys()].map(due => ({ data: { path: ['due'], equals: due } })) },
        select: { identity: true },
      });
      const attempts = new Set(previous.map(row => row.identity));
      for (const invoice of invoices) {
        const due = String((invoice.data as Prisma.JsonObject).due);
        const offset = byDue.get(due);
        if (offset === undefined || attempts.has(`${invoice.id}:${due}:${offset}`)) continue;
        const prepared = await this.prepare(profile, invoice.id, due, offset);
        if (!prepared) continue;
        let status = 'Needs review';
        try { await deliverEmail(prepared.message, connection); status = 'Sent'; }
        catch { /* Preserve the delivery attempt for review before any repeat. */ }
        await this.db.$transaction(async tx => {
          await tx.crmRecord.update({ where: { id: prepared.attemptId }, data: { data: { state: status, invoiceId: invoice.id, due, offset } } });
          await tx.auditEvent.create({ data: { tenantId: profile.tenantId, action: status === 'Sent' ? 'send invoice reminder' : 'invoice reminder needs review', resource: 'sales-finance', resourceId: invoice.id } });
        });
        this.events.changed(profile.tenantId);
      }
    }
  }

  private async prepare(profile: { tenantId: string; updatedAt: Date }, id: string, due: string, offset: number) {
    const { tenantId } = profile;
    const key = { tenantId, type: reminderType, identity: `${id}:${due}:${offset}` };
    try {
      return await this.db.$transaction(async tx => {
        await lockInvoice(tx, tenantId, id);
        const [invoice, enabled, attempt] = await Promise.all([
          tx.crmRecord.findFirst({ where: { id, tenantId, type: 'sales-finance' } }),
          tx.crmRecord.findFirst({ where: { tenantId, type: 'billing-profile', identity: 'document', updatedAt: profile.updatedAt, data: { path: ['invoiceReminderEnabled'], equals: true } }, select: { id: true } }),
          tx.crmRecord.findUnique({ where: { tenantId_type_identity: key }, select: { id: true } }),
        ]);
        if (!invoice || !enabled || attempt) return;
        const data = invoice.data as Prisma.JsonObject;
        const balance = Number(data.outstanding ?? data.amount);
        if (!openStates.includes(String(data.status)) || data.due !== due || !(balance > 0) || !Number.isFinite(balance)) return;
        const contactId = data.studentId || data.leadId;
        const contact = typeof contactId === 'string' && await tx.crmRecord.findFirst({ where: { id: contactId, tenantId, type: { in: ['student', 'leads'] } }, select: { title: true, data: true } });
        const details = contact ? contact.data as Prisma.JsonObject : {};
        const to = z.email().max(254).safeParse(data.billingEmail || details.email).data;
        if (!to) return;
        const subject = `Payment reminder for invoice ${data.documentNumber || invoice.title}`;
        const text = [`Hello ${data.billingName || (contact ? contact.title : 'there')},`,
          `Your invoice has a balance of ${data.currency || 'INR'} ${balance.toFixed(2)}. The due date is ${due}.`,
          typeof data.paymentLink === 'string' && data.paymentLink.startsWith('https://') ? data.paymentLink : '',
          String(data.issuerName || '')].filter(Boolean).join('\n\n');
        const delivery = await tx.crmRecord.create({ data: { ...key, title: subject, data: { state: 'Sending', invoiceId: id, due, offset } } });
        return { attemptId: delivery.id, message: { to, subject, text } };
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
    }
  }
}
