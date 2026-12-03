import { Body, ConflictException, Controller, ForbiddenException, HttpCode, Injectable, NotFoundException, Param, Post, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthGuard, CurrentUser, hashPassword, StaffGuard, type SessionUser } from './auth.js';
import { createUserSchema } from './crm.controller.js';
import { deliverEmail } from './email-delivery.js';
import { IntegrationConfig } from './integration-config.js';
import { invitationAcceptance, invitationDigest, invitationExpiry, invitationProof, invitationUrl, matchesInvitation, newInvitationToken } from './invitation-link.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const type = 'staff-invitation';
const profile = createUserSchema.omit({ password: true }).extend({ delivery: z.enum(['email', 'link']) });
type Invitation = Omit<z.infer<typeof profile>, 'delivery'> & { digest: string; expires: string; issuer: string; consumed: boolean };
const invalid = () => new NotFoundException('This invitation has expired or has already been used');

@Injectable()
export class StaffInvitations {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly events: WorkspaceEvents) {}

  async issue(user: SessionUser, body: z.infer<typeof profile>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const { delivery, ...fields } = body;
    const email = fields.email.toLowerCase();
    const token = newInvitationToken();
    const expires = invitationExpiry();
    const key = { tenantId: user.tenantId, type, identity: invitationDigest(email) };
    const url = await this.db.$transaction(async tx => {
      if (await tx.user.findUnique({ where: { email }, select: { id: true } })) throw new ConflictException('A user with this email already exists');
      const data: Invitation = { ...fields, email, digest: invitationDigest(token), expires, issuer: user.id, consumed: false };
      const saved = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, update: { data, title: fields.name }, create: { ...key, title: fields.name, data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'invite user', resource: 'user', resourceId: saved.id } });
      return invitationUrl('/activate-account', saved.id, token);
    });
    let status = 'Link ready';
    if (delivery === 'email') {
      try {
        await deliverEmail({ to: email, subject: `Join ${user.company}`, text: `Hello ${fields.name},\n\nUse this one-time link to set your password for ${user.company}. It expires in 72 hours.\n\n${url}` }, await this.config.resolve(user.tenantId, 'email'));
        status = 'Email sent';
      } catch { status = 'Email delivery could not be confirmed'; }
    }
    return { url, email, expires, status };
  }

  private async verify(db: Pick<PrismaService, 'crmRecord' | 'user'>, id: string, token: string) {
    const row = await db.crmRecord.findFirst({ where: { id, type } });
    if (!row) throw invalid();
    const data = row.data as Invitation;
    if (data.consumed || Date.parse(data.expires) <= Date.now() || !matchesInvitation(data.digest, token)) throw invalid();
    const approver = await db.user.findFirst({ where: { id: data.issuer, tenantId: row.tenantId, isActive: true, role: 'ADMIN' }, select: { id: true } });
    if (!approver) throw invalid();
    return { row, data };
  }

  async details(id: string, token: string) {
    const { row, data } = await this.verify(this.db, id, token);
    const tenant = await this.db.tenant.findUniqueOrThrow({ where: { id: row.tenantId }, select: { name: true } });
    return { name: data.name, email: data.email, workspace: tenant.name };
  }

  async accept(id: string, token: string, password: string) {
    await this.verify(this.db, id, token);
    const hash = await hashPassword(password);
    try {
      const joined = await this.db.$transaction(async tx => {
        const { row, data } = await this.verify(tx, id, token);
        const used = await tx.crmRecord.updateMany({ where: { id, updatedAt: row.updatedAt, data: { path: ['consumed'], equals: false } }, data: { data: { ...data, consumed: true } } });
        if (!used.count) throw invalid();
        const { email, name, role, branch, department, accessRestrictions } = data;
        const account = await tx.user.create({ data: { tenantId: row.tenantId, email, name, role, branch, department, accessRestrictions, passwordHash: hash } });
        await tx.auditEvent.create({ data: { tenantId: row.tenantId, userId: account.id, action: 'activate account', resource: 'user', resourceId: account.id } });
        return { email, tenantId: row.tenantId };
      });
      this.events.changed(joined.tenantId);
      return { email: joined.email };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('A user with this email already exists');
      throw error;
    }
  }
}

@Controller('api/users/invitations') @UseGuards(AuthGuard, StaffGuard)
export class StaffInvitationsController {
  constructor(private readonly invitations: StaffInvitations) {}
  @Post() @HttpCode(200)
  issue(@CurrentUser() user: SessionUser, @Body({ schema: profile }) body: z.infer<typeof profile>) { return this.invitations.issue(user, body); }
}

@Controller('public/staff-invites')
export class PublicStaffInvitationsController {
  constructor(private readonly invitations: StaffInvitations) {}
  @Post(':id/details') @HttpCode(200)
  details(@Param('id') id: string, @Body({ schema: invitationProof }) body: z.infer<typeof invitationProof>) { return this.invitations.details(id, body.token); }
  @Post(':id/accept') @HttpCode(200)
  accept(@Param('id') id: string, @Body({ schema: invitationAcceptance }) body: z.infer<typeof invitationAcceptance>) { return this.invitations.accept(id, body.token, body.password); }
}
