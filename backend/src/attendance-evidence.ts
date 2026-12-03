import { BadRequestException, Controller, ForbiddenException, Get, NotFoundException, Param, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { AttendancePolicy } from './attendance-policy.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';

export type CheckInPhoto = { buffer: Buffer; mimetype: string };
const location = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracy: z.number().min(0).max(100000) });
type Evidence = { location?: z.infer<typeof location>; picture?: { type: 'image/jpeg' | 'image/png'; base64: string } };
const evidenceType = 'attendance-evidence';
export const evidenceKey = (tenantId: string, attendanceId: string) => ({ tenantId, type: evidenceType, identity: attendanceId });

export function readCheckInEvidence(policy: Awaited<ReturnType<AttendancePolicy['get']>>, coordinates?: string, file?: CheckInPhoto) {
  const result: Evidence = {};
  if (policy.requireLocation) {
    try { result.location = location.parse(JSON.parse(coordinates || '')); }
    catch { throw new BadRequestException('Share a current location to check in'); }
  }
  if (policy.requirePhoto) {
    const jpeg = file?.mimetype === 'image/jpeg' && file.buffer.subarray(0, 3).toString('hex') === 'ffd8ff';
    const png = file?.mimetype === 'image/png' && file.buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    if (!file || !(jpeg || png)) throw new BadRequestException('Attach a JPEG or PNG check-in photo');
    result.picture = { type: jpeg ? 'image/jpeg' : 'image/png', base64: file.buffer.toString('base64') };
  }
  return result;
}

function key() {
  const source = process.env.AUTH_SECRET;
  if (!source || source.length < 32) throw new ServiceUnavailableException('Attendance evidence storage is unavailable');
  return createHmac('sha256', source).update('telecalling-attendance-evidence').digest();
}

export function sealEvidence(tenantId: string, id: string, evidence: Evidence) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(`${tenantId}:${id}`));
  const content = Buffer.concat([cipher.update(JSON.stringify(evidence), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64url');
}

@Controller('api/hr/attendance-evidence') @UseGuards(AuthGuard, StaffGuard)
export class AttendanceEvidenceController {
  constructor(private readonly db: PrismaService) {}

  @Get(':id') async get(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    requireArea(user, 'hr');
    if (!['ADMIN', 'HR'].includes(user.role)) throw new ForbiddenException();
    const record = await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'hr-attendance' }] }, select: { id: true } });
    if (!record) throw new NotFoundException('Attendance record not found');
    const evidence = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: evidenceKey(user.tenantId, id) } });
    if (!evidence) throw new NotFoundException('No evidence is attached to this check-in');
    let data: Evidence;
    try {
      const encrypted = Buffer.from((evidence.data as { encrypted: string }).encrypted, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key(), encrypted.subarray(0, 12));
      decipher.setAAD(Buffer.from(`${user.tenantId}:${id}`));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      data = JSON.parse(Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString('utf8')) as Evidence;
    } catch { throw new ServiceUnavailableException('The check-in evidence could not be read'); }
    await this.db.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'view check-in evidence', resource: 'hr-attendance', resourceId: id } });
    return data;
  }
}
