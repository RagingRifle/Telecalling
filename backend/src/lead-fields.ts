import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

const kind = z.enum(['Short text', 'Long text', 'Number', 'Date', 'Dropdown', 'Yes or no']);
const baseFields = { Stage: 'status', Priority: 'priority', Source: 'source' } as const;
const config = z.object({
  status: z.enum(['Active', 'Archived']), kind, options: z.array(z.string().trim().min(1).max(80)).max(40),
  requiredCreate: z.boolean(), requiredEdit: z.boolean(), order: z.number().int().min(0).max(1000),
  visibilityField: z.string().max(80), visibilityValue: z.string().trim().max(100),
}).refine(data => (data.kind !== 'Dropdown' || data.options.length > 0) && Boolean(data.visibilityField) === Boolean(data.visibilityValue));
type Config = z.infer<typeof config>;
const valuesSchema = z.record(z.string().max(80), z.string().max(2000));
const parseValues = (input: unknown) => {
  try { return valuesSchema.safeParse(typeof input === 'string' ? JSON.parse(input) : {}).data; } catch { return; }
};

export async function validateLeadField(tx: Prisma.TransactionClient, tenantId: string, data: Record<string, unknown>, id?: string) {
  const parsed = config.safeParse({ options: [], requiredCreate: false, requiredEdit: false, visibilityField: '', visibilityValue: '', ...data, order: data.order === '' ? 0 : data.order ?? 0 });
  if (!parsed.success) throw new BadRequestException('Choose a field type, complete the visibility rule, and add choices for dropdowns');
  const field = parsed.data;
  if (new Set(field.options.map(option => option.toLowerCase())).size !== field.options.length) throw new BadRequestException('Dropdown choices must be unique');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext('lead-field-definitions'))`;
  const byId = new Map((await tx.crmRecord.findMany({ where: { tenantId, type: 'lead-field' }, select: { id: true, data: true } })).map(row => [row.id, row.data as Config]));
  if (field.status === 'Active' && field.visibilityField && !Object.hasOwn(baseFields, field.visibilityField)) {
    const parent = byId.get(field.visibilityField);
    if (!parent || parent.status !== 'Active') throw new BadRequestException('Choose an active field for the visibility rule');
    const seen = new Set(id ? [id] : []);
    let next: string | undefined = field.visibilityField;
    while (next && byId.has(next)) {
      if (seen.has(next)) throw new BadRequestException('A visibility rule cannot depend on itself');
      seen.add(next);
      next = byId.get(next)?.visibilityField;
    }
  }
  Object.assign(data, field, { options: field.kind === 'Dropdown' ? field.options : [] });
}

export async function validateLeadValues(tx: Prisma.TransactionClient, tenantId: string, data: Record<string, unknown>, before?: Record<string, unknown>) {
  const submitted = parseValues(data.leadFieldValues);
  const previous = parseValues(before?.leadFieldValues) || {};
  if (!submitted || (data.leadFieldValues !== undefined && typeof data.leadFieldValues !== 'string')) throw new BadRequestException('Check the custom lead fields');
  const definitions = await tx.crmRecord.findMany({ where: { tenantId, type: 'lead-field' }, select: { id: true, data: true, title: true } });
  if (!definitions.length && data.leadFieldValues === undefined) return;
  const fields = new Map(definitions.map(row => [row.id, { ...row.data as Config, title: row.title }]));
  const next = new Map(Object.entries(previous));
  for (const [id, value] of Object.entries(submitted)) {
    const field = fields.get(id);
    if (!field || field.status === 'Archived') {
      if (value !== previous[id]) throw new BadRequestException('A custom lead field is no longer available');
      continue;
    }
    next.set(id, value.trim());
  }
  const visible = (id: string, seen = new Set<string>()): boolean => {
    const field = fields.get(id);
    if (!field || field.status !== 'Active' || seen.has(id)) return false;
    if (!field.visibilityField) return true;
    const parent = field.visibilityField;
    if (Object.hasOwn(baseFields, parent)) return String(data[baseFields[parent as keyof typeof baseFields]] || '') === field.visibilityValue;
    seen.add(id);
    return visible(parent, seen) && next.get(parent) === field.visibilityValue;
  };
  for (const [id, field] of fields) {
    if (!visible(id)) {
      if (previous[id] === undefined) next.delete(id);
      else next.set(id, previous[id]);
      continue;
    }
    const value = next.get(id) || '';
    if (!value) {
      if (before ? field.requiredEdit : field.requiredCreate) throw new BadRequestException(`Complete ${field.title}`);
      next.delete(id);
      continue;
    }
    if (value === previous[id]) continue;
    const invalid = (field.kind === 'Short text' && value.length > 250) ||
      (field.kind === 'Number' && (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))) ||
      (field.kind === 'Date' && !z.iso.date().safeParse(value).success) || (field.kind === 'Dropdown' && !field.options.includes(value)) ||
      (field.kind === 'Yes or no' && !['Yes', 'No'].includes(value));
    if (invalid) throw new BadRequestException(`Check ${field.title}`);
  }
  data.leadFieldValues = JSON.stringify(Object.fromEntries(next));
}
