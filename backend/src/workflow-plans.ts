import { HttpException, Injectable } from '@nestjs/common';
import { Prisma, type CrmRecord } from '@prisma/client';
import { allowedArea, allowedRecord } from './access-policy.js';
import { matchesWorkflowAudience, readAutomationPlan, readWorkflowAudience, type AutomationStep } from './automation-plan.js';
import { lockInvoice } from './billing-payment-state.js';
import { deliverAutomation, DeliveryUnconfirmed, type AutomationEvent } from './automation-destinations.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';
import { activePipelineStage } from './sales-pipelines.js';
import { WorkspaceEvents } from './workspace-events.js';

type Fields = Record<string, Prisma.InputJsonValue>;
const fields = (record: CrmRecord) => record.data as Fields;
const waiting = { path: ['status'], equals: 'Waiting' };
const delivering = { path: ['status'], equals: 'Delivering' };
const active = { path: ['status'], equals: 'Active' };
const minute = 60_000;
type Delivery = { id: string; tenantId: string; version: Date; ruleVersion: Date; destination: Extract<AutomationStep, { kind: 'delivery' }>['destination']; data: Fields; event: AutomationEvent };

@Injectable()
export class WorkflowPlans {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents, private readonly integrations: IntegrationConfig) {}

  async start(rule: CrmRecord, record: CrmRecord, identity: string, ownerId: string | null, time: number) {
    const data = fields(rule);
    const key = { tenantId: rule.tenantId, type: 'automation-run', identity };
    try {
      await this.db.crmRecord.upsert({ where: { tenantId_type_identity: key }, update: {}, create: {
        ...key, title: record.title, branch: record.branch, ownerId,
        data: { status: 'Waiting', detail: 'Queued', ruleId: rule.id, recordId: record.id, ruleVersion: rule.updatedAt.toISOString(), occurredAt: new Date(time).toISOString(), nextAt: new Date().toISOString(), remaining: data.planSteps, history: [] },
      } });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
    }
  }

  async runDue(tenantId?: string) {
    const stale = await this.db.crmRecord.findMany({
      where: { tenantId, type: 'automation-run', data: delivering, updatedAt: { lt: new Date(Date.now() - 5 * minute) } }, take: 50,
    });
    for (const run of stale) {
      const updated = await this.db.crmRecord.updateMany({ where: { id: run.id, updatedAt: run.updatedAt, data: delivering },
        data: { data: { ...fields(run), status: 'Needs review', detail: 'Check the destination before restarting the workflow.' } } });
      if (updated.count) this.events.changed(run.tenantId);
    }
    const runs = await this.db.crmRecord.findMany({
      where: { tenantId, type: 'automation-run', AND: [{ data: waiting }, { data: { path: ['nextAt'], lte: new Date().toISOString() } }] },
      take: 100, orderBy: { updatedAt: 'asc' }, select: { id: true },
    });
    for (const run of runs) {
      const changed = await this.advance(run.id);
      if (typeof changed === 'string') this.events.changed(changed);
      else if (changed) await this.deliver(changed);
    }
  }

  private async advance(id: string): Promise<string | Delivery | undefined> {
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}), hashtext('automation-run'))`;
      const run = await tx.crmRecord.findFirst({ where: { id, type: 'automation-run', data: waiting } });
      if (!run) return;
      const runData = fields(run);
      if (Date.parse(String(runData.nextAt)) > Date.now()) return;
      const tenantId = run.tenantId;
      const rule = await tx.crmRecord.findFirst({ where: { id: String(runData.ruleId), tenantId, type: 'automation', data: active } });
      const remaining = readAutomationPlan(runData.remaining, true);
      const history = Array.isArray(runData.history) ? runData.history.filter((row): row is string => typeof row === 'string') : [];
      const finish = async (status: string, detail: string, queue: AutomationStep[] = [], nextAt = '') => {
        await tx.crmRecord.update({ where: { id }, data: { data: { ...runData, status, detail, history, remaining: JSON.stringify(queue), nextAt } } });
        return tenantId;
      };
      if (!rule || rule.updatedAt.toISOString() !== runData.ruleVersion) return finish('Skipped', 'The rule was paused or edited');
      if (!remaining) return finish('Failed', 'The saved steps could not be read');
      const account = await tx.user.findFirst({ where: { id: String(fields(rule).planActorId), tenantId, isActive: true, role: { in: ['ADMIN', 'MANAGER'] } } });
      if (!account) return finish('Skipped', 'The workflow editor lost access');
      const user = { ...account, company: '', mfaEnabled: false };
      if (!allowedArea(user, 'automations')) return finish('Skipped', 'The workflow editor lost access');
      const scope = recordScope(user);
      const trigger = fields(rule).trigger;
      if (trigger === 'Invoice paid') await lockInvoice(tx, tenantId, String(runData.recordId));
      const target = await tx.crmRecord.findFirst({ where: { id: String(runData.recordId), AND: [scope] } });
      if (!target || !allowedRecord(user, target.type) || (target.type === 'communications' && !allowedArea(user, 'voice'))) return finish('Skipped', 'The triggering record is unavailable');
      const values = fields(target);
      if (values.archived === true) return finish('Skipped', 'The triggering record was archived');
      if ((trigger === 'Invoice paid' && values.status !== 'Paid') || (trigger === 'Task overdue' && ['Completed', 'Cancelled'].includes(String(values.status)))) return finish('Skipped', 'The triggering record no longer matches');
      const leadId = target.type === 'leads' ? target.id : String(values.leadId || '');
      const lead = target.type === 'leads' ? target : leadId ? await tx.crmRecord.findFirst({ where: { id: leadId, AND: [scope, { type: 'leads' }] } }) : null;
      let leadValues = lead && fields(lead);
      if (runData.audienceMatched !== true) {
        const criteria = readWorkflowAudience(fields(rule).planAudience);
        if (!criteria || !matchesWorkflowAudience(criteria, target.ownerId, leadValues)) return finish('Skipped', 'The record is outside the workflow audience');
        runData.audienceMatched = true;
      }
      let leadVersion = lead?.updatedAt;
      const base = { tenantId, branch: run.branch, ownerId: run.ownerId };
      while (remaining.length) {
        const step = remaining.shift()!;
        if (step.kind === 'branch') {
          const props = { Status: values.status, Priority: leadValues?.priority ?? values.priority, Source: leadValues?.source ?? values.source };
          const value = step.field === 'Status' && lead && target.type === 'leads' ? leadValues?.status : props[step.field];
          const matches = String(value ?? '').trim().toLowerCase() === step.equals.toLowerCase();
          history.push(`${step.field} ${matches ? 'matched' : 'did not match'} ${step.equals}`);
          remaining.unshift(...(matches ? step.yes : step.no));
          continue;
        }
        if (step.kind === 'wait') {
          history.push(`Wait ${step.minutes} minutes`);
          return finish('Waiting', history.at(-1)!, remaining, new Date(Date.now() + minute * step.minutes).toISOString());
        }
        if (step.kind === 'delivery') {
          const number = Number(runData.deliveryCount || 0) + 1;
          const data = { ...runData, deliveryCount: number, destination: step.destination, status: 'Delivering',
            detail: 'Sending event', remaining: JSON.stringify(remaining), history, nextAt: '' };
          const claimed = await tx.crmRecord.update({ where: { id }, data: { data }, select: { updatedAt: true } });
          const event: AutomationEvent = {
            eventId: `${id}:${number}`, test: false, trigger: String(trigger),
            occurredAt: String(runData.occurredAt || target.createdAt.toISOString()), ruleId: rule.id,
            recordId: target.id, recordType: target.type, recordTitle: target.title,
            status: String((target.type === 'leads' ? leadValues?.status : values.status) || ''), leadId: lead?.id || '',
          };
          return { id, tenantId, version: claimed.updatedAt, ruleVersion: rule.updatedAt, destination: step.destination, data, event };
        }
        if (step.kind === 'stage') {
          if (!lead || !leadValues || leadValues.archived === true || !allowedArea(user, 'leads') || ['Lost', 'Converted'].includes(String(leadValues.status))) { history.push(`Skipped stage ${step.stage}`); continue; }
          if (step.stage === 'Converted' || !await activePipelineStage(tx, tenantId, 'leads', String(leadValues.pipelineId || ''), step.stage)) { history.push(`Skipped stage ${step.stage}`); continue; }
          const nextVersion = new Date(Math.max(Date.now(), (leadVersion?.valueOf() || 0) + 1));
          const updated = await tx.crmRecord.updateMany({ where: { id: lead.id, updatedAt: leadVersion }, data: { data: { ...leadValues, status: step.stage }, updatedAt: nextVersion } });
          if (updated.count) { leadValues = { ...leadValues, status: step.stage }; leadVersion = nextVersion; history.push(`Move lead to ${step.stage}`); }
          else history.push(`Skipped stage ${step.stage}`);
        } else if (step.kind === 'task' && allowedArea(user, 'tasks')) {
          await tx.crmRecord.create({ data: { ...base, type: 'tasks-workflows', title: step.title, data: { status: 'To do', due: new Date(Date.now() + minute * step.dueIn).toISOString(), detail: target.title, ...(lead ? { leadId: lead.id } : {}) } } });
          history.push(`Create task ${step.title}`);
        } else if (step.kind === 'notification') {
          if (!base.ownerId) { history.push(`Skipped notification ${step.title} because the record has no owner`); continue; }
          await tx.crmRecord.create({ data: { ...base, type: 'notification', title: step.title, data: { status: 'Unread', detail: target.title } } });
          history.push(`Notify owner ${step.title}`);
        } else history.push('Skipped a step because the workflow editor lost access');
      }
      return finish('Completed', `${history.length} ${history.length === 1 ? 'step' : 'steps'} recorded`);
    });
  }

  private async deliver(claim: Delivery) {
    const { tenantId, destination, data, event } = claim;
    let status = 'Skipped';
    let detail = 'The rule was paused or edited';
    const rule = await this.db.crmRecord.findFirst({ where: { id: event.ruleId, tenantId, type: 'automation', updatedAt: claim.ruleVersion, data: active }, select: { id: true } });
    if (rule) {
      try {
        await deliverAutomation(destination, await this.integrations.resolve(tenantId, destination), event);
        status = data.remaining === '[]' ? 'Completed' : 'Waiting';
        detail = 'The destination accepted the event.';
      } catch (error) {
        status = error instanceof DeliveryUnconfirmed ? 'Needs review' : 'Failed';
        detail = error instanceof HttpException ? error.message : 'The integration could not send the event.';
      }
    }
    const history = Array.isArray(data.history) ? [...data.history, `${destination} · ${detail}`] : [detail];
    const updated = await this.db.crmRecord.updateMany({ where: { id: claim.id, updatedAt: claim.version, data: delivering },
      data: { data: { ...data, status, detail, history, nextAt: status === 'Waiting' ? new Date().toISOString() : '' } } });
    if (updated.count) this.events.changed(tenantId);
  }
}
