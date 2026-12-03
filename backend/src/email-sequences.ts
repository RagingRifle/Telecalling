import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post, Put, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import type { CrmRecord, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { allowedArea, requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { deliverEmail, hasEmailSender } from './email-delivery.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const sequenceType = 'email-sequence';
const enrollmentType = 'email-sequence-enrollment';
const minutes = 60_000;
const step = z.object({ subject: z.string().trim().min(1).max(200), message: z.string().trim().min(1).max(6000), delayMinutes: z.number().int().min(0).max(43_200) });
const steps = z.array(step).min(1).max(10);
const sequence = z.object({ status: z.enum(['Draft', 'Active', 'Paused']), steps });
const input = sequence.extend({ name: z.string().trim().min(1).max(120) });
const revision = input.extend({ version: z.iso.datetime() });
const enrollInput = z.object({ recordIds: z.array(z.string().min(1).max(80)).min(1).max(50) });
const jobInput = z.object({
  sequenceId: z.string(), recordId: z.string(), recordType: z.enum(['leads', 'student']), actorId: z.string(),
  position: z.number().int().min(0), sent: z.number().int().min(0), steps, due: z.iso.datetime(), address: z.email(),
  status: z.enum(['Queued', 'Processing', 'Completed', 'Cancelled', 'Skipped', 'Needs review']),
});
type Job = z.infer<typeof jobInput>;
const field = (key: string, equals: string) => ({ data: { path: [key], equals } });

function emailOf(raw: Prisma.JsonValue) {
  const data = raw as Prisma.JsonObject;
  if (data.emailOptIn !== true || data.archived === true || ['Archived', 'Lost', 'Converted'].includes(String(data.status || data.stage))) return;
  return z.email().max(254).safeParse(String(data.email || '').trim().toLowerCase()).data;
}

const summary = (row: CrmRecord) => ({ id: row.id, name: row.title, version: row.updatedAt.toISOString(), ...sequence.parse(row.data) });
const enrollment = (row: CrmRecord) => {
  const job = jobInput.parse(row.data);
  return { id: row.id, name: row.title, sent: job.sent, status: job.status, total: job.steps.length, due: job.status === 'Queued' ? job.due : undefined };
};

@Injectable()
export class EmailSequences {
  constructor(private readonly db: PrismaService, private readonly integrations: IntegrationConfig, private readonly events: WorkspaceEvents) {}

  private scope(user: SessionUser): Prisma.CrmRecordWhereInput {
    requireArea(user, 'communications');
    if (!['ADMIN', 'MANAGER'].includes(user.role)) throw new ForbiddenException();
    return { tenantId: user.tenantId, type: sequenceType, ...(user.role === 'MANAGER' ? { ownerId: user.id } : {}) };
  }

  private async lookup(user: SessionUser, id: string, tx: Prisma.TransactionClient = this.db) {
    const definition = await tx.crmRecord.findFirst({ where: { ...this.scope(user), id } });
    if (!definition) throw new NotFoundException('Email sequence not found');
    return definition;
  }

  async list(user: SessionUser) {
    return (await this.db.crmRecord.findMany({ where: this.scope(user), orderBy: { updatedAt: 'desc' } })).map(summary);
  }

  async save(user: SessionUser, { name, ...next }: z.infer<typeof input>, id?: string, version?: string) {
    this.scope(user);
    const row = await this.db.$transaction(async tx => {
      const previous = id ? await this.lookup(user, id, tx) : undefined;
      if (previous && previous.updatedAt.toISOString() !== version) throw new ConflictException('Reload the sequence before saving');
      const values = { title: name, data: next };
      const saved = previous
        ? await tx.crmRecord.update({ where: { id: previous.id, updatedAt: previous.updatedAt }, data: values })
        : await tx.crmRecord.create({ data: { tenantId: user.tenantId, type: sequenceType, ownerId: user.id, branch: user.branch, ...values } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: sequenceType, resourceId: saved.id, action: previous ? 'update' : 'create' } });
      return saved;
    }).catch(error => {
      if (error?.code === 'P2025') throw new ConflictException('Reload the sequence before saving');
      throw error;
    });
    return summary(row);
  }

  async listEnrollments(user: SessionUser, id: string) {
    await this.lookup(user, id);
    const rows = await this.db.crmRecord.findMany({ where: { tenantId: user.tenantId, type: enrollmentType, ...field('sequenceId', id), ...(user.role === 'MANAGER' ? { ownerId: user.id } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 });
    return rows.map(enrollment);
  }

  async enroll(user: SessionUser, id: string, ids: string[]) {
    const row = await this.lookup(user, id);
    if (!process.env.REDIS_URL) throw new ServiceUnavailableException('Configure Redis to send email sequences');
    if (!hasEmailSender(await this.integrations.resolve(user.tenantId, 'email'))) throw new BadRequestException('Connect an email sender in Settings first');
    const definition = sequence.parse(row.data);
    if (definition.status !== 'Active') throw new ConflictException('Activate this sequence before enrolling recipients');
    const contacts = await this.db.crmRecord.findMany({ where: { AND: [recordScope(user), { id: { in: [...new Set(ids)] }, type: { in: ['leads', 'student'] } }] } });
    if (contacts.length !== new Set(ids).size) throw new BadRequestException('Select leads or students you can access');
    const jobs: Prisma.CrmRecordCreateManyInput[] = [];
    const due = new Date(Date.now() + definition.steps[0].delayMinutes * minutes).toISOString();
    for (const contact of contacts) {
      const address = emailOf(contact.data);
      if (!address) throw new BadRequestException('Select recipients with an email address and email opt-in');
      jobs.push({ type: enrollmentType, tenantId: user.tenantId, title: contact.title, branch: contact.branch, ownerId: user.id,
        identity: id + ':' + createHash('sha256').update(address).digest('hex'),
        data: { sequenceId: id, recordId: contact.id, recordType: contact.type, actorId: user.id, sent: 0, position: 0, address, due, steps: definition.steps, status: 'Queued' } });
    }
    const result = await this.db.$transaction(async tx => {
      const fresh = await this.lookup(user, id, tx);
      if (fresh.updatedAt.valueOf() !== row.updatedAt.valueOf()) throw new ConflictException('The sequence changed. Review it before enrolling');
      const created = await tx.crmRecord.createMany({ data: jobs, skipDuplicates: true });
      if (created.count) await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: sequenceType, resourceId: id, action: 'enroll recipients', detail: String(created.count) } });
      return created.count;
    });
    this.events.changed(user.tenantId);
    return { enrolled: result, requested: contacts.length };
  }

  async cancel(user: SessionUser, id: string, enrollmentId: string) {
    await this.lookup(user, id);
    const row = await this.db.crmRecord.findFirst({ where: { id: enrollmentId, tenantId: user.tenantId, type: enrollmentType, ...field('sequenceId', id), ...(user.role === 'MANAGER' ? { ownerId: user.id } : {}) } });
    if (!row) throw new NotFoundException('Enrollment not found');
    const updated = await this.db.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt, ...field('status', 'Queued') }, data: { data: { ...jobInput.parse(row.data), status: 'Cancelled' } } });
    if (!updated.count) throw new ConflictException('Only a queued enrollment can be cancelled');
    this.events.changed(user.tenantId);
  }

  async sweep() {
    const expired = await this.db.crmRecord.findMany({ where: { type: enrollmentType, ...field('status', 'Processing'), updatedAt: { lt: new Date(Date.now() - 15 * minutes) } }, take: 15 });
    for (const row of expired) {
      const parsed = jobInput.safeParse(row.data);
      if (parsed.success) await this.finish(row, parsed.data, 'Needs review');
    }
    const active = await this.db.crmRecord.findMany({ where: { type: sequenceType, ...field('status', 'Active') }, select: { id: true } });
    const now = new Date().toISOString();
    for (let index = 0; index < active.length; index += 100) {
      const pending = await this.db.crmRecord.findMany({
        where: { type: enrollmentType, AND: [field('status', 'Queued'), { data: { path: ['due'], lte: now } }],
          OR: active.slice(index, index + 100).map(plan => field('sequenceId', plan.id)) },
        orderBy: { updatedAt: 'asc' }, take: 8,
      });
      await Promise.all(pending.map(row => this.send(row)));
    }
  }

  private async send(row: CrmRecord) {
    const parsed = jobInput.safeParse(row.data);
    if (!parsed.success) return;
    const job = parsed.data;
    const message = job.steps[job.position];
    if (!message) return;
    const plan = await this.db.crmRecord.findFirst({ where: { tenantId: row.tenantId, id: job.sequenceId, type: sequenceType, ...field('status', 'Active') }, select: { id: true } });
    if (!plan) return;
    const current = await this.db.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt, ...field('status', 'Queued') }, data: { data: { ...job, status: 'Processing' } } });
    if (!current.count) return;
    const actor = await this.db.user.findFirst({ where: { id: job.actorId, tenantId: row.tenantId, isActive: true, role: { in: ['ADMIN', 'MANAGER'] } }, select: { id: true, tenantId: true, name: true, email: true, role: true, branch: true, department: true, accessRestrictions: true, sessionVersion: true } });
    const staff = actor && { ...actor, company: '', mfaEnabled: false };
    if (!staff || !allowedArea(staff, 'communications')) return this.finish(row, job, 'Skipped');
    const contact = await this.db.crmRecord.findFirst({ where: { AND: [recordScope(staff), { id: job.recordId, type: job.recordType }] } });
    if (!contact || emailOf(contact.data) !== job.address) return this.finish(row, job, 'Skipped');
    try {
      await deliverEmail({ to: job.address, subject: message.subject, text: message.message }, await this.integrations.resolve(row.tenantId, 'email'));
    } catch {
      return this.finish(row, job, 'Needs review');
    }
    const next = job.steps[job.position + 1];
    await this.db.$transaction(async tx => {
      const updated = await tx.crmRecord.updateMany({ where: { id: row.id, ...field('status', 'Processing') }, data: { data: {
        ...job, sent: job.sent + 1, position: job.position + 1, status: next ? 'Queued' : 'Completed',
        due: next ? new Date(Date.now() + next.delayMinutes * minutes).toISOString() : job.due,
      } } });
      if (!updated.count) return;
      await tx.crmRecord.create({ data: { tenantId: contact.tenantId, branch: contact.branch, ownerId: contact.ownerId, type: 'communications', title: message.subject, data: {
        [job.recordType === 'leads' ? 'leadId' : 'studentId']: contact.id, sequenceId: job.sequenceId, subject: message.subject, message: message.message,
        status: 'Sent', direction: 'outbound', channel: 'email', recipient: job.address,
      } } });
    });
    this.events.changed(row.tenantId);
  }

  private async finish(row: CrmRecord, job: Job, status: Job['status']) {
    const updated = await this.db.crmRecord.updateMany({ where: { id: row.id, ...field('status', 'Processing') }, data: { data: { ...job, status } } });
    if (updated.count) this.events.changed(row.tenantId);
  }
}

@Controller('api/email-sequences') @UseGuards(AuthGuard, StaffGuard)
export class EmailSequencesController {
  constructor(private readonly service: EmailSequences) {}
  @Get() list(@CurrentUser() user: SessionUser) { return this.service.list(user); }
  @Post() create(@CurrentUser() user: SessionUser, @Body({ schema: input }) data: z.infer<typeof input>) { return this.service.save(user, data); }
  @Put(':id') update(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: revision }) { version, ...data }: z.infer<typeof revision>) {
    return this.service.save(user, data, id, version);
  }
  @Get(':id/enrollments') enrollments(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.service.listEnrollments(user, id); }
  @Post(':id/enrollments') enroll(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: enrollInput }) data: z.infer<typeof enrollInput>) {
    return this.service.enroll(user, id, data.recordIds);
  }
  @Post(':id/enrollments/:enrollmentId/cancel') @HttpCode(204) cancel(@CurrentUser() user: SessionUser, @Param('id') id: string, @Param('enrollmentId') enrollmentId: string) {
    return this.service.cancel(user, id, enrollmentId);
  }
}
