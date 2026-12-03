import { Body, ConflictException, Controller, Get, HttpCode, Param, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';
import { requireArea } from './access-policy.js';
import { attendanceDay, AttendancePolicy, currentAttendance, dailyAttendanceKey, lockAttendance } from './attendance-policy.js';
import { evidenceKey, readCheckInEvidence, sealEvidence, type CheckInPhoto } from './attendance-evidence.js';

const attendanceType = 'hr-attendance';
const photo = FileInterceptor('photo', { limits: { fileSize: 1_500_000, files: 1, fields: 1, fieldSize: 512 } });

@Controller('api/hr/attendance/me')
@UseGuards(AuthGuard, StaffGuard)
export class AttendanceController {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents, private readonly policy: AttendancePolicy) {}

  @Get()
  async today(@CurrentUser() user: SessionUser) {
    requireArea(user, 'hr');
    const instant = new Date();
    const policy = await this.policy.get(user.tenantId, this.db, user.branch);
    const { date, entry } = await currentAttendance(this.db, user, policy, instant);
    return { ...attendanceDay(policy, date, instant), date, status: 'Not checked in', ...entry?.data as Prisma.InputJsonObject, requireLocation: policy.requireLocation, requirePhoto: policy.requirePhoto };
  }

  @Post(':action') @HttpCode(200) @UseInterceptors(photo)
  async clock(@CurrentUser() user: SessionUser, @Param('action') action: string, @Body('location') coordinates?: string, @UploadedFile() uploaded?: CheckInPhoto) {
    requireArea(user, 'hr');
    if (!['in', 'out'].includes(action)) throw new ConflictException('Choose check-in or check-out');
    const instant = new Date();
    const now = instant.toISOString();
    try {
      const record = await this.db.$transaction(async tx => {
        await lockAttendance(tx, user.tenantId, user.id);
        const policy = await this.policy.get(user.tenantId, tx, user.branch);
        const { date, entry } = await currentAttendance(tx, user, policy, instant);
        const byDay = dailyAttendanceKey(user.tenantId, user.id, date);
        let result;
        if (action === 'in') {
          const expected = attendanceDay(policy, date, instant);
          if (expected.workday === 'Off day') throw new ConflictException('Today is an off day in your work-week settings');
          const evidence = readCheckInEvidence(policy, coordinates, uploaded);
          result = await tx.crmRecord.create({ data: { ...byDay, branch: user.branch, ownerId: user.id, title: user.name, data: { employeeId: user.id, department: user.department, date, status: 'Checked in', checkIn: now, ...expected, locationRecorded: Boolean(evidence.location), photoRecorded: Boolean(evidence.picture) } } });
          if (evidence.location || evidence.picture) await tx.crmRecord.create({ data: { ...evidenceKey(user.tenantId, result.id), title: 'Attendance evidence', data: { encrypted: sealEvidence(user.tenantId, result.id, evidence) } } });
        } else {
          const current = entry;
          const data = current?.data as Prisma.InputJsonObject | undefined;
          if (!current || data?.status !== 'Checked in') throw new ConflictException('There is no open check-in for today');
          result = await tx.crmRecord.update({ where: { id: current.id, updatedAt: current.updatedAt }, data: { data: { ...data, checkOut: now, status: 'Checked out' } } });
        }
        await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: action === 'in' ? 'check in' : 'check out', resource: attendanceType, resourceId: result.id } });
        return result;
      });
      this.events.changed(user.tenantId);
      return record.data;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2025'].includes(error.code)) throw new ConflictException('Attendance has already been recorded for this step');
      throw error;
    }
  }
}
