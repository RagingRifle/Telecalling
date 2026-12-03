import { BadGatewayException, BadRequestException, Body, ConflictException, Controller, ForbiddenException, HttpCode, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { readBillingItems } from './billing-lines.js';
import { lockInvoice } from './billing-payment-state.js';
import { setBillingDocument } from './billing-profile.js';
import { deliverEmail, hasEmailSender } from './email-delivery.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { recordScope, RecordsService } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const recipient = z.email().max(254);
const input = z.object({ email: recipient });

@Controller('api/billing-documents') @UseGuards(AuthGuard, StaffGuard)
export class BillingEmailController {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly records: RecordsService, private readonly workspace: WorkspaceEvents) {}

  @Post(':id/send') @HttpCode(200)
  async send(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: input }) { email }: z.infer<typeof input>) {
    requireArea(user, 'finance');
    if (!['ADMIN', 'MANAGER'].includes(user.role)) throw new ForbiddenException();
    const connection = await this.config.resolve(user.tenantId, 'email');
    if (!hasEmailSender(connection)) throw new BadRequestException('Connect an email provider in Settings → Integrations → Email');

    const prepared = await this.db.$transaction(async tx => {
      await lockInvoice(tx, user.tenantId, id);
      const record = await tx.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: { in: ['quote', 'sales-finance'] } }] } });
      if (!record) throw new NotFoundException('Billing document not found');
      const data = { ...record.data as Record<string, string | number> };
      const quote = record.type === 'quote';
      if (!(quote ? ['Draft', 'Sent', 'Accepted'] : ['Issued', 'Partially paid', 'Paid']).includes(String(data.status))) throw new BadRequestException('Save an active quote or issued invoice before sending');
      const contactId = data.studentId || data.leadId;
      const contact = typeof contactId === 'string' && await tx.crmRecord.findFirst({ where: { id: contactId, AND: [recordScope(user), { type: { in: ['leads', 'student'] } }] } });
      const details = contact ? contact.data as Record<string, string> : {};
      const to = recipient.safeParse(data.billingEmail || details.email || '');
      if (!to.success || to.data.toLowerCase() !== email.toLowerCase()) throw new BadRequestException('The confirmed email must match the saved billing contact');

      const isDraft = quote && data.status === 'Draft';
      const needsNumber = !data.documentNumber;
      if (isDraft) data.status = 'Sent';
      await setBillingDocument(tx, user.tenantId, record.type, data, record.data as Record<string, unknown>);
      if (isDraft) data.status = 'Draft';
      const kind = quote ? 'Quote' : 'Invoice';
      const subject = `${kind} ${data.documentNumber} · ${record.title}`;
      const amount = (value: string | number | undefined) => `${data.currency || 'INR'} ${Number(value || 0).toFixed(2)}`;
      const items = readBillingItems(data.billingLines);
      const breakdown = items.success ? items.data.flatMap(item => [
        `${item.title} · ${item.quantity} × ${amount(item.unitPrice)}${Number(item.discount) ? ` · ${item.discount}% discount` : ''}${Number(item.tax) ? ` · ${item.tax}% tax` : ''}`,
        item.description,
      ].filter(Boolean)).join('\n') : '';
      const body = [
        `Hello ${data.billingName || (contact ? contact.title : 'there')},`, subject, String(data.issuerName || user.company), String(data.issuerAddress || ''), data.issuerTaxId ? `Tax registration ${data.issuerTaxId}` : '',
        data.billingDate ? `Document date ${data.billingDate}` : '', data.due ? `${quote ? 'Valid until' : 'Due'} ${data.due}` : '',
        breakdown, items.success ? `Subtotal ${amount(data.billingSubtotal)}\nDiscount ${amount(data.billingDiscount)}\nTax ${amount(data.billingTax)}` : '',
        `Total ${amount(data.amount)}`, quote ? '' : `Outstanding ${amount(data.outstanding ?? data.amount)}`,
        !quote && typeof data.paymentLink === 'string' && /^https:\/\//i.test(data.paymentLink) ? data.paymentLink : '',
        String(data.notes || ''), String(data.terms || ''),
      ].filter(Boolean).join('\n\n');
      const fingerprint = createHash('sha256').update(JSON.stringify([to.data.toLowerCase(), subject, body])).digest('hex');
      const key = { tenantId: user.tenantId, type: 'billing-email', identity: `${id}:${fingerprint}` };
      const attempt = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } });
      if (attempt && (attempt.data as { status: string }).status === 'Sent') return;
      if (attempt) throw new ConflictException('Check email delivery with the provider before sending this version again');
      const version = needsNumber ? await tx.crmRecord.update({ where: { id }, data: { data }, select: { updatedAt: true } }) : record;
      const delivery = await tx.crmRecord.create({ data: { ...key, title: 'Billing email delivery', data: { status: 'Sending', documentId: id } } });
      return { id: delivery.id, type: record.type, version: version.updatedAt, data, isDraft, message: { to: to.data, subject, text: body } };
    });
    if (!prepared) return { status: 'Sent' };
    let sent: Awaited<ReturnType<typeof deliverEmail>>;
    try { sent = await deliverEmail(prepared.message, connection); }
    catch {
      await this.db.crmRecord.update({ where: { id: prepared.id }, data: { data: { status: 'Needs review', documentId: id } } });
      throw new BadGatewayException('The email provider could not confirm delivery. Check the provider before sending again');
    }
    await this.db.$transaction(async tx => {
      await lockInvoice(tx, user.tenantId, id);
      await tx.crmRecord.update({ where: { id: prepared.id }, data: { data: { status: 'Sent', documentId: id, messageId: sent.messageId } } });
      if (prepared.isDraft) await tx.crmRecord.updateMany({ where: { id, updatedAt: prepared.version }, data: { data: { ...prepared.data, status: 'Sent' } } });
      await this.records.audit(tx, user, 'email billing document', prepared.type, id);
    });
    this.workspace.changed(user.tenantId);
    return { status: 'Sent' };
  }
}
