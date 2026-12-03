import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Patch, Post, UseGuards } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { attendanceDay, AttendancePolicy, calendarInstant, clockTime, dailyAttendanceKey, lockAttendance, offsetDate, todayInWorkspace } from './attendance-policy.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const type = 'attendance-correction';
const request = z.object({ date: z.iso.date(), checkIn: clockTime, checkOut: clockTime, nextDay: z.boolean().default(false), reason: z.string().trim().min(5).max(500) })
  .refine(value => value.nextDay ? value.checkOut < value.checkIn : value.checkOut > value.checkIn, 'Choose a check-out time after check-in');
const decision = z.object({ status: z.enum(['Approved', 'Returned']), note: z.string().trim().max(500).optional() });
type Correction = z.infer<typeof request> & { status: string; department: string; expected?: ReturnType<typeof attendanceDay>; note?: string; reviewerId?: string };
const reviewers = ['ADMIN', 'HR', 'MANAGER'];
const dateDifference = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;
const checkout = (data: z.infer<typeof request>) => calendarInstant(data.nextDay ? offsetDate(data.date, 1) : data.date, data.checkOut);

function reviewScope(user: SessionUser): Prisma.CrmRecordWhereInput {
  return { tenantId: user.tenantId, type, ownerId: { not: user.id },
    ...(user.role !== 'ADMIN' && user.branch ? { branch: { in: [user.branch, ''] } } : {}),
    ...(user.role === 'HR' && user.department ? { data: { path: ['department'], equals: user.department } } : {}),
  };
}

@Controller('api/hr/attendance-corrections') @UseGuards(AuthGuard, StaffGuard)
export class AttendanceCorrectionsController {
  constructor(private readonly db: PrismaService, private readonly policy: AttendancePolicy, private readonly events: WorkspaceEvents) {}

  @Get() async list(@CurrentUser() user: SessionUser) {
    requireArea(user, 'hr');
    const self = { tenantId: user.tenantId, type, ownerId: user.id };
    const visible = reviewers.includes(user.role);
    const byStatus = (status: string): Prisma.CrmRecordWhereInput => ({ data: { path: ['status'], equals: status } });
    const scope = reviewScope(user);
    const [own, review, decided] = await Promise.all([
      this.db.crmRecord.findMany({ where: self, orderBy: { createdAt: 'desc' }, take: 50 }),
      visible ? this.db.crmRecord.findMany({ where: { AND: [scope, byStatus('Pending')] }, orderBy: { createdAt: 'desc' }, take: 100 }) : [],
      visible ? this.db.crmRecord.findMany({ where: { AND: [scope, { OR: [byStatus('Approved'), byStatus('Returned')] }] }, orderBy: { updatedAt: 'desc' }, take: 100 }) : [],
    ]);
    return { own, review, decided };
  }

  @Post() async submit(@CurrentUser() user: SessionUser, @Body({ schema: request }) input: z.infer<typeof request>) {
    requireArea(user, 'hr');
    const today = todayInWorkspace();
    if (input.date > today || checkout(input) > new Date()) throw new BadRequestException('Enter completed hours on or before today');
    const identity = { tenantId: user.tenantId, type, identity: `${user.id}:${input.date}` };
    const saved = await this.db.$transaction(async tx => {
      await lockAttendance(tx, user.tenantId, user.id);
      const policy = await this.policy.get(user.tenantId, tx, user.branch);
      const expected = attendanceDay(policy, input.date, calendarInstant(input.date, input.checkIn));
      if (input.nextDay && !expected.overnight) {
        const saved = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: dailyAttendanceKey(user.tenantId, user.id, input.date) }, select: { data: true } });
        if ((saved?.data as Prisma.JsonObject | undefined)?.overnight !== true) throw new BadRequestException('The attendance date must have an overnight shift');
      }
      const open = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: identity } });
      if (dateDifference(input.date, today) > policy.correctionWindow || !policy.correctionLimit) throw new BadRequestException('This date falls outside your attendance correction policy');
      if (open && (open.data as Correction).status !== 'Returned') throw new ConflictException('A correction already exists for this date');
      const count = await tx.crmRecord.count({ where: { tenantId: user.tenantId, type, identity: { startsWith: `${user.id}:${input.date.slice(0, 7)}` } } });
      if (!open && count >= policy.correctionLimit) throw new BadRequestException('The monthly correction limit has been reached');
      const data = { ...input, expected, status: 'Pending', department: user.department };
      const record = await tx.crmRecord.upsert({ where: { tenantId_type_identity: identity }, create: { ...identity, title: user.name, ownerId: user.id, branch: user.branch, data }, update: { data, branch: user.branch } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'request attendance correction', resource: 'hr-attendance', resourceId: record.id } });
      return record;
    });
    this.events.changed(user.tenantId);
    return saved;
  }

  @Patch(':id') async review(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: decision }) next: z.infer<typeof decision>) {
    requireArea(user, 'hr');
    if (!reviewers.includes(user.role)) throw new ForbiddenException();
    const scope = { id, AND: [reviewScope(user)] };
    const record = await this.db.$transaction(async tx => {
      const initial = await tx.crmRecord.findFirst({ where: scope });
      if (!initial?.ownerId) throw new NotFoundException('Attendance correction not found');
      await lockAttendance(tx, user.tenantId, initial.ownerId);
      const correction = await tx.crmRecord.findFirst({ where: scope });
      if (!correction?.ownerId) throw new NotFoundException('Attendance correction not found');
      const values = correction.data as Correction;
      if (values.status !== 'Pending') throw new ConflictException('This correction has already been reviewed');
      if (next.status === 'Approved') {
        const key = dailyAttendanceKey(user.tenantId, correction.ownerId, values.date);
        const current = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } });
        const checkIn = calendarInstant(values.date, values.checkIn);
        const expected = values.expected || attendanceDay(await this.policy.get(user.tenantId, tx, correction.branch), values.date, checkIn);
        const data = { ...(current?.data as Prisma.InputJsonObject || {}), ...expected, overnight: expected.overnight || Boolean(values.nextDay),
          employeeId: correction.ownerId, department: values.department, date: values.date, status: 'Checked out', checkIn: checkIn.toISOString(), checkOut: checkout(values).toISOString(), regularised: true,
        };
        await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: correction.title, ownerId: correction.ownerId, branch: correction.branch, data }, update: { data } });
      }
      const updated = await tx.crmRecord.update({ where: { id, updatedAt: correction.updatedAt }, data: { data: { ...values, ...next, reviewerId: user.id } } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: `${next.status.toLowerCase()} attendance correction`, resource: 'hr-attendance', resourceId: id } });
      return updated;
    });
    this.events.changed(user.tenantId);
    return record;
  }
}
