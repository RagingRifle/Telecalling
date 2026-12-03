import { Body, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const profile = z.object({
  workspaceName: z.string().trim().min(1).max(100), publicName: z.string().trim().max(100), accent: z.string().regex(/^#[0-9a-f]{6}$/i),
  supportEmail: z.union([z.literal(''), z.email().max(254)]), supportPhone: z.string().trim().max(40),
  website: z.union([z.literal(''), z.url({ protocol: /^https$/ }).max(500)]), address: z.string().trim().max(800), showBookingContact: z.boolean(),
});
const defaults = { publicName: '', accent: '#6a6a2b', supportEmail: '', supportPhone: '', website: '', address: '', showBookingContact: false };
const workspaceProfileKey = (tenantId: string) => ({ tenantId, type: 'workspace-profile', identity: 'profile' });
export const notificationType = 'notification-preferences';
export const preferences = z.object({ appointments: z.boolean(), tasks: z.boolean(), admissions: z.boolean(), escalations: z.boolean(), expiries: z.boolean() });
const notificationDefaults = { appointments: true, tasks: true, admissions: true, escalations: true, expiries: true };

export async function bookingBrand(db: PrismaService, tenantId: string) {
  const saved = await db.crmRecord.findUnique({ where: { tenantId_type_identity: workspaceProfileKey(tenantId) }, select: { data: true } });
  const settings = profile.safeParse(saved?.data).data;
  if (!settings) return;
  const { publicName, accent, supportEmail, supportPhone } = settings;
  return { publicName, accent, ...(settings.showBookingContact ? { supportEmail, supportPhone } : {}) };
}

@Controller('api/settings/workspace') @UseGuards(AuthGuard, StaffGuard)
export class WorkspaceProfileController {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents) {}

  @Get() async get(@CurrentUser() user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const saved = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: workspaceProfileKey(user.tenantId) }, select: { data: true } });
    return { ...(profile.safeParse(saved?.data).data || defaults), workspaceName: user.company };
  }

  @Put() async save(@CurrentUser() user: SessionUser, @Body({ schema: profile }) data: z.infer<typeof profile>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const key = workspaceProfileKey(user.tenantId);
    await this.db.$transaction(async tx => {
      await tx.tenant.update({ where: { id: user.tenantId }, data: { name: data.workspaceName } });
      const saved = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Workspace business profile', data }, update: { data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'configure business profile', resource: key.type, resourceId: saved.id } });
    });
    this.events.changed(user.tenantId);
    return data;
  }
}

@Controller('api/settings/notifications') @UseGuards(AuthGuard, StaffGuard)
export class NotificationPreferencesController {
  constructor(private readonly db: PrismaService) {}

  @Get() async get(@CurrentUser() user: SessionUser) {
    const row = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: user.tenantId, type: notificationType, identity: user.id } }, select: { data: true } });
    return preferences.safeParse(row?.data).data || notificationDefaults;
  }

  @Put() async save(@CurrentUser() user: SessionUser, @Body({ schema: preferences }) data: z.infer<typeof preferences>) {
    const key = { tenantId: user.tenantId, type: notificationType, identity: user.id };
    await this.db.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Reminder preferences', ownerId: user.id, data }, update: { data } });
    return data;
  }
}
