import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

const price = z.string().regex(/^\d{1,9}(?:\.\d{1,2})?$/);
const percentage = z.string().regex(/^\d{1,3}(?:\.\d{1,2})?$/).refine(value => Number(value) <= 100);
const lines = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z0-9-]{1,80}$/), title: z.string().trim().min(1).max(120), description: z.string().trim().max(200),
  quantity: z.string().regex(/^\d{1,6}(?:\.\d{1,3})?$/).refine(value => Number(value) > 0),
  unitPrice: price, discount: percentage, tax: percentage,
})).min(1).max(30).refine(items => new Set(items.map(item => item.id)).size === items.length);

export function readBillingItems(input: unknown) {
  try { return lines.safeParse(typeof input === 'string' ? JSON.parse(input) : null); }
  catch { return lines.safeParse(null); }
}

const units = (value: string, precision: number) => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(precision, '0'));
};
const round = (value: bigint, divisor: bigint) => (value + divisor / 2n) / divisor;
const asAmount = (value: bigint) => Number(value) / 100;

export function applyBillingLines(type: string, data: Record<string, unknown>) {
  if (type !== 'quote' && type !== 'sales-finance') return;
  if (data.billingEmail) {
    const email = z.email().max(254).safeParse(typeof data.billingEmail === 'string' ? data.billingEmail.trim().toLowerCase() : data.billingEmail);
    if (!email.success) throw new BadRequestException('Enter a valid billing email');
    data.billingEmail = email.data;
  }
  for (const [key, max] of [['billingName', 150], ['billingPhone', 40], ['billingCountry', 80], ['billingAddress', 1200], ['terms', 4000]] as const) {
    const result = z.string().trim().max(max).optional().safeParse(data[key]);
    if (!result.success) throw new BadRequestException('Check the billing contact details and terms');
    if (result.data !== undefined) data[key] = result.data;
  }
  if (data.billingLines === undefined || data.billingLines === '') {
    delete data.billingLines;
    delete data.billingSubtotal;
    delete data.billingDiscount;
    delete data.billingTax;
    return;
  }
  const result = readBillingItems(data.billingLines);
  if (!result.success) throw new BadRequestException('Enter up to 30 valid items with a name, positive quantity, price, discount and tax');

  let subtotal = 0n;
  let discounts = 0n;
  let taxes = 0n;
  for (const item of result.data) {
    const gross = round(units(item.quantity, 3) * units(item.unitPrice, 2), 1000n);
    const discount = round(gross * units(item.discount, 2), 10000n);
    const tax = round((gross - discount) * units(item.tax, 2), 10000n);
    subtotal += gross;
    discounts += discount;
    taxes += tax;
  }
  const total = subtotal - discounts + taxes;
  if (total > 100_000_000_000_000n) throw new BadRequestException('The billing total is too large');
  Object.assign(data, {
    billingLines: JSON.stringify(result.data), billingSubtotal: asAmount(subtotal),
    billingDiscount: asAmount(discounts), billingTax: asAmount(taxes), amount: asAmount(total),
  });
}
