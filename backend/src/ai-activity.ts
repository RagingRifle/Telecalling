import { Body, ConflictException, Controller, ForbiddenException, Get, Injectable, NotFoundException, Param, Patch, Query, UseGuards } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { allowedArea, allowedRecord, requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const type = 'ai-activity';
const runStatus = z.enum(['Processing', 'Draft ready', 'Pending review', 'Approved', 'Returned', 'Failed']);
const filter = z.object({ status: runStatus.optional(), agent: z.string().max(80).optional() });
const decision = z.object({ status: z.enum(['Approved', 'Returned']), note: z.string().trim().max(500).optional() });
type Activity = { title: string; agentId?: string; sourceType?: string; review?: boolean; branch?: string; needsVoice?: boolean; needsDocuments?: boolean };
type Fields = Record<string, Prisma.InputJsonValue>;

function scope(user: SessionUser) {
  if (user.role === 'HR') throw new ForbiddenException();
  requireArea(user, 'ai');
  return {
    tenantId: user.tenantId, type,
    ...(user.role === 'CALLER' ? { ownerId: user.id } : user.role === 'MANAGER' && user.branch ? { branch: { in: [user.branch, ''] } } : {}),
  };
}

const visible = (user: SessionUser, data: Fields) => allowedRecord(user, String(data.sourceType || '')) &&
  (data.needsVoice !== true || allowedArea(user, 'voice')) && (data.needsDocuments !== true || allowedArea(user, 'documents'));

@Injectable()
export class AiActivity {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents) {}

  async capture(user: SessionUser, activity: Activity, generate: () => Promise<string>) {
    const data = { status: 'Processing', agentId: activity.agentId || '', sourceType: activity.sourceType || '', needsVoice: Boolean(activity.needsVoice), needsDocuments: Boolean(activity.needsDocuments) };
    const record = await this.db.crmRecord.create({ data: { tenantId: scope(user).tenantId, type, title: activity.title, ownerId: user.id, branch: activity.branch || user.branch, data } });
    let result: string;
    try { result = await generate(); }
    catch (error) {
      await this.db.crmRecord.update({ where: { id: record.id }, data: { data: { ...data, status: 'Failed' } } });
      throw error;
    }
    const status = activity.review ? 'Pending review' : 'Draft ready';
    await this.db.crmRecord.update({ where: { id: record.id }, data: { data: { ...data, status, result } } });
    this.events.changed(user.tenantId);
    return result;
  }

  async list(user: SessionUser, input: z.infer<typeof filter>) {
    const checks = [
      ...(input.status ? [{ data: { path: ['status'], equals: input.status } }] : []),
      ...(input.agent ? [{ data: { path: ['agentId'], equals: input.agent } }] : []),
    ];
    const records = await this.db.crmRecord.findMany({ where: { ...scope(user), AND: checks }, orderBy: { createdAt: 'desc' }, take: 100 });
    const users = await this.db.user.findMany({ where: { tenantId: user.tenantId, id: { in: records.flatMap(row => row.ownerId ? [row.ownerId] : []) } }, select: { id: true, name: true } });
    const staff = new Map(users.map(row => [row.id, row.name]));
    return records.filter(row => visible(user, row.data as Fields)).map(row => ({
      id: row.id, title: row.title, actor: row.ownerId ? staff.get(row.ownerId) || '' : '', createdAt: row.createdAt,
      canReview: row.ownerId !== user.id && ['ADMIN', 'MANAGER'].includes(user.role) && (row.data as Fields).status === 'Pending review', data: row.data,
    }));
  }

  async review(user: SessionUser, id: string, input: z.infer<typeof decision>) {
    if (!['ADMIN', 'MANAGER'].includes(user.role)) throw new ForbiddenException();
    await this.db.$transaction(async tx => {
      const record = await tx.crmRecord.findFirst({ where: { ...scope(user), id, ownerId: { not: user.id } } });
      if (!record) throw new NotFoundException('Draft awaiting review not found');
      const data = record.data as Fields;
      if (!visible(user, data)) throw new NotFoundException('Draft awaiting review not found');
      const changed = await tx.crmRecord.updateMany({ where: { id, data: { path: ['status'], equals: 'Pending review' } }, data: { data: { ...data, status: input.status, note: input.note || '', reviewerId: user.id } } });
      if (!changed.count) throw new ConflictException('This draft has already been reviewed');
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: `AI review ${input.status.toLowerCase()}`, resource: type, resourceId: id } });
    });
    this.events.changed(user.tenantId);
    return { status: input.status };
  }
}

@Controller('api/ai/activity') @UseGuards(AuthGuard, StaffGuard)
export class AiActivityController {
  constructor(private readonly activity: AiActivity) {}
  @Get() list(@CurrentUser() user: SessionUser, @Query({ schema: filter }) input: z.infer<typeof filter>) { return this.activity.list(user, input); }
  @Patch(':id') review(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: decision }) input: z.infer<typeof decision>) { return this.activity.review(user, id, input); }
}
