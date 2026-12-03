import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Injectable, Put, Query, UseGuards } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';

export const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const dayPolicy = z.object({ type: z.enum(['Off day', 'Full day', 'Half day']), start: clockTime, end: clockTime, overnight: z.boolean().default(false) })
  .refine(day => day.type === 'Off day' || (day.overnight ? day.end < day.start : day.end > day.start), 'Choose working hours that match when the shift ends');
const policy = z.object({
  days: z.array(dayPolicy).length(7), grace: z.number().int().min(0).max(120),
  correctionLimit: z.number().int().min(0).max(31), correctionWindow: z.number().int().min(1).max(60),
  requireLocation: z.boolean(), requirePhoto: z.boolean(),
});
const update = policy.extend({ version: z.iso.datetime().nullable() });
const branchFilter = z.object({ branch: z.string().trim().max(80).optional() });
const initial: z.infer<typeof policy> = { days: Array.from({ length: 7 }, () => ({ type: 'Full day', start: '09:00', end: '18:00', overnight: false })), grace: 15, correctionLimit: 5, correctionWindow: 30, requireLocation: false, requirePhoto: false };
const keyFor = (tenantId: string, branchId?: string) => ({ tenantId, type: 'hr-policy', identity: branchId ? `attendance:${branchId}` : 'attendance' });
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' });

export const todayInWorkspace = (at = new Date()) => {
  const parts = Object.fromEntries(dateFormat.formatToParts(at).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
export const calendarInstant = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
export const offsetDate = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
export const dayOf = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
export const dailyAttendanceKey = (tenantId: string, employeeId: string, date: string) => ({ tenantId, type: 'hr-attendance', identity: `attendance:${employeeId}:${date}` });

@Injectable()
export class AttendancePolicy {
  constructor(private readonly db: PrismaService) {}

  private branch(tenantId: string, title: string, client: Pick<PrismaService, 'crmRecord'>) {
    return client.crmRecord.findFirst({ where: { tenantId, type: 'org-branch', title, data: { path: ['status'], equals: 'Active' } }, select: { id: true } });
  }

  async get(tenantId: string, client: Pick<PrismaService, 'crmRecord'> = this.db, branch = '') {
    const org = branch ? await this.branch(tenantId, branch, client) : null;
    const override = org ? await client.crmRecord.findUnique({ where: { tenantId_type_identity: keyFor(tenantId, org.id) } }) : null;
    const saved = override || await client.crmRecord.findUnique({ where: { tenantId_type_identity: keyFor(tenantId) } });
    return { ...(policy.safeParse(saved?.data).data || initial), inherited: Boolean(branch && !override), version: (branch ? override : saved)?.updatedAt.toISOString() || null };
  }

  async save(user: SessionUser, input: z.infer<typeof update>, branch = '') {
    const { version, ...data } = input;
    if (!data.days.some(day => day.type !== 'Off day')) throw new BadRequestException('Set at least one working day');
    if (data.days.some((day, index) => {
      const next = data.days[(index + 1) % 7];
      return day.type !== 'Off day' && day.overnight && next.type !== 'Off day' && day.end > next.start;
    })) throw new BadRequestException('An overnight shift overlaps the following day');
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.tenantId}), hashtext('attendance-policy'))`;
      const org = branch ? await this.branch(user.tenantId, branch, tx) : null;
      if (branch && !org) throw new BadRequestException('Choose an active branch');
      const key = keyFor(user.tenantId, org?.id);
      const current = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } });
      if ((current?.updatedAt.toISOString() || null) !== version) throw new ConflictException('The attendance policy changed. Reload to get the latest version');
      const saved = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Attendance policy', data }, update: { data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'configure attendance', resource: 'hr-attendance', resourceId: saved.id } });
      return { ...data, inherited: false, version: saved.updatedAt.toISOString() };
    });
  }
}

export function attendanceDay(policy: Awaited<ReturnType<AttendancePolicy['get']>>, date: string, at: Date) {
  const day = policy.days[dayOf(date)];
  const expectedStart = calendarInstant(date, day.start).toISOString();
  const overnight = day.type !== 'Off day' && day.overnight;
  const expectedEnd = calendarInstant(overnight ? offsetDate(date, 1) : date, day.end).toISOString();
  const minutesLate = day.type === 'Off day' ? 0 : Math.max(0, Math.floor((at.valueOf() - Date.parse(expectedStart)) / 60_000) - policy.grace);
  return { workday: day.type, expectedStart, expectedEnd, minutesLate, overnight } as const;
}

export async function currentAttendance(tx: Pick<Prisma.TransactionClient, 'crmRecord'>, user: SessionUser, policy: Awaited<ReturnType<AttendancePolicy['get']>>, instant: Date) {
  const today = todayInWorkspace(instant);
  const yesterday = offsetDate(today, -1);
  const lookup = (date: string) => tx.crmRecord.findUnique({ where: { tenantId_type_identity: dailyAttendanceKey(user.tenantId, user.id, date) } });
  const [current, previous] = await Promise.all([lookup(today), lookup(yesterday)]);
  const earlier = attendanceDay(policy, yesterday, instant);
  const data = previous?.data as Prisma.JsonObject | undefined;
  const previousOpen = data?.overnight === true && data.status === 'Checked in';
  const stillInShift = earlier.overnight && instant.valueOf() < Date.parse(earlier.expectedEnd);
  if (!current && (previousOpen || stillInShift)) return { date: yesterday, entry: previous };
  return { date: today, entry: current };
}

export async function lockAttendance(tx: Prisma.TransactionClient, tenantId: string, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${`attendance:${userId}`}))`;
}

@Controller('api/hr/attendance-policy') @UseGuards(AuthGuard, StaffGuard)
export class AttendancePolicyController {
  constructor(private readonly policy: AttendancePolicy) {}
  @Get() get(@CurrentUser() user: SessionUser, @Query({ schema: branchFilter }) { branch }: z.infer<typeof branchFilter>) {
    requireArea(user, 'hr');
    if (user.role !== 'ADMIN' && branch !== undefined && branch !== user.branch) throw new ForbiddenException();
    return this.policy.get(user.tenantId, undefined, branch ?? (user.role === 'ADMIN' ? '' : user.branch));
  }
  @Put() save(@CurrentUser() user: SessionUser, @Body({ schema: update }) input: z.infer<typeof update>, @Query({ schema: branchFilter }) { branch }: z.infer<typeof branchFilter>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.policy.save(user, input, branch);
  }
}
