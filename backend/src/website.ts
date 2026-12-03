import { Body, Controller, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { requireArea } from './access-policy.js';
import { InboundService } from './integrations.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';
import { values } from './workflows.js';

const options = z.object({ leadForm: z.boolean(), chat: z.boolean(), ownerId: z.string().max(100).optional() });
const phone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const name = z.string().trim().min(1).max(150);
const lead = z.object({ id: z.uuid(), name, email: z.email().max(254).optional(), phone: phone.optional(), country: z.string().trim().max(100).optional(), course: z.string().trim().max(200).optional(), consent: z.boolean().default(false) }).refine(input => input.email || input.phone, { message: 'Enter an email address or phone number' });
const access = z.object({ access: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const message = z.string().trim().min(1).max(3000);
const chatStart = z.object({ name, message });
const chatMessage = access.extend({ message });
const reply = z.object({ threadId: z.string().min(1).max(100), message });
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const websiteChannel = { data: { path: ['channel'], equals: 'website' } };
const sessionDuration = 7 * 86_400_000;

@Injectable()
export class WebsiteService {
  constructor(private readonly db: PrismaService, private readonly inbound: InboundService, private readonly events: WorkspaceEvents) {}

  private settings(tenantId: string) {
    return this.db.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId, type: 'website-settings', identity: 'settings' } } });
  }

  async configuration(user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const row = await this.settings(user.tenantId);
    return row ? { key: row.id, ...values(row) } : { key: '', leadForm: false, chat: false };
  }

  async configure(user: SessionUser, settings: z.infer<typeof options>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const owner = settings.ownerId
      ? await this.db.user.findFirst({ where: { id: settings.ownerId, tenantId: user.tenantId, isActive: true, role: { in: ['ADMIN', 'MANAGER', 'CALLER'] } } })
      : null;
    if (settings.ownerId && !owner) throw new NotFoundException('Choose an active admissions staff member');
    const data = { chat: settings.chat, leadForm: settings.leadForm, ownerId: owner?.id || '' };
    const key = { tenantId: user.tenantId, type: 'website-settings', identity: 'settings' };
    return this.db.$transaction(async tx => {
      const settings = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Website intake', data }, update: { data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'configure', resource: 'website', resourceId: settings.id } });
      return { key: settings.id, ...data };
    });
  }

  private async publicSettings(key: string, feature?: 'chat' | 'leadForm') {
    const row = await this.db.crmRecord.findFirst({ where: { id: key, type: 'website-settings', identity: 'settings' } });
    if (!row || (feature && values(row)[feature] !== true)) throw new NotFoundException('This website service is unavailable');
    return row;
  }

  async info(key: string) {
    const row = await this.publicSettings(key);
    const config = values(row);
    const tenant = await this.db.tenant.findUnique({ where: { id: row.tenantId }, select: { name: true } });
    return { company: tenant?.name || 'Admissions', leadForm: config.leadForm === true, chat: config.chat === true };
  }

  async capture(key: string, input: z.infer<typeof lead>) {
    const settings = await this.publicSettings(key, 'leadForm');
    await this.inbound.lead(settings.tenantId, { ...input, id: `web:${input.id}`, source: 'Website' }, String(values(settings).ownerId || ''));
    return { accepted: true };
  }

  async start(key: string, input: z.infer<typeof chatStart>) {
    const settings = await this.publicSettings(key, 'chat');
    const tenantId = settings.tenantId;
    const owner = await this.inbound.owner(tenantId, String(values(settings).ownerId || ''));
    const access = randomBytes(32).toString('base64url');
    await this.db.$transaction(async tx => {
      const thread = await tx.crmRecord.create({ data: { tenantId, type: 'website-thread', title: input.name, identity: hash(access), ownerId: owner?.id, branch: owner?.branch || '', data: {} } });
      await this.receive(tx, thread, input.message);
    });
    this.events.changed(tenantId);
    return { access };
  }

  private async thread(key: string, access: string) {
    const settings = await this.publicSettings(key, 'chat');
    const thread = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: settings.tenantId, type: 'website-thread', identity: hash(access) } } });
    if (!thread || thread.createdAt.getTime() + sessionDuration <= Date.now()) throw new NotFoundException('This conversation has expired');
    return thread;
  }

  async messages(key: string, access: string) {
    const thread = await this.thread(key, access);
    const rows = await this.db.crmRecord.findMany({
      where: { tenantId: thread.tenantId, type: 'communications', AND: [websiteChannel, { data: { path: ['recipient'], equals: thread.id } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100,
    });
    return rows.reverse().map(row => ({ id: row.id, createdAt: row.createdAt, message: values(row).message, direction: values(row).direction }));
  }

  async post(key: string, access: string, message: string) {
    const thread = await this.thread(key, access);
    await this.db.$transaction(tx => this.receive(tx, thread, message));
    this.events.changed(thread.tenantId);
    return { sent: true };
  }

  private async receive(tx: Prisma.TransactionClient, thread: { id: string; title: string; tenantId: string; ownerId: string | null; branch: string }, message: string) {
    const base = { tenantId: thread.tenantId, ownerId: thread.ownerId, branch: thread.branch, type: 'communications', title: thread.title };
    const data = { channel: 'website', recipient: thread.id };
    const incoming = await tx.crmRecord.create({ data: { ...base, data: { ...data, direction: 'inbound', message, status: 'Received' } } });
    await tx.auditEvent.create({ data: { tenantId: thread.tenantId, action: 'receive', resource: 'website', resourceId: incoming.id } });
    const rules = await tx.crmRecord.findMany({ where: { tenantId: thread.tenantId, type: 'auto-reply', branch: { in: [thread.branch, ''] }, AND: [{ data: { path: ['channel'], equals: 'Website' } }, { data: { path: ['status'], equals: 'Active' } }] }, orderBy: { id: 'asc' } });
    const match = rules.find(rule => {
      const ruleData = values(rule);
      return typeof ruleData.message === 'string' && ruleData.message.trim() && message.toLowerCase().includes(String(ruleData.keyword || '').trim().toLowerCase());
    });
    if (match) await tx.crmRecord.createMany({ data: [{ ...base, identity: `website-reply:${thread.id}:${match.id}`, data: { ...data, direction: 'outbound', message: String(values(match).message).slice(0, 3000), status: 'Sent' } }], skipDuplicates: true });
  }

  async reply(user: SessionUser, input: z.infer<typeof reply>) {
    requireArea(user, 'communications');
    const config = await this.settings(user.tenantId);
    if (!config || values(config).chat !== true) throw new NotFoundException('Website chat is disabled');
    const recipient = await this.db.crmRecord.findFirst({ where: { id: input.threadId, tenantId: user.tenantId, type: 'website-thread', createdAt: { gt: new Date(Date.now() - sessionDuration) } } });
    if (!recipient) throw new NotFoundException('Conversation not found');
    if (!await this.db.crmRecord.findFirst({ where: { AND: [recordScope(user), websiteChannel, { type: 'communications', data: { path: ['recipient'], equals: recipient.id } }] }, select: { id: true } })) throw new NotFoundException('Conversation not found');
    const record = await this.db.$transaction(async tx => {
      const row = await tx.crmRecord.create({ data: { tenantId: user.tenantId, ownerId: recipient.ownerId, branch: recipient.branch, title: recipient.title, type: 'communications', data: { channel: 'website', recipient: recipient.id, direction: 'outbound', message: input.message, status: 'Sent', owner: user.name } } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'send', resource: 'website', resourceId: row.id } });
      return row;
    });
    this.events.changed(user.tenantId);
    return record;
  }
}

@Controller('public/website/:key')
export class PublicWebsiteController {
  constructor(private readonly website: WebsiteService) {}

  @Get() info(@Param('key') key: string) { return this.website.info(key); }
  @Post('lead') @HttpCode(202)
  lead(@Param('key') key: string, @Body({ schema: lead }) input: z.infer<typeof lead>) { return this.website.capture(key, input); }
  @Post('chat/start')
  start(@Param('key') key: string, @Body({ schema: chatStart }) input: z.infer<typeof chatStart>) { return this.website.start(key, input); }
  @Post('chat/history') @HttpCode(200)
  history(@Param('key') key: string, @Body({ schema: access }) input: z.infer<typeof access>) { return this.website.messages(key, input.access); }
  @Post('chat/messages')
  post(@Param('key') key: string, @Body({ schema: chatMessage }) input: z.infer<typeof chatMessage>) { return this.website.post(key, input.access, input.message); }
}

@Controller('api/website')
@UseGuards(AuthGuard, StaffGuard)
export class WebsiteController {
  constructor(private readonly website: WebsiteService) {}

  @Get() settings(@CurrentUser() user: SessionUser) { return this.website.configuration(user); }
  @Put() configure(@CurrentUser() user: SessionUser, @Body({ schema: options }) input: z.infer<typeof options>) { return this.website.configure(user, input); }
  @Post('reply')
  reply(@CurrentUser() user: SessionUser, @Body({ schema: reply }) input: z.infer<typeof reply>) { return this.website.reply(user, input); }
}
