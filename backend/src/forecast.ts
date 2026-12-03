import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { forecastCurrencies, RecordsService, stages } from './records.service.js';
import { defaultOpportunityStages } from './sales-pipelines.js';

const probability = z.object({ stage: z.string().trim().min(1).max(120), percent: z.number().int().min(0).max(100) });
const target = z.object({ ownerId: z.string().min(1).max(80), currency: forecastCurrencies, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), amount: z.number().min(0).max(1_000_000_000) });
const profile = z.object({ probabilities: z.array(probability).max(150), targets: z.array(target).max(600) });
const change = profile.extend({ version: z.iso.datetime().nullable() });
const keyFor = (tenantId: string) => ({ tenantId, type: 'report-forecast', identity: 'workspace' });
const starter = { probabilities: [{ stage: 'New enquiry', percent: 10 }, { stage: 'Contacted', percent: 25 }, { stage: 'Counselling', percent: 50 }, { stage: 'Qualified', percent: 75 }], targets: [] };

@Controller('api/forecast') @UseGuards(AuthGuard, StaffGuard)
export class ForecastController {
  constructor(private readonly db: PrismaService, private readonly records: RecordsService) {}

  @Get() async get(@CurrentUser() user: SessionUser) {
    requireArea(user, 'reports');
    requireArea(user, 'leads');
    if (user.role === 'HR') throw new ForbiddenException();
    const saved = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: keyFor(user.tenantId) } });
    const data = profile.safeParse(saved?.data).data || starter;
    const visible = user.role === 'ADMIN' ? undefined : await this.db.user.findMany({ where: {
      tenantId: user.tenantId, isActive: true, role: { not: 'PARTNER' }, ...(user.role === 'CALLER' ? { id: user.id } : user.branch ? { branch: { in: [user.branch, ''] } } : {}),
    }, select: { id: true } });
    const ownerIds = visible && new Set(visible.map(person => person.id));
    return { ...data, targets: ownerIds ? data.targets.filter(row => ownerIds.has(row.ownerId)) : data.targets, version: saved?.updatedAt.toISOString() || null };
  }

  @Put() async save(@CurrentUser() user: SessionUser, @Body({ schema: change }) next: z.infer<typeof change>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const key = keyFor(user.tenantId);
    const { version, ...data } = next;
    const members = [...new Set(data.targets.map(row => row.ownerId))];
    const targetKeys = new Set(data.targets.map(row => `${row.month}:${row.currency}:${row.ownerId}`));
    const stageNames = new Set(data.probabilities.map(row => row.stage));
    if (targetKeys.size !== data.targets.length || stageNames.size !== data.probabilities.length) throw new BadRequestException('Use one probability per stage and one target per member, month and currency');
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.tenantId}), hashtext('forecast-settings'))`;
      const [current, eligible, custom] = await Promise.all([
        tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } }),
        tx.user.findMany({ where: { tenantId: user.tenantId, id: { in: members }, role: { not: 'PARTNER' } }, select: { id: true } }),
        tx.crmRecord.findMany({ where: { tenantId: user.tenantId, type: { in: ['lead-stage', 'sales-pipeline'] } }, select: { type: true, title: true, data: true } }),
      ]);
      if ((current?.updatedAt.toISOString() || null) !== version) throw new ConflictException('Forecast settings changed. Reload before saving');
      const available = new Set([...stages, ...defaultOpportunityStages, ...custom.flatMap(row => {
        if (row.type === 'lead-stage') return [row.title];
        return z.array(z.string()).safeParse((row.data as { stageNames?: unknown }).stageNames).data || [];
      })]);
      if (eligible.length !== members.length || data.probabilities.some(row => !available.has(row.stage))) throw new BadRequestException('Choose valid workspace stages and team members');
      const saved = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Sales forecast settings', data }, update: { data } });
      await this.records.audit(tx, user, 'configure forecast', 'report-forecast', saved.id);
      return { ...data, version: saved.updatedAt.toISOString() };
    });
  }
}
