import { BadGatewayException, BadRequestException, Controller, ForbiddenException, Headers, HttpCode, Injectable, NotFoundException, Param, Post, type RawBodyRequest, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { lockInvoice } from './billing-payment-state.js';
import { IntegrationConfig, type RuntimeConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { RecordsService, recordScope } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const link = z.object({
  id: z.string().regex(/^plink_[a-z0-9]+$/i), reference_id: z.string(), amount: z.number().int().positive(),
  currency: z.literal('INR'), status: z.enum(['created', 'cancelled', 'expired', 'paid']), short_url: z.url().refine(value => {
    const url = new URL(value);
    return url.protocol === 'https:' && ['rzp.io', 'razorpay.com'].includes(url.hostname) && !url.username && !url.password && !url.port;
  }),
});
const payment = z.object({ id: z.string().regex(/^pay_[a-z0-9]+$/i), amount: z.number().int().positive(), currency: z.literal('INR'), status: z.literal('captured'), created_at: z.number().int().positive().max(253402300799) });
const events = z.object({ event: z.string(), payload: z.object({ payment_link: z.object({ entity: link }), payment: z.object({ entity: payment }).optional() }) });
const refundEvent = z.object({ payload: z.object({
  refund: z.object({ entity: z.object({ id: z.string().regex(/^rfnd_[a-z0-9]+$/i), payment_id: payment.shape.id,
    currency: z.literal('INR'), status: z.literal('processed'), amount: z.number().int().positive() }) }),
  payment: z.object({ entity: payment.pick({ id: true, amount: true, currency: true }).extend({ captured: z.boolean() }) }),
}) });
const refundRecord = 'razorpay-refund';
const paymentKey = (tenantId: string, id: string) => ({ tenantId, type: 'payment', identity: `razorpay:${id}` });
const lockPayment = (tx: Prisma.TransactionClient, tenantId: string, id: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`razorpay-payment:${id}`}))`;
const readLink = (input: unknown) => {
  const parsed = link.safeParse(input);
  if (!parsed.success) throw new BadGatewayException('Razorpay returned an unexpected payment link');
  return parsed.data;
};

@Injectable()
export class RazorpayLinks {
  constructor(private readonly db: PrismaService, private readonly integration: IntegrationConfig, private readonly records: RecordsService, private readonly workspace: WorkspaceEvents) {}

  private async provider(config: RuntimeConfig, path: string, body?: object) {
    const headers = { Authorization: `Basic ${Buffer.from(`${config.RAZORPAY_KEY_ID}:${config.RAZORPAY_KEY_SECRET}`).toString('base64')}`, 'Content-Type': 'application/json' };
    let response: Response;
    try {
      response = await fetch(`https://api.razorpay.com/v1/payment_links${path}`, { headers, redirect: 'error', method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(3000) });
    } catch { throw new BadGatewayException('Could not reach Razorpay. Retry to check for an existing link'); }
    if (!response.ok) throw new BadGatewayException('Razorpay could not complete the request. Check the payment link and connection settings');
    return response.json().catch(() => { throw new BadGatewayException('Razorpay returned an unreadable response'); });
  }

  async change(user: SessionUser, id: string, cancel: boolean) {
    requireArea(user, 'finance');
    if (!['ADMIN', 'MANAGER'].includes(user.role)) throw new ForbiddenException();
    const config = await this.integration.resolve(user.tenantId, 'razorpay');
    if (!config.RAZORPAY_KEY_ID || !config.RAZORPAY_KEY_SECRET || !config.RAZORPAY_WEBHOOK_SECRET) throw new ServiceUnavailableException('Connect Razorpay in Settings → Integrations → Payments');
    const updated = await this.db.$transaction(async tx => {
      await lockInvoice(tx, user.tenantId, id);
      const invoice = await tx.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'sales-finance' }] } });
      if (!invoice) throw new NotFoundException('Invoice not found');
      const data = invoice.data as Record<string, string | number>;
      const amount = Math.round(Number(data.outstanding || 0) * 100);
      if (cancel && data.razorpayState !== 'created') return invoice;
      if (!cancel && data.razorpayState === 'created') return invoice;
      if (!cancel && (!['Issued', 'Partially paid'].includes(String(data.status)) || data.currency !== 'INR' || !Number.isSafeInteger(amount) || amount < 100)) {
        throw new BadRequestException('Razorpay requires an issued INR invoice with at least ₹1 outstanding');
      }

      const attempt = cancel ? Number(data.razorpayAttempt) : Number(data.razorpayAttempt || 0) + 1;
      const reference = `crm_${createHash('sha256').update(`${user.tenantId}:${id}:${attempt}`).digest('hex').slice(0, 36)}`;
      let remote: z.infer<typeof link>;
      if (cancel) {
        const remoteId = String(data.razorpayLinkId);
        const current = readLink(await this.provider(config, `/${encodeURIComponent(remoteId)}`));
        if (current.id !== remoteId || current.reference_id !== reference || current.amount !== Number(data.razorpayAmount || current.amount) || current.amount > amount) throw new BadGatewayException('The payment link does not match this invoice');
        if (current.status === 'paid') throw new BadRequestException('Razorpay has collected this payment. Wait for the payment callback before changing the invoice');
        remote = current.status === 'created' ? readLink(await this.provider(config, `/${encodeURIComponent(remoteId)}/cancel`, {})) : current;
        if (!['cancelled', 'expired'].includes(remote.status) || remote.id !== remoteId) throw new BadGatewayException('Razorpay has not closed the link');
      } else {
        const search = z.object({ payment_links: z.array(z.unknown()).nullable() }).safeParse(await this.provider(config, `?reference_id=${reference}`));
        if (!search.success) throw new BadGatewayException('Razorpay could not confirm whether a link already exists');
        const match = search.data.payment_links?.find(candidate => link.safeParse(candidate).data?.reference_id === reference);
        remote = readLink(match || await this.provider(config, '', {
          amount, currency: 'INR', reference_id: reference, description: String(data.documentNumber || 'Invoice'),
          accept_partial: false, notify: { email: false, sms: false }, reminder_enable: false,
        }));
        if (remote.status !== 'created') throw new BadRequestException('This link is closed in Razorpay. Check the provider dashboard for the matching invoice');
      }
      if (remote.reference_id !== reference || (cancel ? remote.amount > amount : remote.amount !== amount)) throw new BadGatewayException('The payment link does not match the invoice balance');
      const updated = await tx.crmRecord.update({ where: { id: invoice.id, updatedAt: invoice.updatedAt }, data: { data: {
        ...data, razorpayLinkId: remote.id, razorpayReference: reference, razorpayAmount: remote.amount, razorpayAttempt: attempt, razorpayState: remote.status, paymentLink: cancel ? '' : remote.short_url,
      } } });
      await this.records.audit(tx, user, cancel ? 'close payment link' : 'create payment link', 'sales-finance', id);
      return updated;
    }, { timeout: 8500 });
    this.workspace.changed(user.tenantId);
    return updated;
  }

  async webhook(tenantId: string, raw: Buffer | undefined, signature: string | undefined) {
    if (!raw || !signature || !/^[0-9a-f]{64}$/i.test(signature)) throw new ForbiddenException('Invalid Razorpay signature');
    const config = await this.integration.resolve(tenantId, 'razorpay');
    if (!config.RAZORPAY_WEBHOOK_SECRET) throw new ForbiddenException('Invalid Razorpay signature');
    const expected = createHmac('sha256', config.RAZORPAY_WEBHOOK_SECRET).update(raw).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw new ForbiddenException('Invalid Razorpay signature');
    const payload: unknown = JSON.parse(raw.toString('utf8'));
    const kind = z.object({ event: z.string() }).safeParse(payload);
    if (!kind.success) throw new BadRequestException('Invalid Razorpay event');
    if (kind.data.event === 'refund.processed') return this.reconcileRefund(tenantId, payload);
    const status = ({ 'payment_link.paid': 'paid', 'payment_link.cancelled': 'cancelled', 'payment_link.expired': 'expired' } as Record<string, string>)[kind.data.event];
    if (!status) return { ok: true };
    const event = events.safeParse(payload);
    if (!event.success || event.data.payload.payment_link.entity.status !== status) throw new BadRequestException('Invalid Razorpay event details');
    const remote = event.data.payload.payment_link.entity;
    const receipt = event.data.payload.payment?.entity;
    const where = { tenantId, type: 'sales-finance', data: { path: ['razorpayReference'], equals: remote.reference_id } };
    const changed = await this.db.$transaction(async tx => {
      if (status === 'paid' && receipt) await lockPayment(tx, tenantId, receipt.id);
      const candidate = await tx.crmRecord.findFirst({ where, select: { id: true } });
      if (!candidate) return;
      await lockInvoice(tx, tenantId, candidate.id);
      const invoice = await tx.crmRecord.findFirst({ where: { ...where, id: candidate.id } });
      if (!invoice) return;
      const data = invoice.data as Record<string, string | number>;
      if (data.razorpayState !== 'created' || data.razorpayLinkId !== remote.id) return;
      const actor = { tenantId, id: null };
      if (status === 'paid') {
        if (!receipt || remote.amount !== receipt.amount || remote.amount > Math.round(Number(data.outstanding) * 100) ||
          (data.razorpayAmount && remote.amount !== data.razorpayAmount)) throw new BadRequestException('The payment does not match the invoice balance');
        const key = paymentKey(tenantId, receipt.id);
        if (await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } })) return;
        const refunded = await this.refundedCents(tx, tenantId, receipt.id, receipt.amount);
        const details = { invoiceId: invoice.id, currency: 'INR', amount: receipt.amount / 100, refundedAmount: refunded / 100,
          status: refunded === receipt.amount ? 'Refunded' : 'Received', paymentMethod: 'Payment link', reference: receipt.id,
          paymentDate: new Date(receipt.created_at * 1000).toISOString().slice(0, 10), verifiedProvider: 'Razorpay' };
        const record = await tx.crmRecord.create({ data: { ...key, ownerId: invoice.ownerId, branch: invoice.branch, title: `Razorpay · ${invoice.title.slice(0, 175)}`, data: details } });
        await tx.crmRecord.update({ where: { id: invoice.id }, data: { data: { ...data, razorpayState: status, paymentLink: '' } } });
        await this.records.updateInvoice(tx, actor, invoice.id, record.id, details);
        await this.records.audit(tx, actor, 'receive payment', 'payment', record.id);
      } else {
        await tx.crmRecord.update({ where: { id: invoice.id }, data: { data: { ...data, razorpayState: status, paymentLink: '' } } });
        await this.records.audit(tx, actor, 'close payment link', 'sales-finance', invoice.id);
      }
      return true;
    });
    if (changed) this.workspace.changed(tenantId);
    return { ok: true };
  }

  private async reconcileRefund(tenantId: string, event: unknown) {
    const parsed = refundEvent.safeParse(event);
    if (!parsed.success) throw new BadRequestException('Invalid Razorpay refund event');
    const refund = parsed.data.payload.refund.entity;
    const payment = parsed.data.payload.payment.entity;
    if (refund.payment_id !== payment.id || refund.amount > payment.amount) throw new BadRequestException('The refund does not match the Razorpay payment');
    if (!payment.captured) return { ok: true };

    const changed = await this.db.$transaction(async tx => {
      await lockPayment(tx, tenantId, payment.id);
      const created = await tx.crmRecord.createMany({ data: { tenantId, type: refundRecord, identity: refund.id, title: 'Processed Razorpay refund',
        data: { paymentId: payment.id, paymentAmount: payment.amount, amount: refund.amount } }, skipDuplicates: true });
      if (!created.count) return false;
      const refunded = await this.refundedCents(tx, tenantId, payment.id, payment.amount);
      const record = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: paymentKey(tenantId, payment.id) } });
      // The payment-link callback may arrive after the refund. It reads these same processed refunds.
      if (!record) return false;
      const data = record.data as Record<string, string | number>;
      const invoiceId = String(data.invoiceId);
      if (data.verifiedProvider !== 'Razorpay' || data.currency !== payment.currency || Math.round(Number(data.amount) * 100) !== payment.amount) {
        throw new BadRequestException('The refund does not match the recorded payment');
      }
      await lockInvoice(tx, tenantId, invoiceId);
      const details = { ...data, refundedAmount: refunded / 100, status: refunded === payment.amount ? 'Refunded' : 'Received' };
      await tx.crmRecord.update({ where: { id: record.id }, data: { data: details } });
      const actor = { tenantId, id: null };
      await this.records.updateInvoice(tx, actor, invoiceId, record.id, details);
      await this.records.audit(tx, actor, 'reconcile Razorpay refund', 'payment', record.id);
      return true;
    });
    if (changed) this.workspace.changed(tenantId);
    return { ok: true };
  }

  private async refundedCents(tx: Prisma.TransactionClient, tenantId: string, paymentId: string, paymentAmount: number) {
    const refunds = await tx.crmRecord.findMany({ where: { tenantId, type: refundRecord, AND: [
      { data: { path: ['paymentId'], equals: paymentId } }, { data: { path: ['paymentAmount'], equals: paymentAmount } },
    ] }, select: { data: true } });
    const amount = refunds.reduce((total, item) => total + Number((item.data as { amount: number }).amount), 0);
    if (amount > paymentAmount) throw new BadRequestException('Processed refunds exceed the Razorpay payment');
    return amount;
  }
}

@Controller('api/invoices') @UseGuards(AuthGuard, StaffGuard)
export class InvoicePaymentLinksController {
  constructor(private readonly razorpay: RazorpayLinks) {}
  @Post(':id/payment-link') @HttpCode(200)
  create(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.razorpay.change(user, id, false); }
  @Post(':id/payment-link/cancel') @HttpCode(200)
  cancel(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.razorpay.change(user, id, true); }
}

@Controller('integrations/razorpay')
export class RazorpayWebhookController {
  constructor(private readonly razorpay: RazorpayLinks) {}
  @Post(':tenantId') @HttpCode(200)
  receive(@Param('tenantId') tenantId: string, @Req() req: RawBodyRequest<Request>, @Headers('x-razorpay-signature') signature: string | undefined) {
    return this.razorpay.webhook(tenantId, req.rawBody, signature);
  }
}
