import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, NotFoundException, Param, Post, Put, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, hashPassword, type SessionUser } from './auth.js';
import { deliverEmail } from './email-delivery.js';
import { IntegrationConfig } from './integration-config.js';
import { invitationAcceptance as acceptance, invitationDigest as digest, invitationExpiry, invitationProof as proof, invitationUrl, matchesInvitation, newInvitationToken } from './invitation-link.js';
import { PrismaService } from './prisma.service.js';
import { RecordsService, recordScope } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const type = 'partner-invitation';
const emailAddress = z.email().max(254);
const delivery = z.object({ delivery: z.enum(['link', 'email']) });
const subpartnerInput = delivery.extend({ name: z.string().trim().min(2).max(120), email: emailAddress });
type Invitation = { partnerId: string; email: string; digest: string; expires: string; consumed: boolean; parentId?: string; parentUserId?: string };
type Fields = Record<string, Prisma.InputJsonValue>;
const invalid = () => new NotFoundException('This invitation has expired or has already been used');
const fields = /\{\{\s*(\w+)\s*\}\}/g;
const allowedTemplateFields = ['partner', 'workspace', 'invitationLink'];
const usesKnownFields = (text: string) => [...text.matchAll(fields)].every(match => allowedTemplateFields.includes(match[1]));
const template = z.object({
  subject: z.string().trim().min(1).max(200).refine(value => !/[\r\n]/.test(value) && usesKnownFields(value) && ![...value.matchAll(fields)].some(match => match[1] === 'invitationLink')),
  body: z.string().trim().min(1).max(4000).refine(value => usesKnownFields(value) && [...value.matchAll(fields)].some(match => match[1] === 'invitationLink'), 'Include the {{invitationLink}} placeholder'),
});
const defaultTemplate = {
  subject: 'Activate your partner account',
  body: 'Hello {{partner}},\n\nUse this link to activate your account with {{workspace}}. The invitation expires in 72 hours.\n\n{{invitationLink}}',
};
const templateKey = (tenantId: string) => ({ tenantId, type: 'partner-invitation-template', identity: 'workspace' });

async function lockOnboarding(tx: Prisma.TransactionClient, tenantId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext('partner-invitations'))`;
}

@Injectable()
export class PartnerInvitations {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly records: RecordsService, private readonly events: WorkspaceEvents) {}

  private async template(tenantId: string) {
    const row = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: templateKey(tenantId) }, select: { data: true } });
    return template.safeParse(row?.data).data || defaultTemplate;
  }

  invitationTemplate(user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.template(user.tenantId);
  }

  async saveTemplate(user: SessionUser, data: z.infer<typeof template>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const key = templateKey(user.tenantId);
    await this.db.$transaction(async tx => {
      const row = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Partner invitation email', data }, update: { data } });
      await this.records.audit(tx, user, 'configure invitation email', key.type, row.id);
    });
    return data;
  }

  private eligibleParent(user: SessionUser, db: Pick<PrismaService, 'crmRecord'> = this.db, id?: string) {
    return db.crmRecord.findFirst({ where: { ...(id ? { id } : {}), tenantId: user.tenantId, type: 'partners', AND: [
      { data: { path: ['partnerUserId'], equals: user.id } }, { data: { path: ['status'], equals: 'Active' } }, { data: { path: ['allowSubpartners'], equals: true } },
    ] }, orderBy: { createdAt: 'asc' } });
  }

  async permissions(user: SessionUser) {
    if (user.role !== 'PARTNER') throw new ForbiddenException();
    requireArea(user, 'partners');
    const parents = await this.db.crmRecord.findMany({ where: { tenantId: user.tenantId, type: 'partners', AND: [
      { data: { path: ['partnerUserId'], equals: user.id } }, { data: { path: ['status'], equals: 'Active' } }, { data: { path: ['allowSubpartners'], equals: true } },
    ] }, select: { id: true, title: true }, orderBy: { title: 'asc' } });
    const children = parents.length ? await this.db.crmRecord.findMany({ where: { tenantId: user.tenantId, type: 'partners', OR: parents.map(parent => ({ data: { path: ['parentId'], equals: parent.id } })) }, select: { id: true, title: true, data: true }, orderBy: { title: 'asc' } }) : [];
    return { parents, subpartners: children.map(child => ({ id: child.id, name: child.title, status: String((child.data as Fields).status || 'Invited') })) };
  }

  async invite(user: SessionUser, mode: 'link' | 'email', partnerId: string, subpartner?: { name: string; email: string }) {
    requireArea(user, 'partners');
    if (subpartner ? user.role !== 'PARTNER' : !['ADMIN', 'MANAGER'].includes(user.role)) throw new ForbiddenException();
    const token = newInvitationToken();
    const expires = invitationExpiry();
    const prepared = await this.db.$transaction(async tx => {
      await lockOnboarding(tx, user.tenantId);
      const parent = subpartner && await this.eligibleParent(user, tx, partnerId);
      if (subpartner && !parent) throw new ForbiddenException('This partner cannot invite sub-partners');
      const partner = !subpartner && await tx.crmRecord.findFirst({ where: { id: partnerId, type: 'partners', AND: [recordScope(user)] } });
      if (!subpartner && !partner) throw new NotFoundException('Partner not found');
      const profile = partner ? partner.data as Fields : {};
      const address = emailAddress.safeParse(subpartner?.email || profile.email || '');
      if (!address.success) throw new BadRequestException('Save the partner contact email before inviting them');
      const email = address.data.toLowerCase();
      if (profile.partnerUserId || await tx.user.findUnique({ where: { email }, select: { id: true } })) throw new ConflictException('This email already has an account');
      if (partner && !['Active', 'Invited'].includes(String(profile.status))) throw new BadRequestException('Activate this partner before inviting them');

      const key = { tenantId: user.tenantId, type: 'partners', identity: `subpartner:${partnerId}:${digest(email)}` };
      const child = subpartner && parent ? await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, update: {}, create: {
        ...key, title: subpartner.name, ownerId: parent.ownerId, branch: parent.branch,
        data: { kind: 'Sub-partner', parentId: parent.id, email, status: 'Invited' },
      } }) : undefined;
      const target = partner || child;
      if (!target) throw new NotFoundException('Partner not found');
      if (child && (child.data as Fields).status !== 'Invited') throw new BadRequestException('Contact your workspace about this sub-partner');
      const identity = { tenantId: user.tenantId, type, identity: target.id };
      const data: Invitation = { partnerId: target.id, email, digest: digest(token), expires, consumed: false, ...(parent ? { parentId: parent.id, parentUserId: user.id } : {}) };
      const invite = await tx.crmRecord.upsert({ where: { tenantId_type_identity: identity }, update: { data }, create: { ...identity, title: 'Partner account invitation', data } });
      await this.records.audit(tx, user, 'issue invitation', 'partners', target.id);
      return { url: invitationUrl('/activate-partner', invite.id, token), title: target.title, email };
    });
    this.events.changed(user.tenantId);
    const { url } = prepared;
    let status = 'Link ready';
    if (mode === 'email') {
      try {
        const [message, connection] = await Promise.all([this.template(user.tenantId), this.config.resolve(user.tenantId, 'email')]);
        const values = { partner: prepared.title, workspace: user.company, invitationLink: url };
        const render = (text: string) => text.replace(fields, (_, field: keyof typeof values) => values[field]);
        await deliverEmail({ to: prepared.email, subject: render(message.subject).replace(/[\r\n]/g, ' ').slice(0, 200), text: render(message.body) }, connection);
        status = 'Email sent';
      } catch { status = 'Email delivery could not be confirmed'; }
    }
    return { url, expires, email: prepared.email, status };
  }

  private async verified(db: Pick<PrismaService, 'crmRecord'>, id: string, token: string) {
    const invite = await db.crmRecord.findFirst({ where: { id, type } });
    if (!invite) throw invalid();
    const data = invite.data as Invitation;
    if (data.consumed || Date.parse(data.expires) <= Date.now() || !matchesInvitation(data.digest, token)) throw invalid();
    const partner = await db.crmRecord.findFirst({ where: { id: data.partnerId, tenantId: invite.tenantId, type: 'partners' } });
    const fields = partner?.data as Fields | undefined;
    if (!partner || fields?.partnerUserId || !['Active', 'Invited'].includes(String(fields?.status)) || String(fields?.email).toLowerCase() !== data.email) throw invalid();
    if (data.parentId) {
      if (fields?.parentId !== data.parentId || !data.parentUserId) throw invalid();
      const parent = await db.crmRecord.findFirst({ where: { id: data.parentId, tenantId: invite.tenantId, type: 'partners', AND: [
        { data: { path: ['status'], equals: 'Active' } }, { data: { path: ['allowSubpartners'], equals: true } }, { data: { path: ['partnerUserId'], equals: data.parentUserId } },
      ] }, select: { id: true } });
      if (!parent) throw invalid();
    }
    return { invite, data, partner };
  }

  async details(id: string, token: string) {
    const { data, partner } = await this.verified(this.db, id, token);
    const workspace = await this.db.tenant.findUniqueOrThrow({ where: { id: partner.tenantId }, select: { name: true } });
    return { name: partner.title, email: data.email, workspace: workspace.name };
  }

  async accept(id: string, token: string, password: string) {
    const { invite } = await this.verified(this.db, id, token);
    const passwordHash = await hashPassword(password);
    try {
      await this.db.$transaction(async tx => {
        await lockOnboarding(tx, invite.tenantId);
        const { data, partner } = await this.verified(tx, id, token);
        const account = await tx.user.create({ data: { tenantId: invite.tenantId, name: partner.title, email: data.email, passwordHash, role: 'PARTNER', branch: partner.branch } });
        await tx.crmRecord.update({ where: { id: partner.id, updatedAt: partner.updatedAt }, data: { data: { ...(partner.data as Fields), status: 'Active', partnerUserId: account.id } } });
        await tx.crmRecord.update({ where: { id }, data: { data: { ...data, consumed: true } } });
        await this.records.audit(tx, { tenantId: invite.tenantId, id: account.id }, 'accept invitation', 'partners', partner.id);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2025'].includes(error.code)) throw new ConflictException('The partner account changed. Contact the workspace administrator');
      throw error;
    }
    this.events.changed(invite.tenantId);
    return { email: (invite.data as Invitation).email };
  }
}

@Controller('api/partners') @UseGuards(AuthGuard)
export class PartnerInvitationsController {
  constructor(private readonly invitations: PartnerInvitations) {}
  @Get('subpartners') permissions(@CurrentUser() user: SessionUser) { return this.invitations.permissions(user); }
  @Get('invitation-template') template(@CurrentUser() user: SessionUser) { return this.invitations.invitationTemplate(user); }
  @Put('invitation-template') saveTemplate(@CurrentUser() user: SessionUser, @Body({ schema: template }) body: z.infer<typeof template>) { return this.invitations.saveTemplate(user, body); }
  @Post(':id/invitation') @HttpCode(200)
  invite(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: delivery }) body: z.infer<typeof delivery>) {
    return this.invitations.invite(user, body.delivery, id);
  }
  @Post(':id/subpartners/invitation') @HttpCode(200)
  subpartner(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: subpartnerInput }) body: z.infer<typeof subpartnerInput>) {
    return this.invitations.invite(user, body.delivery, id, body);
  }
}

@Controller('public/partner-invites')
export class PublicPartnerInvitationsController {
  constructor(private readonly invitations: PartnerInvitations) {}
  @Post(':id/details') @HttpCode(200)
  details(@Param('id') id: string, @Body({ schema: proof }) body: z.infer<typeof proof>) { return this.invitations.details(id, body.token); }
  @Post(':id/accept') @HttpCode(200)
  accept(@Param('id') id: string, @Body({ schema: acceptance }) body: z.infer<typeof acceptance>) { return this.invitations.accept(id, body.token, body.password); }
}
