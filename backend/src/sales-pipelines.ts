import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

export const defaultLeadStages = ['New enquiry', 'Contacted', 'Counselling', 'Qualified', 'Converted', 'Lost'];
export const defaultOpportunityStages = ['New', 'Discovery', 'Proposal', 'Negotiation', 'Won', 'Lost'];
export const customerPhases = ['New customer', 'Existing customer', 'Returning customer'];
const config = z.object({ status: z.enum(['Active', 'Archived']), holds: z.enum(['Leads', 'Opportunities']), stageNames: z.array(z.string().trim().min(1).max(60)).min(1).max(24), defaultForNew: z.boolean() });
type Pipeline = z.infer<typeof config>;
type Target = 'leads' | 'opportunity';
const holds = (type: Target) => type === 'leads' ? 'Leads' : 'Opportunities';
const terminal = (type: Target) => type === 'leads' ? ['Converted', 'Lost'] : ['Won', 'Lost'];
const primary = (type: Target) => type === 'leads' ? defaultLeadStages : defaultOpportunityStages;

export function stagesForPipeline(type: Target, saved?: Pipeline) {
  return saved ? [...saved.stageNames, ...terminal(type)] : primary(type);
}

export async function validatePipeline(tx: Prisma.TransactionClient, tenantId: string, data: Record<string, unknown>, previous?: Record<string, unknown>, existingId?: string) {
  const setup = config.safeParse({ status: 'Active', defaultForNew: false, ...data });
  if (!setup.success) throw new BadRequestException('Choose what this pipeline holds and enter one or more stage names');
  const value = setup.data;
  if (previous && value.holds !== previous.holds) throw new BadRequestException('Create a new pipeline to change its record type');
  const reserved = new Set(terminal(value.holds === 'Leads' ? 'leads' : 'opportunity').map(stage => stage.toLowerCase()));
  const names = value.stageNames.map(stage => stage.toLowerCase());
  if (new Set(names).size !== names.length || names.some(stage => reserved.has(stage))) throw new BadRequestException('Use unique stage names. The closing stages are added automatically.');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext('sales-pipelines'))`;
  value.defaultForNew = value.status === 'Active' && value.defaultForNew;
  if (value.defaultForNew) {
    const current = await tx.crmRecord.findMany({ where: { tenantId, type: 'sales-pipeline', ...(existingId ? { id: { not: existingId } } : {}), AND: [{ data: { path: ['holds'], equals: value.holds } }, { data: { path: ['defaultForNew'], equals: true } }] }, select: { id: true, data: true } });
    for (const row of current) await tx.crmRecord.update({ where: { id: row.id }, data: { data: { ...(row.data as Prisma.InputJsonObject), defaultForNew: false } } });
  }
  Object.assign(data, value);
}

export async function defaultPipeline(tx: Pick<Prisma.TransactionClient, 'crmRecord'>, tenantId: string, type: Target) {
  const row = await tx.crmRecord.findFirst({ where: { tenantId, type: 'sales-pipeline', AND: [{ data: { path: ['holds'], equals: holds(type) } }, { data: { path: ['status'], equals: 'Active' } }, { data: { path: ['defaultForNew'], equals: true } }] }, select: { id: true, data: true } });
  const parsed = config.safeParse(row?.data).data;
  return row && parsed ? { pipelineId: row.id, status: parsed.stageNames[0] } : { pipelineId: '', status: primary(type)[0] };
}

export async function activePipelineStage(tx: Pick<Prisma.TransactionClient, 'crmRecord'>, tenantId: string, type: Target, pipelineId: string, stage: string) {
  if (!pipelineId) return primary(type).includes(stage) || type === 'leads' && Boolean(await tx.crmRecord.findFirst({ where: { tenantId, type: 'lead-stage', title: stage, data: { path: ['status'], equals: 'Active' } }, select: { id: true } }));
  const row = await tx.crmRecord.findFirst({ where: { tenantId, id: pipelineId, type: 'sales-pipeline' }, select: { data: true } });
  const parsed = config.safeParse(row?.data).data;
  return Boolean(parsed?.status === 'Active' && parsed.holds === holds(type) && stagesForPipeline(type, parsed).includes(stage));
}

export async function activeLeadStages(tx: Prisma.TransactionClient, tenantId: string) {
  const rows = await tx.crmRecord.findMany({ where: { tenantId, type: { in: ['lead-stage', 'sales-pipeline'] }, data: { path: ['status'], equals: 'Active' } }, select: { type: true, title: true, data: true } });
  const names = new Set(defaultLeadStages);
  for (const row of rows) {
    if (row.type === 'lead-stage') names.add(row.title);
    const parsed = config.safeParse(row.data).data;
    if (parsed?.holds === 'Leads') for (const stage of parsed.stageNames) names.add(stage);
  }
  names.delete('Converted');
  return names;
}

export async function validatePipelineEntry(tx: Prisma.TransactionClient, tenantId: string, type: Target, data: Record<string, unknown>, previous?: Record<string, unknown>) {
  if (data.pipelineId !== undefined && typeof data.pipelineId !== 'string') throw new BadRequestException('Choose a valid pipeline');
  if (!previous && data.pipelineId === undefined) {
    const selected = await defaultPipeline(tx, tenantId, type);
    data.pipelineId = selected.pipelineId;
    if (!data.status || data.status === primary(type)[0]) data.status = selected.status;
  }
  const pipelineId = String(data.pipelineId || '');
  const changedPipeline = pipelineId !== String(previous?.pipelineId || '');
  if (!data.status && (!previous || type === 'opportunity')) data.status = primary(type)[0];
  if (((!previous || changedPipeline || data.status !== previous.status) && !await activePipelineStage(tx, tenantId, type, pipelineId, String(data.status))) || typeof data.status !== 'string' && data.status !== undefined) {
    throw new BadRequestException('Choose an active stage for this pipeline');
  }
  data.pipelineId = pipelineId;
}
