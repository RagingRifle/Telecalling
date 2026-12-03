import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { lockSignInPolicy, readSignInPolicy, requiresAuthenticator, signInPolicy, signInPolicyKey } from './sign-in-policy.js';
import { WorkspaceEvents } from './workspace-events.js';

const update = signInPolicy.extend({ version: z.iso.datetime().nullable() });

@Controller('api/settings/sign-in') @UseGuards(AuthGuard, StaffGuard)
export class SignInSettingsController {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents) {}

  @Get() get(@CurrentUser() user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return readSignInPolicy(this.db, user.tenantId);
  }

  @Put() async save(@CurrentUser() user: SessionUser, @Body({ schema: update }) input: z.infer<typeof update>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const result = await this.db.$transaction(async tx => {
      await lockSignInPolicy(tx, user.tenantId);
      const account = await tx.user.findFirst({ where: { id: user.id, tenantId: user.tenantId, role: 'ADMIN', isActive: true, sessionVersion: user.sessionVersion }, select: { mfaSecret: true } });
      if (!account) throw new ForbiddenException();
      if (requiresAuthenticator(input.mfa, 'ADMIN') && !account.mfaSecret) throw new BadRequestException('Set up your own authenticator before requiring it for the workspace');
      const current = await readSignInPolicy(tx, user.tenantId);
      if (current.version !== input.version) throw new ConflictException('The sign-in policy changed. Reload before saving.');
      const key = signInPolicyKey(user.tenantId);
      const data = { mfa: input.mfa };
      const row = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Workspace sign-in policy', data }, update: { data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'configure sign-in policy', resource: key.type, resourceId: row.id, detail: input.mfa } });
      return { ...data, version: row.updatedAt.toISOString() };
    });
    this.events.securityChanged(user.tenantId);
    return result;
  }
}
