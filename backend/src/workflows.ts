import { BadRequestException, ConflictException, Controller, ForbiddenException, Get, HttpException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Param, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CrmRecord } from '@prisma/client';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';
import { activePipelineStage } from './sales-pipelines.js';
import { bookingManageLink } from './booking-link.js';
import { lockInvoice } from './billing-payment-state.js';
import { WorkflowPlans } from './workflow-plans.js';
import { notificationType, preferences } from './workspace-settings.js';
import type { z } from 'zod';
import { aiVoiceAvailable, phonePattern, placeCall, voiceProvider } from './voice-provider.js';
import { WorkspaceEvents } from './workspace-events.js';
import { IntegrationConfig } from './integration-config.js';
import { deliverEmail } from './email-delivery.js';
import { ProviderSettings } from './provider-settings.js';
import { sendWhatsAppTemplate } from './whatsapp-template.js';
import { requireArea } from './access-policy.js';
import { Broadcasts } from './broadcasts.js';
import { EmailSequences } from './email-sequences.js';
import { InvoiceReminders } from './invoice-reminders.js';
import { deliverAutomation, DeliveryUnconfirmed, destinationForAction, recordTypeForTrigger } from './automation-destinations.js';

export const values = (row: { data: unknown }) => row.data as Record<string, Prisma.InputJsonValue>;
const hasStatus = (status: string) => ({ path: ['status'], equals: status });
const duplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
const minutes = (value: unknown) => Math.min(1440, Math.max(0, Number(value) || 0)) * 60_000;
const dueDate = (input: Prisma.InputJsonValue | undefined) => typeof input === 'string' ? new Date(input).valueOf() : NaN;
const nextDate = (from: number, cadence: string) => {
  const next = new Date(from);
  if (cadence === 'Monthly') {
    const day = next.getUTCDate();
    next.setUTCDate(1); next.setUTCMonth(next.getUTCMonth() + 1);
    next.setUTCDate(Math.min(day, new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()));
  } else next.setUTCDate(next.getUTCDate() + (cadence === 'Weekly' ? 7 : 1));
  return next;
};

@Injectable()
export class Workflows implements OnModuleInit, OnModuleDestroy {
  private queue?: Queue;
  private worker?: Worker;
  private redis?: Redis;
  private workerRedis?: Redis;
  private readonly logger = new Logger(Workflows.name);
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents, private readonly integrations: IntegrationConfig, private readonly broadcasts: Broadcasts, private readonly providers: ProviderSettings, private readonly plans: WorkflowPlans, private readonly sequences: EmailSequences, private readonly invoiceReminders: InvoiceReminders) {}

  async onModuleInit() {
    if (!process.env.REDIS_URL) return;
    this.redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 3000, retryStrategy: () => null });
    this.redis.on('error', error => this.logger.warn(`Redis connection: ${error.message}`));
    const name = 'folio-workspace';
    this.queue = new Queue(name, { connection: this.redis });
    this.queue.on('error', error => this.logger.warn(`Queue connection: ${error.message}`));
    try {
      await this.queue.upsertJobScheduler('workspace-sweep', { every: 20_000 }, { name: 'sweep', data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } });
    } catch { this.logger.warn('Redis unavailable. Background workflows are paused.'); return; }
    this.workerRedis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
    this.workerRedis.on('error', error => this.logger.warn(`Redis worker connection: ${error.message}`));
    this.worker = new Worker(name, () => this.sweep(), { connection: this.workerRedis, concurrency: 1 });
    this.worker.on('error', error => this.logger.warn(`Worker connection: ${error.message}`));
  }

  async onModuleDestroy() { await this.worker?.close(); await this.queue?.close(); this.redis?.disconnect(); this.workerRedis?.disconnect(); }
  enabled() { return Boolean(this.worker?.isRunning()); }

  async queueLead(user: SessionUser, id: string) {
    if (!this.enabled()) throw new ServiceUnavailableException('Configure Redis to enable the call queue');
    if (user.role === 'HR') throw new ForbiddenException();
    const lead = await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'leads' }] } });
    if (!lead) throw new NotFoundException('Lead not found');
    try {
      const call = await this.createCall(this.db, lead, user.id);
      this.events.changed(user.tenantId);
      return { id: call.id, status: 'Queued' };
    } catch (error) { if (duplicate(error)) throw new ConflictException('This lead already has a queued call or a call requiring review'); throw error; }
  }

  private createCall(tx: Prisma.TransactionClient, lead: CrmRecord, ownerId: string | null) {
    const data = values(lead);
    if (data.archived === true || data.callConsent !== true || typeof data.phone !== 'string' || !phonePattern.test(data.phone) || ['Lost', 'Converted'].includes(String(data.status))) throw new BadRequestException('Select an open lead with a valid phone number and call consent');
    return tx.crmRecord.create({ data: { tenantId: lead.tenantId, branch: lead.branch, ownerId, type: 'call-job', identity: lead.id, title: lead.title, data: { status: 'Queued', leadId: lead.id } } });
  }

  private async sweep() {
    const abandoned = await this.db.crmRecord.findMany({ where: { type: 'call-job', data: hasStatus('Processing'), updatedAt: { lt: new Date(Date.now() - 300_000) } }, take: 50 });
    for (const call of abandoned) await this.finishCall(call, 'Needs review', 'Check the provider before requesting another call.');
    const queue = await this.db.crmRecord.findMany({ where: { type: 'call-job', data: hasStatus('Queued') }, orderBy: { createdAt: 'asc' }, take: 15 });
    for (const call of queue) await this.runCall(call).catch(() => this.logger.warn('A queued call could not be processed.'));
    await this.automate();
    await this.followUps();
    await this.reports();
    await this.broadcasts.sweep();
    await this.sequences.sweep();
    await this.invoiceReminders.sweep();
  }

  private async runCall(call: CrmRecord) {
    const current = await this.db.crmRecord.updateMany({ where: { id: call.id, data: hasStatus('Queued') }, data: { data: { ...values(call), status: 'Processing' } } });
    if (!current.count) return;
    const lead = await this.db.crmRecord.findFirst({ where: { id: String(values(call).leadId), tenantId: call.tenantId, type: 'leads' } });
    const data = lead && values(lead);
    if (data?.callConsent !== true || data.archived === true || typeof data.phone !== 'string' || !phonePattern.test(data.phone) || ['Lost', 'Converted'].includes(String(data.status))) return this.finishCall(call, 'Skipped', 'Lead is no longer eligible.');
    const config = await this.integrations.calling(call.tenantId);
    const aiVoice = data.aiCallConsent === true && aiVoiceAvailable(config) && Boolean(await this.db.crmRecord.findFirst({ where: { tenantId: call.tenantId, type: 'ai-agent', AND: [{ data: { path: ['purpose'], equals: 'First caller' } }, { data: hasStatus('Active') }] }, select: { id: true } }));
    const communication = await this.db.crmRecord.upsert({ where: { id: call.id + 'call' }, update: {}, create: { id: call.id + 'call', tenantId: call.tenantId, ownerId: call.ownerId, branch: call.branch, type: 'communications', title: call.title, data: { status: 'Processing', direction: 'outbound', channel: 'call', recipient: data.phone, leadId: String(values(call).leadId), aiVoice } } });
    let result: Awaited<ReturnType<typeof placeCall>>;
    try { result = await placeCall({ to: data.phone, id: communication.id, aiVoice }, config); }
    catch (error) {
      const status = error instanceof HttpException ? 'Failed' : 'Needs review';
      const detail = error instanceof HttpException ? error.message : 'Check the provider before requesting another call.';
      await this.db.crmRecord.updateMany({ where: { id: communication.id, data: hasStatus('Processing') }, data: { data: { ...values(communication), status, detail } } });
      return this.finishCall(call, status, detail);
    }
    await this.db.crmRecord.updateMany({ where: { id: communication.id, data: hasStatus('Processing') }, data: { identity: result.reference, data: { ...values(communication), status: 'Initiated', provider: result.provider, reference: result.reference } } });
    if (aiVoice) await this.db.crmRecord.updateMany({ where: { id: communication.id, identity: null }, data: { identity: result.reference } });
    await this.finishCall(call, 'Initiated', 'Provider accepted the call request.');
  }

  private async finishCall(call: CrmRecord, status: string, detail: string) {
    await this.db.crmRecord.updateMany({ where: { id: call.id, data: hasStatus('Processing') }, data: { ...(status === 'Failed' || status === 'Skipped' ? { identity: null } : {}), data: { ...values(call), status, detail } } });
    this.events.changed(call.tenantId);
  }

  private async automate(tenantId?: string) {
    const stale = await this.db.crmRecord.findMany({ where: { tenantId, type: 'automation-run', data: hasStatus('Processing'), updatedAt: { lt: new Date(Date.now() - 300_000) } }, take: 50 });
    for (const run of stale) await this.finishDelivery(run, 'Needs review', 'Check the destination for the event before retrying.');
    const rules = await this.db.crmRecord.findMany({ where: { tenantId, type: 'automation', data: hasStatus('Active') } });
    for (const rule of rules) {
      const data = values(rule);
      const trigger = data.trigger;
      const type = recordTypeForTrigger(trigger);
      if (!type) continue;
      const callTrigger = type === 'communications';
      const paidTrigger = trigger === 'Invoice paid';
      const records = await this.db.crmRecord.findMany({ where: { tenantId: rule.tenantId, type, ...(rule.branch ? { branch: rule.branch } : {}), ...(trigger === 'Lead created' ? { createdAt: { gte: rule.updatedAt } } : {}), ...(callTrigger ? { updatedAt: { gte: rule.updatedAt }, data: { path: ['channel'], equals: 'call' } } : {}), ...(paidTrigger ? { updatedAt: { gte: rule.updatedAt }, data: hasStatus('Paid') } : {}) } });
      for (const target of records) {
        const item = values(target);
        if (item.archived === true) continue;
        if (callTrigger ? !item.leadId || !(trigger === 'Call answered' ? ['Answered', 'Completed'] : ['Missed']).includes(String(item.status)) : ['Completed', 'Cancelled', 'Admitted', 'Lost'].includes(String(item.status))) continue;
        const time = paidTrigger ? dueDate(item.paidAt) : callTrigger ? target.updatedAt.valueOf() : trigger === 'Lead created' ? target.createdAt.valueOf() : dueDate(item.due);
        if (!Number.isFinite(time) || time + minutes(data.delay) > Date.now() || (paidTrigger && time < rule.updatedAt.valueOf())) continue;
        const identity = `${rule.id}:${target.id}:${callTrigger ? 'call' : trigger === 'Lead created' ? 'created' : time}`;
        const ownerId = rule.ownerId || target.ownerId;
        const destination = destinationForAction(data.action);
        try {
          if (data.planMode === 'workflow') {
            await this.plans.start(rule, target, identity, ownerId, time);
            continue;
          }
          if (destination) {
            await this.runDelivery(rule, target, identity, ownerId, destination, String(trigger), time);
            continue;
          }
          const processed = await this.db.$transaction(async tx => {
            if (paidTrigger) {
              await lockInvoice(tx, target.tenantId, target.id);
              const currentRule = await tx.crmRecord.findFirst({ where: { id: rule.id, updatedAt: rule.updatedAt, data: hasStatus('Active') }, select: { id: true } });
              const currentInvoice = await tx.crmRecord.findFirst({ where: { id: target.id, updatedAt: target.updatedAt }, select: { id: true } });
              if (!currentRule || !currentInvoice) return false;
            }
            if (await tx.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: rule.tenantId, type: 'automation-run', identity } }, select: { id: true } })) return false;
            const type = data.action === 'Create follow-up task' ? 'tasks-workflows' : 'notification';
            const base = { tenantId: target.tenantId, branch: target.branch, ownerId };
            let status = 'Completed';
            if (data.action === 'Queue a call') {
              if (target.type !== 'leads' || item.callConsent !== true || typeof item.phone !== 'string' || !phonePattern.test(item.phone) || ['Lost', 'Converted'].includes(String(item.status)) || await tx.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: target.tenantId, type: 'call-job', identity: target.id } }, select: { id: true } })) status = 'Skipped';
              else await this.createCall(tx, target, ownerId);
            } else if (paidTrigger && data.action === 'Change the linked lead stage') {
              const next = String(data.targetLeadStage || '');
              const lead = item.leadId && await tx.crmRecord.findFirst({ where: { id: String(item.leadId), tenantId: target.tenantId, type: 'leads', ...(rule.branch ? { branch: { in: [rule.branch, ''] } } : {}) } });
              if (!lead || values(lead).archived === true || ['Lost', 'Converted'].includes(String(values(lead).status)) || next === 'Converted' || !await activePipelineStage(tx, target.tenantId, 'leads', String(values(lead).pipelineId || ''), next)) status = 'Skipped';
              else if (!(await tx.crmRecord.updateMany({ where: { id: lead.id, updatedAt: lead.updatedAt }, data: { data: { ...values(lead), status: next } } })).count) status = 'Skipped';
            } else if (data.action === 'Qualify the lead') {
              const lead = await tx.crmRecord.findFirst({ where: { id: callTrigger || paidTrigger ? String(item.leadId) : target.id, tenantId: target.tenantId, type: 'leads', ...(paidTrigger && rule.branch ? { branch: { in: [rule.branch, ''] } } : {}) } });
              if (!lead || values(lead).archived === true || !['New enquiry', 'Contacted', 'Counselling'].includes(String(values(lead).status)) || !await activePipelineStage(tx, target.tenantId, 'leads', String(values(lead).pipelineId || ''), 'Qualified')) status = 'Skipped';
              else if (!(await tx.crmRecord.updateMany({ where: { id: lead.id, updatedAt: lead.updatedAt }, data: { data: { ...values(lead), status: 'Qualified' } } })).count) status = 'Skipped';
            } else if (data.action === 'Create follow-up task' || data.action === 'Create a notification') {
              await tx.crmRecord.create({ data: { ...base, type, title: `Follow up · ${target.title}`, data: { status: type === 'notification' ? 'Unread' : 'To do', detail: rule.title, ...(type === 'tasks-workflows' ? { due: new Date().toISOString() } : {}), ...((callTrigger || paidTrigger) && item.leadId ? { leadId: String(item.leadId) } : trigger === 'Lead created' ? { leadId: target.id } : {}) } } });
            } else status = 'Skipped';
            await tx.crmRecord.create({ data: { ...base, type: 'automation-run', title: target.title, identity, data: { status, detail: rule.title, ruleId: rule.id, recordId: target.id } } });
            return true;
          });
          if (processed) this.events.changed(target.tenantId);
        } catch (error) { if (!duplicate(error)) throw error; }
      }
    }
    await this.plans.runDue(tenantId);
  }

  private async runDelivery(rule: CrmRecord, target: CrmRecord, identity: string, ownerId: string | null,
    destination: NonNullable<ReturnType<typeof destinationForAction>>, trigger: string, time: number) {
    const run = await this.db.$transaction(async tx => {
      const current = await tx.crmRecord.findFirst({ where: { id: rule.id, updatedAt: rule.updatedAt, data: hasStatus('Active') }, select: { id: true } });
      if (!current || await tx.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: rule.tenantId, type: 'automation-run', identity } }, select: { id: true } })) return;
      return tx.crmRecord.create({ data: { tenantId: target.tenantId, branch: target.branch, ownerId, type: 'automation-run', title: target.title,
        identity, data: { status: 'Processing', detail: 'Sending event', ruleId: rule.id, recordId: target.id, destination } } });
    });
    if (!run) return;
    const item = values(target);
    try {
      await deliverAutomation(destination, await this.integrations.resolve(rule.tenantId, destination), {
        eventId: run.id, test: false, trigger, occurredAt: new Date(time).toISOString(), ruleId: rule.id,
        recordId: target.id, recordType: target.type, recordTitle: target.title, status: String(item.status || ''),
        leadId: target.type === 'leads' ? target.id : String(item.leadId || ''),
      });
    } catch (error) {
      await this.finishDelivery(run, error instanceof DeliveryUnconfirmed ? 'Needs review' : 'Failed',
        error instanceof HttpException ? String(error.message) : 'The integration could not send the event.');
      return;
    }
    await this.finishDelivery(run, 'Completed', 'The destination accepted the event.');
  }

  private async finishDelivery(run: CrmRecord, status: string, detail: string) {
    const updated = await this.db.crmRecord.updateMany({ where: { id: run.id, data: hasStatus('Processing') }, data: { data: { ...values(run), status, detail } } });
    if (updated.count) this.events.changed(run.tenantId);
  }

  private async followUps(tenantId?: string) {
    const [records, settings] = await Promise.all([
      this.db.crmRecord.findMany({ where: { tenantId, type: { in: ['student', 'leads', 'tasks-workflows', 'applications', 'visa-tracker', 'appointments'] } } }),
      this.db.crmRecord.findMany({ where: { tenantId, type: notificationType } }),
    ]);
    const preferred = new Map(settings.map(row => [`${row.tenantId}:${row.ownerId}`, preferences.safeParse(row.data).data]));
    const allows = (workspace: string, owner: string | null, category: keyof z.infer<typeof preferences>) => preferred.get(`${workspace}:${owner}`)?.[category] !== false;
    for (const record of records) {
      const data = values(record);
      const base = { tenantId: record.tenantId, branch: record.branch, ownerId: record.ownerId };
      const done = data.archived === true || data.taskArchived === true || ['Completed', 'Cancelled', 'No show', 'Archived', 'Admitted', 'Converted', 'Lost'].includes(String(data.status ?? data.stage));
      const due = dueDate(data.due);
      const cadence = String(data.recurrence || 'Never');
      if (record.type === 'appointments' && data.status === 'Scheduled' && typeof data.bookingEmail === 'string') {
        await this.bookingReminders(record, data.bookingEmail, due);
      }
      if (record.type === 'tasks-workflows' && data.taskArchived !== true && data.status === 'Completed' && Number.isFinite(due) && ['Daily', 'Weekly', 'Monthly'].includes(cadence)) {
        const next = nextDate(due, cadence);
        await this.once({ ...base, type: record.type, identity: `recur:${record.id}`, title: record.title, data: { ...data, due: next.toISOString(), status: 'To do', taskLane: '' } });
      }
      const reminder = !done && due <= Date.now() && (record.type !== 'tasks-workflows' || data.remind === true);
      const category = record.type === 'appointments' ? 'appointments' : record.type === 'tasks-workflows' ? 'tasks' : 'admissions';
      if (reminder && allows(record.tenantId, record.ownerId, category)) await this.once({ ...base, type: 'notification', identity: `due:${record.id}:${due}`, title: `Due · ${record.title}`, data: { detail: 'A follow-up or deadline is due', status: 'Unread' } });
      if (record.type === 'tasks-workflows' && !done && data.escalate === true && due + 86_400_000 <= Date.now()) {
        const manager = await this.db.user.findFirst({ where: { tenantId: record.tenantId, isActive: true, role: { in: ['MANAGER', 'ADMIN'] }, ...(record.branch ? { branch: { in: [record.branch, ''] } } : {}), ...(record.ownerId ? { id: { not: record.ownerId } } : {}) }, orderBy: [{ role: 'desc' }, { id: 'asc' }], select: { id: true } });
        const recipient = data.status === 'Approval needed' && typeof data.approverId === 'string' ? data.approverId : manager?.id;
        if (recipient && allows(record.tenantId, recipient, 'escalations')) await this.once({ ...base, ownerId: recipient, type: 'notification', identity: `escalate:${record.id}:${due}`, title: `Overdue · ${record.title}`, data: { detail: 'This task is more than one day overdue', status: 'Unread' } });
      }
      for (const field of ['passportExpiry', 'expires']) {
        const expiry = dueDate(data[field]);
        if (expiry <= Date.now() + 30 * 86400000 && !done && allows(record.tenantId, record.ownerId, 'expiries')) await this.once({ ...base, type: 'notification', identity: `expiry:${field}:${record.id}:${expiry}`, title: `Expiry · ${record.title}`, data: { detail: `${field === 'passportExpiry' ? 'Passport' : 'Visa'} expires on ${new Date(expiry).toISOString().slice(0, 10)}`, status: 'Unread' } });
      }
    }
    const documents = await this.db.vaultDocument.findMany({ where: { tenantId, deletedAt: null, expiresAt: { lte: new Date(Date.now() + 30 * 86400000) } }, select: { id: true, name: true, tenantId: true, studentId: true, leadId: true, expiresAt: true } });
    for (const document of documents) {
      const folder = await this.db.crmRecord.findFirst({ where: { id: document.studentId ?? document.leadId ?? '', tenantId: document.tenantId }, select: { branch: true, ownerId: true } });
      if (folder && allows(document.tenantId, folder.ownerId, 'expiries')) await this.once({ ...folder, tenantId: document.tenantId, type: 'notification', identity: `doc:${document.id}:${document.expiresAt?.toISOString()}`, title: `Expiry · ${document.name}`, data: { detail: `Document expires on ${document.expiresAt?.toISOString().slice(0, 10)}`, status: 'Unread' } });
    }
  }

  private async bookingReminders(record: CrmRecord, email: string, due: number) {
    const data = values(record);
    const left = due - Date.now();
    const offsets = [
      { enabled: data.bookingRemindDay === true, hours: 24, window: 2 * 60 },
      { enabled: data.bookingRemindHour === true, hours: 1, window: 20 },
    ];
    for (const { enabled, hours, window } of offsets) {
      if (!enabled || !Number.isFinite(left) || left <= (hours * 60 - window) * 60_000 || left > hours * 3_600_000) continue;
      if (data.bookingRemindEmail !== false) await this.deliverBookingReminder(record, due, hours, 'email', async () => {
        const date = new Intl.DateTimeFormat('en-IN', { timeZone: String(data.bookingTimeZone || 'UTC'), dateStyle: 'full', timeStyle: 'long' }).format(due);
        const location = String(data.googleMeetUrl || data.location || data.meetingMode || '');
        await deliverEmail({ to: email, subject: `Reminder: ${String(data.bookingTypeName || 'Appointment')}`, text: [`Your appointment is scheduled for ${date}.`, location, `Manage your booking\n${bookingManageLink(record.id)}`].filter(Boolean).join('\n') }, await this.integrations.resolve(record.tenantId, 'email'));
      });
      const { bookingWhatsappPhone, bookingWhatsappTemplate, bookingWhatsappLanguage } = data;
      if (typeof bookingWhatsappPhone === 'string' && phonePattern.test(bookingWhatsappPhone) &&
          typeof bookingWhatsappTemplate === 'string' && bookingWhatsappTemplate && typeof bookingWhatsappLanguage === 'string') {
        await this.deliverBookingReminder(record, due, hours, 'WhatsApp', () =>
          sendWhatsAppTemplate(this.providers, record.tenantId, bookingWhatsappPhone, bookingWhatsappTemplate, bookingWhatsappLanguage));
      }
    }
  }

  private async deliverBookingReminder(record: CrmRecord, due: number, hours: number, channel: string, send: () => Promise<unknown>) {
    const identity = `booking-reminder:${record.id}:${due}:${hours}:${channel}`;
    const key = { tenantId: record.tenantId, type: 'booking-reminder-delivery', identity };
    const current = await this.db.crmRecord.findFirst({ where: { id: record.id, updatedAt: record.updatedAt, data: hasStatus('Scheduled') }, select: { id: true } });
    if (!current) return;
    const delivery = await this.db.crmRecord.createMany({ data: [{ ...key, ownerId: record.ownerId, branch: record.branch, title: 'Appointment reminder', data: { status: 'Processing', appointmentId: record.id, channel } }], skipDuplicates: true });
    if (!delivery.count) return;
    let status = 'Sent';
    try { await send(); }
    catch {
      status = 'Needs review';
      await this.once({ tenantId: record.tenantId, branch: record.branch, ownerId: record.ownerId, type: 'notification', identity,
        title: 'Appointment reminder needs review', data: { detail: `Check ${channel} delivery before contacting the guest.`, status: 'Unread' } });
    }
    await this.db.crmRecord.update({ where: { tenantId_type_identity: key }, data: { data: { status, appointmentId: record.id, channel } } });
  }

  private async reports() {
    const schedules = await this.db.crmRecord.findMany({ where: { type: 'scheduled-report', data: hasStatus('Active') } });
    for (const schedule of schedules) {
      const data = values(schedule);
      const due = dueDate(data.due);
      const cadence = String(data.recurrence || '');
      if (!Number.isFinite(due) || due > Date.now() || !['Daily', 'Weekly', 'Monthly'].includes(cadence) || typeof data.email !== 'string') continue;
      const start = new Date(due);
      if (cadence === 'Monthly') start.setUTCMonth(start.getUTCMonth() - 1);
      else start.setUTCDate(start.getUTCDate() - (cadence === 'Weekly' ? 7 : 1));
      const where = { tenantId: schedule.tenantId, ...(schedule.branch ? { branch: schedule.branch } : {}), createdAt: { gte: start, lte: new Date(due) } };
      const [leads, applications, students, visas] = await this.db.$transaction([
        this.db.crmRecord.count({ where: { ...where, type: 'leads' } }), this.db.crmRecord.count({ where: { ...where, type: 'applications' } }), this.db.crmRecord.count({ where: { ...where, type: 'student' } }), this.db.crmRecord.count({ where: { ...where, type: 'visa-tracker', data: hasStatus('Approved') } }),
      ]);
      // Claim the period before asking the provider to send, so concurrent workers never double-send it.
      const next = nextDate(Math.max(due, Date.now()), cadence);
      const claimed = await this.db.crmRecord.updateMany({ where: { id: schedule.id, updatedAt: schedule.updatedAt }, data: { data: { ...data, due: next.toISOString(), delivery: 'Processing' } } });
      if (!claimed.count) continue;
      const content = `Admissions report\n${start.toISOString().slice(0, 10)} to ${new Date(due).toISOString().slice(0, 10)}\n\nNew leads: ${leads}\nNew students: ${students}\nNew applications: ${applications}\nApproved visa cases created in this period: ${visas}`;
      let status = 'Sent';
      try { await deliverEmail({ to: data.email, subject: schedule.title, text: content }, await this.integrations.resolve(schedule.tenantId, 'email')); }
      catch { status = 'Delivery not confirmed'; }
      await this.db.crmRecord.updateMany({ where: { id: schedule.id, AND: [{ data: { path: ['due'], equals: next.toISOString() } }, { data: { path: ['delivery'], equals: 'Processing' } }] }, data: { data: { ...data, due: next.toISOString(), delivery: status } } });
      await this.once({ tenantId: schedule.tenantId, branch: schedule.branch, ownerId: schedule.ownerId, type: 'notification', identity: `report:${schedule.id}:${due}`, title: schedule.title, data: { detail: status, status: 'Unread' } });
    }
  }

  private async once(input: Prisma.CrmRecordCreateInput | Prisma.CrmRecordUncheckedCreateInput) {
    try { const record = await this.db.crmRecord.create({ data: input }); this.events.changed(record.tenantId); }
    catch (error) { if (!duplicate(error)) throw error; }
  }
}

@Controller('api/voice')
@UseGuards(AuthGuard, StaffGuard)
export class VoiceController {
  constructor(private readonly workflows: Workflows, private readonly integrations: IntegrationConfig) {}
  @Get('status') async status(@CurrentUser() user: SessionUser) {
    requireArea(user, 'voice');
    const config = await this.integrations.calling(user.tenantId);
    return { queueEnabled: this.workflows.enabled(), provider: voiceProvider(config), aiVoiceEnabled: aiVoiceAvailable(config) };
  }
  @Post('queue/:id') queue(@CurrentUser() user: SessionUser, @Param('id') id: string) { requireArea(user, 'voice'); return this.workflows.queueLead(user, id); }
}
