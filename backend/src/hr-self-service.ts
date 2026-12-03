import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AttendancePolicy, dayOf, offsetDate, todayInWorkspace } from './attendance-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const date = z.iso.date();
const leave = z.object({ start: date, end: date, kind: z.enum(['Annual', 'Sick', 'Unpaid', 'Other']), notes: z.string().trim().max(2000).default('') })
  .refine(input => input.end >= input.start, 'Leave must end on or after its start date');
const hours = z.object({ start: date, hours: z.number().positive().max(24), notes: z.string().trim().max(2000).default('') });
const week = z.object({ start: date }).refine(input => dayOf(input.start) === 0, 'Choose the Monday of the timesheet week');
const values = (data: Prisma.JsonValue) => (data || {}) as Prisma.InputJsonObject;
const reportHours = (data: Prisma.InputJsonObject) => Number(data.hours || 0);

function own(user: SessionUser, type: string): Prisma.CrmRecordWhereInput {
  return {
    tenantId: user.tenantId, type,
    OR: [
      { data: { path: ['employeeId'], equals: user.id } },
      { ownerId: user.id, OR: [{ data: { path: ['employeeId'], equals: '' } }, { data: { path: ['employeeId'], equals: Prisma.AnyNull } }] },
    ],
  };
}

@Controller('api/hr/self') @UseGuards(AuthGuard, StaffGuard)
export class HrSelfServiceController {
  constructor(private readonly db: PrismaService, private readonly policy: AttendancePolicy, private readonly events: WorkspaceEvents) {}

  @Get()
  async list(@CurrentUser() user: SessionUser) {
    requireArea(user, 'hr');
    const [policy, rows] = await Promise.all([
      this.policy.get(user.tenantId, this.db, user.branch),
      Promise.all(['hr-attendance', 'leave', 'timesheet'].map(type => this.db.crmRecord.findMany({
        where: own(user, type), orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 366,
      }))),
    ]);
    return { workdays: policy.days.map(day => day.type), records: rows.flat() };
  }

  private audit(tx: Prisma.TransactionClient, user: SessionUser, type: string, id: string, action: string) {
    return tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action, resource: type, resourceId: id } });
  }

  @Post('leave')
  async requestLeave(@CurrentUser() user: SessionUser, @Body({ schema: leave }) input: z.infer<typeof leave>) {
    requireArea(user, 'hr');
    const row = await this.db.$transaction(async tx => {
      const record = await tx.crmRecord.create({ data: {
        tenantId: user.tenantId, type: 'leave', title: input.kind + ' leave', branch: user.branch, ownerId: user.id,
        data: { ...input, employeeId: user.id, department: user.department, status: 'Requested' },
      } });
      await this.audit(tx, user, record.type, record.id, 'request leave');
      return record;
    });
    this.events.changed(user.tenantId);
    return row;
  }

  private lockHours(tx: Prisma.TransactionClient, user: SessionUser) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.tenantId}), hashtext(${'timesheet:' + user.id}))`;
  }

  private async saveHours(user: SessionUser, input: z.infer<typeof hours>, id?: string) {
    requireArea(user, 'hr');
    if (input.start > todayInWorkspace()) throw new BadRequestException('Enter hours for today or an earlier date');
    const saved = await this.db.$transaction(async tx => {
      await this.lockHours(tx, user);
      const daily = await tx.crmRecord.findMany({ where: { AND: [own(user, 'timesheet'), { data: { path: ['start'], equals: input.start } }] } });
      const row = daily.find(record => record.id === id);
      if (id && !row) throw new NotFoundException('Timesheet entry not found for this date');
      if (daily.some(record => ['Submitted', 'Approved'].includes(String(values(record.data).status)))) throw new ConflictException('The hours for this date have already been submitted');
      const total = daily.filter(record => record.id !== id).reduce((sum, record) => sum + reportHours(values(record.data)), input.hours);
      if (total > 24) throw new BadRequestException('The total for a day cannot exceed 24 hours');
      const data = { ...values(row?.data ?? null), ...input, employeeId: user.id, department: user.department, status: 'Draft' };
      const record = row
        ? await tx.crmRecord.update({ where: { id: row.id, updatedAt: row.updatedAt }, data: { data } })
        : await tx.crmRecord.create({ data: { tenantId: user.tenantId, type: 'timesheet', title: 'Daily hours', branch: user.branch, ownerId: user.id, data } });
      await this.audit(tx, user, record.type, record.id, row ? 'edit hours' : 'log hours');
      return record;
    });
    this.events.changed(user.tenantId);
    return saved;
  }

  @Post('timesheets')
  createHours(@CurrentUser() user: SessionUser, @Body({ schema: hours }) input: z.infer<typeof hours>) { return this.saveHours(user, input); }

  @Patch('timesheets/:id')
  editHours(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: hours }) input: z.infer<typeof hours>) { return this.saveHours(user, input, id); }

  @Post('timesheets/submit-week')
  async submitWeek(@CurrentUser() user: SessionUser, @Body({ schema: week }) { start }: z.infer<typeof week>) {
    requireArea(user, 'hr');
    const today = todayInWorkspace();
    const dates = Array.from({ length: 7 }, (_, index) => offsetDate(start, index));
    if (start > today) throw new BadRequestException('Choose this week or an earlier week');
    const count = await this.db.$transaction(async tx => {
      await this.lockHours(tx, user);
      const [policy, rows, approvedLeave] = await Promise.all([
        this.policy.get(user.tenantId, tx, user.branch),
        tx.crmRecord.findMany({ where: { AND: [own(user, 'timesheet'), { OR: dates.map(day => ({ data: { path: ['start'], equals: day } })) }] } }),
        tx.crmRecord.findMany({ where: { AND: [own(user, 'leave'), { data: { path: ['status'], equals: 'Approved' } }] }, select: { data: true } }),
      ]);
      const required = dates.filter((day, index) => policy.days[index].type !== 'Off day' && !approvedLeave.some(row => String(values(row.data).start) <= day && String(values(row.data).end) >= day));
      if (required.some(day => day > today || !rows.some(row => values(row.data).start === day && reportHours(values(row.data)) > 0))) {
        throw new BadRequestException('Log hours for each working day before submitting the week');
      }
      const drafts = rows.filter(row => !['Submitted', 'Approved'].includes(String(values(row.data).status)) && reportHours(values(row.data)) > 0);
      for (const row of drafts) {
        const updated = await tx.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { data: { ...values(row.data), status: 'Submitted' } } });
        if (!updated.count) throw new ConflictException('The hours changed. Refresh and try again');
        await this.audit(tx, user, row.type, row.id, 'submit hours');
      }
      return drafts.length;
    });
    if (count) this.events.changed(user.tenantId);
    return { submitted: count };
  }
}
