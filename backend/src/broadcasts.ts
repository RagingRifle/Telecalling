import { BadRequestException, ConflictException, Controller, ForbiddenException, HttpCode, Injectable, NotFoundException, Param, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import type { CrmRecord, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { requireArea } from './access-policy.js';
import { deliverEmail } from './email-delivery.js';
import { sendWhatsAppTemplate } from './whatsapp-template.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { ProviderSettings } from './provider-settings.js';
import { recordScope } from './records.service.js';
import { phonePattern } from './voice-provider.js';
import { WorkspaceEvents } from './workspace-events.js';

const format = z.object({
  channel: z.enum(['Email', 'WhatsApp']),
  audience: z.enum(['Opted-in students', 'Opted-in leads']),
  subject: z.string().trim().max(200).optional(),
  message: z.string().trim().max(6000).optional(),
  templateName: z.string().optional(),
  templateLanguage: z.string().optional(),
  due: z.string().optional(),
}).superRefine((input, ctx) => {
  if (input.channel === 'Email' && (!input.subject || !input.message)) ctx.addIssue({ code: 'custom', message: 'Enter an email subject and message' });
  if (input.channel === 'WhatsApp' && (!/^[a-z0-9_]{1,100}$/.test(input.templateName || '') || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(input.templateLanguage || ''))) ctx.addIssue({ code: 'custom', message: 'Enter an approved WhatsApp template name and language code' });
  if (input.due && !Number.isFinite(new Date(input.due).getTime())) ctx.addIssue({ code: 'custom', message: 'Choose a valid delivery time' });
});
const deliveryType = 'broadcast-delivery';
const payload = (row: { data: unknown }) => row.data as Prisma.InputJsonObject;
const field = (key: string, equals: string | boolean) => ({ data: { path: [key], equals } });

@Injectable()
export class Broadcasts {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly settings: ProviderSettings, private readonly events: WorkspaceEvents) {}

  async queue(user: SessionUser, id: string) {
    requireArea(user, 'communications');
    if (!['ADMIN', 'MANAGER'].includes(user.role)) throw new ForbiddenException();
    if (!process.env.REDIS_URL) throw new ServiceUnavailableException('Configure the workspace worker before queuing a broadcast');
    const scope = recordScope(user);
    const broadcast = await this.db.crmRecord.findFirst({ where: { id, AND: [scope, { type: 'broadcast' }] } });
    if (!broadcast) throw new NotFoundException('Broadcast not found');
    if (payload(broadcast).status !== 'Ready for review') throw new ConflictException('Only a broadcast ready for review can be queued');
    const parsed = format.safeParse(payload(broadcast));
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message || 'Complete the broadcast settings');
    const input = parsed.data;
    if (input.channel === 'WhatsApp') await this.settings.sender(user.tenantId);
    const consentKey = input.channel === 'Email' ? 'emailOptIn' : 'whatsappOptIn';
    const addressKey = input.channel === 'Email' ? 'email' : 'phone';
    const type = input.audience === 'Opted-in students' ? 'student' : 'leads';
    const items = await this.db.crmRecord.findMany({ where: { AND: [scope, { type }, field(consentKey, true)] }, orderBy: { id: 'asc' }, select: { id: true, title: true, branch: true, ownerId: true, data: true } });
    const recipients = new Map<string, typeof items[number]>();
    for (const item of items) {
      const data = payload(item);
      if (data.archived === true || ['Lost', 'Archived', 'Converted'].includes(String(data.status ?? data.stage))) continue;
      const address = String(data[addressKey] || '').trim().toLowerCase();
      if (input.channel === 'Email' ? !z.email().safeParse(address).success : !phonePattern.test(address)) continue;
      recipients.set(address, item);
    }
    if (!recipients.size) throw new BadRequestException('The selected audience has no opted-in recipients with a valid address');
    const due = input.due ? new Date(input.due).toISOString() : new Date().toISOString();
    const jobs = [...recipients].map(([address, item]) => ({
      tenantId: user.tenantId, type: deliveryType, title: item.title, ownerId: item.ownerId, branch: item.branch,
      identity: `${id}:${createHash('sha256').update(address).digest('hex')}`,
      data: { status: 'Queued', broadcastId: id, contactId: item.id, address, due, consentKey, addressKey },
    }));
    await this.db.$transaction(async tx => {
      const claimed = await tx.crmRecord.updateMany({ where: { id, updatedAt: broadcast.updatedAt, ...field('status', 'Ready for review') }, data: { data: { ...payload(broadcast), due, status: 'Queued', recipients: recipients.size, delivery: `Queued for ${recipients.size} recipients`, dispatchedBy: user.id } } });
      if (!claimed.count) throw new ConflictException('This broadcast has already changed');
      for (let start = 0; start < jobs.length; start += 500) await tx.crmRecord.createMany({ data: jobs.slice(start, start + 500) });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'queue', resource: 'broadcast', resourceId: id } });
    });
    this.events.changed(user.tenantId);
    return { recipients: recipients.size };
  }

  async sweep() {
    const jobs = await this.db.crmRecord.findMany({ where: { type: deliveryType, OR: [
      { AND: [field('status', 'Queued'), { data: { path: ['due'], lte: new Date().toISOString() } }] },
      { ...field('status', 'Processing'), updatedAt: { lt: new Date(Date.now() - 15 * 60_000) } },
    ] }, orderBy: { id: 'asc' }, take: 8 });
    await Promise.all(jobs.map(job => this.deliver(job)));
  }

  private async deliver(job: CrmRecord) {
    const item = payload(job);
    const broadcast = await this.db.crmRecord.findFirst({ where: { id: String(item.broadcastId), tenantId: job.tenantId, type: 'broadcast' } });
    if (!broadcast) return;
    let status = 'Needs review';
    if (item.status === 'Queued') {
      const claimed = await this.db.crmRecord.updateMany({ where: { id: job.id, ...field('status', 'Queued') }, data: { data: { ...item, status: 'Processing' } } });
      if (!claimed.count) return;
      const contact = await this.db.crmRecord.findFirst({ where: { id: String(item.contactId), tenantId: job.tenantId, type: { in: ['leads', 'student'] } } });
      const current = contact ? payload(contact) : {};
      const activeContact = current.archived !== true && !['Lost', 'Archived', 'Converted'].includes(String(current.status ?? current.stage));
      status = 'Skipped';
      if (current[String(item.consentKey)] === true && activeContact && String(current[String(item.addressKey)] || '').trim().toLowerCase() === item.address) {
        try {
          const input = format.parse(payload(broadcast));
          await this.send(broadcast, input, String(item.address));
          status = 'Sent';
        } catch { status = 'Needs review'; }
      }
    }
    await this.db.$transaction(async tx => {
      const updated = await tx.crmRecord.updateMany({ where: { id: job.id, ...field('status', 'Processing') }, data: { data: { ...item, status } } });
      if (!updated.count || status !== 'Sent') return;
      const broadcastData = payload(broadcast);
      const contactField = broadcastData.audience === 'Opted-in students' ? 'studentId' : 'leadId';
      await tx.crmRecord.create({ data: { tenantId: job.tenantId, branch: job.branch, ownerId: job.ownerId, type: 'communications', title: job.title, data: {
        [contactField]: String(item.contactId), broadcastId: broadcast.id, channel: String(broadcastData.channel).toLowerCase(), recipient: String(item.address), status: 'Sent', direction: 'outbound', subject: String(broadcastData.subject || ''), message: String(broadcastData.channel === 'WhatsApp' ? `WhatsApp template: ${broadcastData.templateName}` : broadcastData.message || ''),
      } } });
    });
    await this.finish(broadcast);
  }

  private async send(broadcast: CrmRecord, input: z.infer<typeof format>, to: string) {
    if (input.channel === 'Email') {
      await deliverEmail({ to, subject: input.subject!, text: input.message! }, await this.config.resolve(broadcast.tenantId, 'email'));
      return;
    }
    await sendWhatsAppTemplate(this.settings, broadcast.tenantId, to, input.templateName!, input.templateLanguage!);
  }

  private async finish(broadcast: CrmRecord) {
    const where = { tenantId: broadcast.tenantId, type: deliveryType };
    const matches = field('broadcastId', broadcast.id);
    if (await this.db.crmRecord.count({ where: { ...where, AND: [matches, { OR: [field('status', 'Queued'), field('status', 'Processing')] }] } })) return;
    const count = (status: string) => this.db.crmRecord.count({ where: { ...where, AND: [matches, field('status', status)] } });
    const [sent, uncertain, skipped] = await Promise.all(['Sent', 'Needs review', 'Skipped'].map(count));
    const completed = await this.db.crmRecord.updateMany({ where: { id: broadcast.id, ...field('status', 'Queued') }, data: { data: { ...payload(broadcast), status: uncertain ? 'Needs review' : 'Sent', delivery: `${sent} sent · ${uncertain} unconfirmed · ${skipped} skipped` } } });
    if (completed.count) this.events.changed(broadcast.tenantId);
  }
}

@Controller('api/broadcasts')
@UseGuards(AuthGuard, StaffGuard)
export class BroadcastController {
  constructor(private readonly broadcasts: Broadcasts) {}
  @Post(':id/queue') @HttpCode(202)
  queue(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.broadcasts.queue(user, id); }
}
