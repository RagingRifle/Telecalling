import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export async function lockInvoice(tx: Prisma.TransactionClient, tenantId: string, invoiceId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`invoice:${invoiceId}`}))`;
}

export function preservePaymentLink(data: Record<string, unknown>, previous: Record<string, unknown> = {}) {
  for (const key of ['paidAt', 'razorpayLinkId', 'razorpayReference', 'razorpayState', 'razorpayAttempt', 'razorpayAmount']) {
    delete data[key];
    if (previous[key] !== undefined) data[key] = previous[key];
  }
  if (previous.razorpayState === 'created' && ['amount', 'currency', 'status', 'paymentLink', 'studentId', 'leadId', 'billingName', 'partnerId'].some(key => previous[key] !== data[key])) {
    throw new BadRequestException('Cancel the active Razorpay link before changing these invoice details');
  }
}

export function receivedPaymentCents(data: Record<string, unknown>) {
  if (data.status !== 'Received') return 0;
  const refunded = data.verifiedProvider === 'Razorpay' ? Math.round(Number(data.refundedAmount || 0) * 100) : 0;
  return Math.max(0, Math.round(Number(data.amount || 0) * 100) - refunded);
}
