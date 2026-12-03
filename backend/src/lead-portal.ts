import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Injectable, NotFoundException, Param, Post, Put, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { allowedArea, requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { deliverEmail } from './email-delivery.js';
import { IntegrationConfig } from './integration-config.js';
import { invitationDigest, invitationProof, invitationUrl, matchesInvitation, newInvitationToken } from './invitation-link.js';
import { PrismaService } from './prisma.service.js';
import { ProviderSettings } from './provider-settings.js';
import { recordScope } from './records.service.js';
import { defaultLeadStages } from './sales-pipelines.js';
import { bookingBrand } from './workspace-settings.js';
import { lockPortal } from './portal-lock.js';
import { documentUpload, VaultService, type Upload } from './vault.js';
import { sendWhatsAppTemplate } from './whatsapp-template.js';

const day = 86_400_000;
const stage = z.object({ name: z.string().trim().min(1).max(120), label: z.string().trim().min(1).max(120), visible: z.boolean() });
const portalSettings = z.object({
  enabled: z.boolean(), welcome: z.string().trim().max(2000), duration: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(60), z.literal(90)]),
  stages: z.array(stage).max(200).refine(rows => new Set(rows.map(row => row.name)).size === rows.length),
  documents: z.array(z.string().trim().min(1).max(100)).max(20).refine(rows => new Set(rows).size === rows.length),
  emailMessage: z.string().trim().min(1).max(2000),
  whatsappTemplate: z.string().trim().regex(/^(?:[a-z0-9_]{1,100})?$/).default(''),
  whatsappLanguage: z.string().trim().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/).default('en'),
  acceptUploads: z.boolean().default(false),
});
const defaults: z.infer<typeof portalSettings> = {
  enabled: false, welcome: 'Follow your admissions progress and review the items your counsellor has requested.', duration: 14,
  stages: [
    { name: 'New enquiry', label: 'Enquiry received', visible: true },
    { name: 'Contacted', label: 'Initial contact', visible: true },
    { name: 'Counselling', label: 'Counselling', visible: true },
    { name: 'Qualified', label: 'Ready for the next step', visible: true },
    { name: 'Converted', label: 'Application support', visible: true },
  ],
  documents: [], emailMessage: 'Open the private link to follow your admissions progress.', acceptUploads: false,
  whatsappTemplate: '', whatsappLanguage: 'en',
};
const requestLink = z.object({ email: z.boolean(), whatsapp: z.boolean().default(false), documents: portalSettings.shape.documents })
  .refine(input => !(input.email && input.whatsapp), 'Choose one delivery method');
const savedLink = z.object({ digest: z.string(), expiresAt: z.iso.datetime(), sentAt: z.iso.datetime().optional(), documents: portalSettings.shape.documents, allowUploads: z.boolean().default(false) });
const uploadInput = invitationProof.extend({ category: z.string().trim().min(1).max(100) });
const settingsKey = (tenantId: string) => ({ tenantId, type: 'lead-portal-settings', identity: 'workspace' });
const accessType = 'lead-portal-access';
const accessKey = (tenantId: string, leadId: string) => ({ tenantId, type: accessType, identity: leadId });
const portalPhone = /^\+[1-9]\d{7,14}$/;
const portalStaff = (user: SessionUser) => {
  requireArea(user, 'leads');
  if (!['ADMIN', 'MANAGER', 'CALLER'].includes(user.role)) throw new ForbiddenException();
};

@Injectable()
export class LeadPortal {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly vault: VaultService, private readonly providers: ProviderSettings) {}

  async settings(tenantId: string, tx: Prisma.TransactionClient = this.db) {
    const row = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: settingsKey(tenantId) }, select: { data: true } });
    return portalSettings.safeParse(row?.data).data || defaults;
  }

  async save(user: SessionUser, data: z.infer<typeof portalSettings>) {
    const key = settingsKey(user.tenantId);
    await this.db.$transaction(async tx => {
      await lockPortal(tx, user.tenantId);
      const row = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Customer portal settings', data }, update: { data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, resourceId: row.id, userId: user.id, resource: key.type, action: 'configure portal' } });
      if (!data.enabled) await tx.crmRecord.deleteMany({ where: { tenantId: user.tenantId, type: accessType } });
    });
    return data;
  }

  private async lead(user: SessionUser, id: string, tx: Prisma.TransactionClient = this.db) {
    portalStaff(user);
    const lead = await tx.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'leads' }] } });
    if (!lead) throw new NotFoundException('Lead not found');
    return lead;
  }

  async status(user: SessionUser, id: string) {
    await this.lead(user, id);
    const key = accessKey(user.tenantId, id);
    const [settings, row] = await Promise.all([this.settings(user.tenantId), this.db.crmRecord.findUnique({ where: { tenantId_type_identity: key } })]);
    const link = savedLink.safeParse(row?.data).data;
    return {
      enabled: settings.enabled, canEmail: allowedArea(user, 'communications'), expiresAt: link?.expiresAt, sentAt: link?.sentAt,
      canWhatsApp: Boolean(settings.whatsappTemplate) && allowedArea(user, 'communications'),
      documents: link?.documents ?? settings.documents, uploadsEnabled: settings.acceptUploads && allowedArea(user, 'documents'),
      submissions: allowedArea(user, 'documents') ? await this.vault.leadDocuments(user, id) : [],
    };
  }

  async issue(user: SessionUser, id: string, input: z.infer<typeof requestLink>) {
    if (input.email || input.whatsapp) requireArea(user, 'communications');
    const key = accessKey(user.tenantId, id);
    const token = newInvitationToken();
    const digest = invitationDigest(token);
    const link = invitationUrl('/customer-portal', id, token);
    const { lead, settings, access, address, phone } = await this.db.$transaction(async tx => {
      await lockPortal(tx, user.tenantId);
      const lead = await this.lead(user, id, tx);
      const settings = await this.settings(user.tenantId, tx);
      const data = lead.data as Prisma.JsonObject;
      if (!settings.enabled || data.archived === true) throw new BadRequestException('Enable the customer portal and use an active lead');
      const address = z.email().max(254).safeParse(data.email).data;
      if (input.email && !address) throw new BadRequestException('Add an email address to this lead before sending');
      const phone = typeof data.phone === 'string' ? data.phone.replace(/[\s().-]/g, '') : '';
      if (input.whatsapp) {
        if (!settings.whatsappTemplate) throw new BadRequestException('Configure an approved WhatsApp template in the customer portal settings');
        if (!portalPhone.test(phone) || data.whatsappOptIn !== true) throw new BadRequestException('Save a WhatsApp number with country code and record the lead’s WhatsApp consent');
      }
      const expiresAt = new Date(Date.now() + settings.duration * day).toISOString();
      const access = { digest, expiresAt, documents: input.documents, allowUploads: settings.acceptUploads && allowedArea(user, 'documents') };
      await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Customer portal access', data: access }, update: { data: access } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'leads', resourceId: id, action: 'issue portal link' } });
      return { lead, settings, access, address, phone };
    });
    let sent = false;
    if (input.whatsapp || (input.email && address)) {
      try {
        if (input.whatsapp) await sendWhatsAppTemplate(this.providers, user.tenantId, phone, settings.whatsappTemplate, settings.whatsappLanguage, link);
        else if (address) await deliverEmail({ to: address, subject: 'Your admissions portal', text: [`Hello ${lead.title},`, settings.emailMessage, link].join('\n\n') }, await this.config.resolve(user.tenantId, 'email'));
        sent = true;
        await this.db.crmRecord.updateMany({
          where: { ...key, data: { path: ['digest'], equals: digest } },
          data: { data: { ...access, sentAt: new Date().toISOString() } },
        });
      } catch {
        // The issued link is available for manual sharing when delivery fails.
      }
    }
    return { link, expiresAt: access.expiresAt, sent };
  }

  async revoke(user: SessionUser, id: string) {
    await this.db.$transaction(async tx => {
      await lockPortal(tx, user.tenantId);
      await this.lead(user, id, tx);
      await tx.crmRecord.deleteMany({ where: accessKey(user.tenantId, id) });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'leads', resourceId: id, action: 'revoke portal link' } });
    });
  }

  private async access(tx: Prisma.TransactionClient, id: string, token: string, tenantId?: string) {
    const row = await tx.crmRecord.findFirst({ where: { tenantId, type: accessType, identity: id }, select: { data: true, tenantId: true } });
    const link = savedLink.safeParse(row?.data).data;
    if (!row || !link || Date.parse(link.expiresAt) <= Date.now() || !matchesInvitation(link.digest, token)) throw new NotFoundException('This portal link is unavailable or expired');
    const [settings, lead] = await Promise.all([
      this.settings(row.tenantId, tx),
      tx.crmRecord.findFirst({ where: { id, tenantId: row.tenantId, type: 'leads' }, select: { title: true, data: true } }),
    ]);
    const data = lead?.data as Prisma.JsonObject | undefined;
    if (!lead || !settings.enabled || data?.archived === true) throw new NotFoundException('This portal link is unavailable or expired');
    return { tenantId: row.tenantId, link, settings, lead, data };
  }

  async upload(id: string, { token, category }: z.infer<typeof uploadInput>, file?: Upload) {
    const initial = await this.access(this.db, id, token);
    const canUpload = (access: typeof initial) => {
      if (!access.settings.acceptUploads || !access.link.allowUploads) throw new ForbiddenException('Uploads are disabled for this link');
      if (!access.link.documents.includes(category)) throw new BadRequestException('Choose a document requested in this portal');
    };
    canUpload(initial);
    try {
      const submitted = await this.vault.store({
        tenantId: initial.tenantId, category,
        portal: { leadId: id, prepare: async tx => {
          await lockPortal(tx, initial.tenantId);
          const active = await this.access(tx, id, token, initial.tenantId);
          canUpload(active);
          const document = await tx.vaultDocument.findFirst({
            where: { tenantId: initial.tenantId, leadId: id, category, deletedAt: null },
            select: { id: true, status: true }, orderBy: { updatedAt: 'desc' },
          });
          if (document && document.status !== 'Rejected') throw new ConflictException('This document has already been submitted');
          const studentId = active.data?.status === 'Converted' && typeof active.data.studentId === 'string' ? active.data.studentId : undefined;
          const student = studentId ? await tx.crmRecord.findFirst({ where: { id: studentId, tenantId: initial.tenantId, type: 'student', data: { path: ['leadId'], equals: id } }, select: { id: true } }) : null;
          return { studentId: student?.id, documentId: document?.id };
        } },
      }, file);
      return { category, status: submitted.status };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') throw new ConflictException('The document changed while uploading. Reload your portal.');
      throw error;
    }
  }

  async view(id: string, token: string) {
    const { tenantId, link, settings, lead, data } = await this.access(this.db, id, token);
    const uploadsEnabled = settings.acceptUploads && link.allowUploads;
    const [brand, tenant, submissions] = await Promise.all([
      bookingBrand(this.db, tenantId),
      this.db.tenant.findUnique({ where: { id: tenantId }, select: { name: true } }),
      link.allowUploads ? this.db.vaultDocument.findMany({
        where: { tenantId, leadId: id, category: { in: link.documents }, deletedAt: null },
        select: { category: true, status: true }, orderBy: { updatedAt: 'desc' }, distinct: ['category'],
      }) : [],
    ]);
    const pipelineId = typeof data?.pipelineId === 'string' && data.pipelineId;
    const record = pipelineId ? await this.db.crmRecord.findFirst({ where: { id: pipelineId, tenantId, type: 'sales-pipeline' }, select: { data: true } }) : null;
    const names = z.array(z.string()).safeParse((record?.data as Prisma.JsonObject | undefined)?.stageNames).data;
    const custom = names || (await this.db.crmRecord.findMany({ where: { tenantId, type: 'lead-stage', data: { path: ['status'], equals: 'Active' } }, select: { title: true, data: true } }))
      .sort((a, b) => Number((a.data as Prisma.JsonObject).position || 0) - Number((b.data as Prisma.JsonObject).position || 0) || a.title.localeCompare(b.title)).map(row => row.title);
    const order = [...(!names ? defaultLeadStages.slice(0, -2) : []), ...custom, 'Converted', 'Lost'];
    const at = order.indexOf(String(data?.status));
    return {
      name: lead.title, company: brand?.publicName || tenant?.name, accent: brand?.accent, welcome: settings.welcome,
      steps: order.flatMap((name, index) => {
        const step = settings.stages.find(item => item.name === name && item.visible);
        return step ? [{ label: step.label, status: index === at ? 'Current' : at > index && data?.status !== 'Lost' ? 'Complete' : 'Upcoming' }] : [];
      }),
      documents: link.documents, uploadsEnabled, submissions,
    };
  }
}

@Controller('api/settings/lead-portal') @UseGuards(AuthGuard, StaffGuard)
export class LeadPortalSettingsController {
  constructor(private readonly portal: LeadPortal) {}
  @Get() get(@CurrentUser() user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.portal.settings(user.tenantId);
  }
  @Put() save(@CurrentUser() user: SessionUser, @Body({ schema: portalSettings }) data: z.infer<typeof portalSettings>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.portal.save(user, data);
  }
}

@Controller('api/records/:id/portal') @UseGuards(AuthGuard, StaffGuard)
export class LeadPortalLinksController {
  constructor(private readonly portal: LeadPortal) {}
  @Get() status(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.portal.status(user, id); }
  @Post() @Header('Cache-Control', 'no-store') issue(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: requestLink }) input: z.infer<typeof requestLink>) {
    return this.portal.issue(user, id, input);
  }
  @Delete() @HttpCode(204) revoke(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.portal.revoke(user, id); }
}

@Controller('public/lead-portal/:id')
export class PublicLeadPortalController {
  constructor(private readonly portal: LeadPortal) {}
  @Post() @HttpCode(200) @Header('Cache-Control', 'no-store') view(@Param('id') id: string, @Body({ schema: invitationProof }) data: z.infer<typeof invitationProof>) {
    return this.portal.view(id, data.token);
  }
  @Post('upload') @Header('Cache-Control', 'no-store') @UseInterceptors(documentUpload)
  upload(@Param('id') id: string, @Body({ schema: uploadInput }) input: z.infer<typeof uploadInput>, @UploadedFile() file?: Upload) {
    return this.portal.upload(id, input, file);
  }
}
