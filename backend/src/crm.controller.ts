import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, UseGuards, BadRequestException, NotFoundException, ForbiddenException, OnModuleInit, ConflictException, HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllowMfaSetup, AuthGuard, StaffGuard, CurrentUser, hashPassword, issueToken, verifyPassword } from './auth.js';
import type { SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { deliverEmail } from './email-delivery.js';
import { ProviderSettings } from './provider-settings.js';
import { z } from 'zod';
import { RecordsService, recordInput, recordPatch, recordScope } from './records.service.js';
import { phonePattern, placeCall } from './voice-provider.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { base32, decryptTotp, encryptTotp, matchCode } from './totp.js';
import { WorkspaceEvents } from './workspace-events.js';
import { IntegrationConfig } from './integration-config.js';
import { accessAreas, requireArea } from './access-policy.js';
import { SmsDelivery, smsInput } from './sms-delivery.js';
import { GoogleAppointmentSync } from './google-appointment-sync.js';
import { lockSignInPolicy, readSignInPolicy, requiresAuthenticator } from './sign-in-policy.js';

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const userRole = z.enum(['ADMIN', 'MANAGER', 'CALLER', 'HR', 'PARTNER']);
const userLocation = z.object({ branch: z.string().trim().max(80), department: z.string().trim().max(80) });
const accessRestrictions = z.array(z.enum(accessAreas)).max(accessAreas.length).transform(values => [...new Set(values)]).optional();
export const createUserSchema = userLocation.partial().extend({ name: z.string().trim().min(1).max(120), email: z.email().max(254), password: z.string().min(12).max(256), role: userRole.default('CALLER'), accessRestrictions });
const updateUserSchema = userLocation.extend({ role: userRole, isActive: z.boolean(), accessRestrictions }).partial();
const staffAccount = { id: true, name: true, email: true, role: true, branch: true, department: true, isActive: true, createdAt: true, accessRestrictions: true } as const;
const credentials = { password: z.string().min(1).max(256), code: z.string().regex(/^\d{6}$/) };
const accountSchema = z.strictObject({ name: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().pipe(z.email().max(254)), currentPassword: credentials.password.optional() });
const passwordSchema = z.strictObject({ currentPassword: credentials.password, newPassword: z.string().min(12, 'Use at least 12 characters for the new password').max(256) });
const staffLocation = (user: SessionUser) => ({ ...(['MANAGER', 'HR'].includes(user.role) && user.branch ? { branch: user.branch } : {}), ...(user.role === 'HR' && user.department ? { department: user.department } : {}) });

@Controller('auth')
export class AuthController implements OnModuleInit {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents) {}
  async onModuleInit() {
    const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
    if (!email || !password) return;
    if (password.length < 12) throw new Error('BOOTSTRAP_ADMIN_PASSWORD must contain at least 12 characters.');
    const tenantName = process.env.COMPANY_NAME || 'Admissions Workspace';
    let tenant = await this.db.tenant.findFirst();
    if (!tenant) tenant = await this.db.tenant.create({ data: { name: tenantName } });
    const existing = await this.db.user.findFirst({ where: { tenantId: tenant.id, OR: [{ email }, { role: 'ADMIN' }] }, select: { id: true } });
    if (!existing) await this.db.user.create({ data: { tenantId: tenant.id, name: process.env.BOOTSTRAP_ADMIN_NAME || 'Workspace Admin', email, passwordHash: await hashPassword(password), role: 'ADMIN' } });
  }
  @Post('login') @HttpCode(200)
  async login(@Req() request: { ip?: string; socket?: { remoteAddress?: string } }, @Body({ schema: z.object({ email: z.email().max(254), password: credentials.password, code: credentials.code.optional() }) }) body: { email: string; password: string; code?: string }) {
    const ip = request.ip || request.socket?.remoteAddress || 'unknown';
    const current = loginAttempts.get(ip);
    if (current && current.resetAt > Date.now() && current.count >= 8) throw new HttpException('Too many login attempts. Try again in 15 minutes.', HttpStatus.TOO_MANY_REQUESTS);
    const email = body.email.trim().toLowerCase();
    const user = await this.db.user.findFirst({ where: { email, isActive: true }, include: { tenant: true } });
    const valid = await verifyPassword(body.password, user?.passwordHash);
    const counter = user?.mfaSecret && valid ? matchCode(decryptTotp(user.mfaSecret, user.id), body.code, user.mfaCounter) : undefined;
    if (user?.mfaSecret && valid && !body.code) throw new ForbiddenException('Enter your authenticator code');
    if (!user || !valid || user.mfaSecret && counter === undefined) {
      const attempt = current && current.resetAt > Date.now() ? current : { count: 0, resetAt: Date.now() + 15 * 60 * 1000 };
      loginAttempts.set(ip, { ...attempt, count: attempt.count + 1 });
      if (user) void this.db.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'login failed', resource: 'session', ipAddress: ip } }).catch(() => undefined);
      throw new ForbiddenException('Invalid email, password, or authenticator code');
    }
    loginAttempts.delete(ip);
    const mfaManaged = requiresAuthenticator((await readSignInPolicy(this.db, user.tenantId)).mfa, user.role);
    const session = { id: user.id, tenantId: user.tenantId, name: user.name, email: user.email, role: user.role, branch: user.branch, department: user.department, company: user.tenant.name, sessionVersion: user.sessionVersion, mfaEnabled: !!user.mfaSecret, mfaManaged, mfaSetupRequired: mfaManaged && !user.mfaSecret, accessRestrictions: user.accessRestrictions };
    await this.db.$transaction(async tx => {
      if (counter !== undefined && !(await tx.user.updateMany({ where: { id: user.id, sessionVersion: user.sessionVersion, mfaCounter: { lt: counter } }, data: { mfaCounter: counter } })).count) throw new ForbiddenException('Use a fresh authenticator code');
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'login', resource: 'session', ipAddress: ip } });
    });
    return { token: issueToken(session), user: session };
  }
  @Get('me') @UseGuards(AuthGuard) @AllowMfaSetup()
  me(@CurrentUser() user: SessionUser) { return user; }

  @Patch('account') @UseGuards(AuthGuard)
  async account(@CurrentUser() user: SessionUser, @Body({ schema: accountSchema }) body: z.infer<typeof accountSchema>) {
    const changedEmail = body.email !== user.email;
    if (changedEmail) await this.confirmPassword(user, body.currentPassword);
    return this.saveOwnAccount(user, { name: body.name, email: body.email }, changedEmail, changedEmail ? 'change sign-in email' : 'update profile');
  }

  @Patch('password') @UseGuards(AuthGuard)
  async password(@CurrentUser() user: SessionUser, @Body({ schema: passwordSchema }) body: z.infer<typeof passwordSchema>) {
    await this.confirmPassword(user, body.currentPassword);
    if (body.newPassword === body.currentPassword) throw new BadRequestException('Choose a password different from your current password');
    return this.saveOwnAccount(user, { passwordHash: await hashPassword(body.newPassword) }, true, 'change password');
  }

  private async confirmPassword(user: SessionUser, password?: string) {
    if (!password) throw new BadRequestException('Enter your current password');
    const account = await this.db.user.findFirst({ where: { id: user.id, isActive: true, sessionVersion: user.sessionVersion }, select: { passwordHash: true } });
    const valid = await verifyPassword(password, account?.passwordHash);
    if (!account || !valid) throw new ForbiddenException('Current password is incorrect');
  }

  private async saveOwnAccount(user: SessionUser, changes: { name?: string; email?: string; passwordHash?: string }, rotate: boolean, action: string) {
    try {
      const updated = await this.db.$transaction(async tx => {
        const result = await tx.user.update({
          where: { id: user.id, tenantId: user.tenantId, isActive: true, sessionVersion: user.sessionVersion },
          data: { ...changes, ...(rotate ? { sessionVersion: { increment: 1 }, mfaPending: null, mfaExpiresAt: null } : {}) },
          select: { name: true, email: true, role: true, branch: true, department: true, sessionVersion: true },
        });
        await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action, resource: 'user', resourceId: user.id } });
        return result;
      });
      if (rotate) this.events.revoke(user);
      else this.events.changed(user.tenantId);
      const session = { ...user, ...updated };
      return { user: session, ...(rotate ? { token: issueToken(session) } : {}) };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new ConflictException('That sign-in email is already in use');
        if (error.code === 'P2025') throw new ConflictException('Your account changed. Refresh or sign in again.');
      }
      throw error;
    }
  }

  @Post('mfa/setup') @UseGuards(AuthGuard) @AllowMfaSetup() @HttpCode(200)
  async setupMfa(@CurrentUser() user: SessionUser, @Body({ schema: z.object({ password: credentials.password }) }) body: { password: string }) {
    const account = await this.db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (account.mfaSecret) throw new ConflictException('Two-factor authentication is already enabled');
    if (!await verifyPassword(body.password, account.passwordHash)) throw new ForbiddenException('Invalid password');
    const secret = randomBytes(20);
    const enabled = await this.db.user.updateMany({ where: { id: user.id, sessionVersion: user.sessionVersion, mfaSecret: null }, data: { mfaPending: encryptTotp(secret, user.id), mfaExpiresAt: new Date(Date.now() + 600_000) } });
    if (!enabled.count) throw new ConflictException('Account security changed. Sign in again.');
    return { secret: base32(secret) };
  }

  @Post('mfa/enable') @UseGuards(AuthGuard) @AllowMfaSetup() @HttpCode(200)
  async enableMfa(@CurrentUser() user: SessionUser, @Body({ schema: z.object({ code: credentials.code }) }) body: { code: string }) {
    const account = await this.db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!account.mfaPending || !account.mfaExpiresAt || account.mfaExpiresAt <= new Date()) throw new BadRequestException('Start a new setup');
    const counter = matchCode(decryptTotp(account.mfaPending, user.id), body.code, -1);
    if (counter === undefined) throw new ForbiddenException('Invalid authenticator code');
    await this.changeMfa(user, account.mfaPending, account.mfaPending, counter);
    return { enabled: true, token: issueToken({ ...user, sessionVersion: user.sessionVersion + 1, mfaEnabled: true, mfaSetupRequired: false }) };
  }

  @Post('mfa/disable') @UseGuards(AuthGuard) @HttpCode(200)
  async disableMfa(@CurrentUser() user: SessionUser, @Body({ schema: z.object(credentials) }) body: { password: string; code: string }) {
    if (user.mfaManaged) throw new ForbiddenException('Your workspace requires two-factor authentication');
    const account = await this.db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!account.mfaSecret) throw new ConflictException('Two-factor authentication is already disabled');
    if (!await verifyPassword(body.password, account.passwordHash) || matchCode(decryptTotp(account.mfaSecret, user.id), body.code, account.mfaCounter) === undefined) throw new ForbiddenException('Invalid password or authenticator code');
    await this.changeMfa(user, null, null, -1);
    return { enabled: false, token: issueToken({ ...user, sessionVersion: user.sessionVersion + 1, mfaEnabled: false }) };
  }

  private async changeMfa(user: SessionUser, pending: string | null, secret: string | null, counter: number) {
    await this.db.$transaction(async tx => {
      if (!secret) {
        await lockSignInPolicy(tx, user.tenantId);
        if (requiresAuthenticator((await readSignInPolicy(tx, user.tenantId)).mfa, user.role)) throw new ForbiddenException('Your workspace requires two-factor authentication');
      }
      const result = await tx.user.updateMany({ where: { id: user.id, sessionVersion: user.sessionVersion, ...(pending ? { mfaPending: pending } : {}) }, data: { mfaPending: null, mfaExpiresAt: null, mfaSecret: secret, mfaCounter: counter, sessionVersion: { increment: 1 } } });
      if (!result.count) throw new ConflictException('Account security changed. Sign in again.');
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: secret ? 'enable mfa' : 'disable mfa', resource: 'session' } });
    });
  }
}

@Controller('api') @UseGuards(AuthGuard, StaffGuard)
export class CrmController {
  constructor(private readonly db: PrismaService, private readonly records: RecordsService, private readonly events: WorkspaceEvents,
    private readonly calendar: GoogleAppointmentSync) {}
  @Get('records')
  list(@CurrentUser() user: SessionUser, @Query({ schema: z.object({ type: z.string().max(60).optional(), cursor: z.string().max(80).optional() }) }) query: { type?: string; cursor?: string }) {
    return this.records.list(user, query.type, query.cursor);
  }
  @Get('records/activity')
  recentNotes(@CurrentUser() user: SessionUser) { return this.records.recentNotes(user); }
  @Post('records')
  async create(@CurrentUser() user: SessionUser, @Body({ schema: recordInput }) body: z.infer<typeof recordInput>) {
    const record = await this.records.create(user, body);
    if (record.type === 'report-board') this.events.changed(user.tenantId);
    return this.calendar.sync(record);
  }
  @Patch('records/:id')
  async update(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: recordPatch }) body: z.infer<typeof recordPatch>) {
    const record = await this.records.update(user, id, body);
    if (record.type === 'report-board') this.events.changed(user.tenantId);
    return this.calendar.sync(record);
  }
  @Post('records/:id/google-calendar')
  @HttpCode(200)
  retryAppointment(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.calendar.retry(user, id); }
  @Post('records/:id/convert')
  convert(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.records.convert(user, id); }
  @Post('records/:id/merge') @HttpCode(200)
  async merge(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: z.object({ duplicateId: z.string().min(1).max(80) }) }) data: { duplicateId: string }) {
    const record = await this.records.mergeLeads(user, id, data.duplicateId);
    this.events.changed(user.tenantId);
    return record;
  }
  @Get('records/:id/timeline')
  timeline(@CurrentUser() user: SessionUser, @Param('id') id: string) { return this.records.timeline(user, id); }
  @Post('records/:id/comments')
  comment(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: z.object({ body: z.string().trim().min(1).max(4000) }) }) data: { body: string }) {
    return this.records.comment(user, id, data.body);
  }
  @Put('records/:id/favourite')
  favourite(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: z.object({ selected: z.boolean() }) }) data: { selected: boolean }) {
    return this.records.favourite(user, id, data.selected);
  }
  @Post('records/:id/review') @HttpCode(200)
  async reviewTask(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: z.object({ decision: z.enum(['approve', 'return']) }) }) data: { decision: 'approve' | 'return' }) {
    const updated = await this.records.reviewTask(user, id, data.decision);
    this.events.changed(user.tenantId);
    return updated;
  }
  @Get('directory')
  directory(@CurrentUser() user: SessionUser) {
    return this.db.user.findMany({ where: { tenantId: user.tenantId, isActive: true, ...(user.role === 'CALLER' ? { OR: [{ id: user.id }, { role: { in: ['ADMIN', 'MANAGER'] as const }, ...(user.branch ? { branch: { in: [user.branch, ''] } } : {}) }] } : staffLocation(user)) }, select: { id: true, name: true, role: true, branch: true, department: true }, orderBy: { name: 'asc' } });
  }
  @Get('users')
  async users(@CurrentUser() user: SessionUser) {
    if (!['ADMIN', 'MANAGER', 'HR'].includes(user.role)) throw new ForbiddenException();
    return this.db.user.findMany({ where: { tenantId: user.tenantId, ...staffLocation(user) }, select: staffAccount, orderBy: { name: 'asc' } });
  }
  @Get('audit')
  async auditHistory(@CurrentUser() user: SessionUser, @Query('q') q?: string, @Query('page') page?: string, @Query('kind') kind?: string) {
    if (!['ADMIN', 'HR'].includes(user.role)) throw new ForbiddenException();
    const search = typeof q === 'string' ? q.trim().slice(0, 100) : '';
    const filter = { contains: search, mode: 'insensitive' as const };
    const actors = search ? await this.db.user.findMany({ where: { tenantId: user.tenantId, OR: [{ name: filter }, { email: filter }] }, select: { id: true } }) : [];
    const visibleStaff = user.role === 'HR' ? await this.db.user.findMany({ where: { tenantId: user.tenantId, ...staffLocation(user) }, select: { id: true } }) : null;
    const where: Prisma.AuditEventWhereInput = { tenantId: user.tenantId, ...(kind === 'login' ? { resource: 'session' } : {}), ...(visibleStaff ? { userId: { in: visibleStaff.map(actor => actor.id) }, resource: { in: ['session', 'user', 'hr-attendance', 'leave', 'payroll', 'shift', 'performance', 'timesheet', 'employee-expense'] }, ...(kind === 'login' ? { resource: 'session' } : {}) } : {}), ...(search ? { OR: [{ action: filter }, { resource: filter }, { userId: { in: actors.map(actor => actor.id) } }] } : {}) };
    const offset = Math.min(10000, Math.max(0, Number.parseInt(page ?? '0', 10) || 0));
    const [events, total] = await this.db.$transaction([this.db.auditEvent.findMany({ where, omit: { detail: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 25, skip: offset * 25 }), this.db.auditEvent.count({ where })]);
    const userIds = [...new Set(events.map(event => event.userId).filter((id): id is string => Boolean(id)))];
    const users = await this.db.user.findMany({ where: { id: { in: userIds }, tenantId: user.tenantId }, select: { id: true, name: true, email: true } });
    const byId = new Map(users.map(actor => [actor.id, actor]));
    return { total, items: events.map(event => ({ ...event, actor: event.userId ? byId.get(event.userId) ?? null : null })) };
  }
  @Post('users')
  async createUser(@CurrentUser() user: SessionUser, @Body({ schema: createUserSchema }) body: z.infer<typeof createUserSchema>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    if (!body.name?.trim() || !body.email?.trim() || !body.password || body.password.length < 12) throw new BadRequestException('name, email, and a password of at least 12 characters are required');
    if (!['ADMIN','MANAGER','CALLER','HR','PARTNER'].includes(body.role || 'CALLER')) throw new BadRequestException('Invalid role');
    const email = body.email.trim().toLowerCase();
    if (await this.db.user.findUnique({ where: { email } })) throw new ConflictException('A user with this email already exists');
    const passwordHash = await hashPassword(body.password);
    return this.db.$transaction(async tx => {
      const account = await tx.user.create({ data: { tenantId: user.tenantId, name: body.name.trim(), email, passwordHash, role: body.role, branch: body.branch, department: body.department, accessRestrictions: body.accessRestrictions }, select: staffAccount });
      await this.records.audit(tx, user, 'create', 'user', account.id);
      return account;
    });
  }
  @Patch('users/:id')
  async updateUser(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: updateUserSchema }) body: z.infer<typeof updateUserSchema>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    if (user.id === id && (body.isActive === false || (body.role && body.role !== 'ADMIN'))) throw new BadRequestException('You cannot remove your own admin access');
    if (body.role && !['ADMIN','MANAGER','CALLER','HR','PARTNER'].includes(body.role)) throw new BadRequestException('Invalid role');
    const existing = await this.db.user.findFirst({ where: { id, tenantId: user.tenantId } });
    if (!existing) throw new NotFoundException('User not found');
    return this.db.$transaction(async tx => {
      const updated = await tx.user.update({ where: { id }, data: { ...body, ...(body.isActive !== undefined && body.isActive !== existing.isActive ? { sessionVersion: { increment: 1 } } : {}) }, select: staffAccount });
      if (body.branch !== undefined) await tx.crmRecord.updateMany({ where: { tenantId: user.tenantId, ownerId: id }, data: { branch: body.branch } });
      await this.records.audit(tx, user, 'update', 'user', id);
      return updated;
    });
  }
}

@Controller('api/messages') @UseGuards(AuthGuard, StaffGuard)
export class MessagesController {
  constructor(private readonly db: PrismaService, private readonly settings: ProviderSettings, private readonly integrations: IntegrationConfig, private readonly events: WorkspaceEvents, private readonly smsDelivery: SmsDelivery) {}
  @Post('email')
  async email(@CurrentUser() user: SessionUser, @Body({ schema: z.object({ to: z.email().max(254), subject: z.string().trim().min(1).max(200), text: z.string().trim().min(1).max(6000) }) }) body: { to: string; subject: string; text: string }) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'communications');
    const to = body.to.toLowerCase();
    const result = await deliverEmail({ ...body, to }, await this.integrations.resolve(user.tenantId, 'email'));
    const communication = await this.logMessage(user, 'email', to, body.subject, body.text);
    return { provider: result, communication };
  }
  @Post('whatsapp')
  async whatsapp(@CurrentUser() user: SessionUser, @Body({ schema: z.object({ to: z.string().regex(phonePattern), text: z.string().trim().min(1).max(4096) }) }) body: { to: string; text: string }) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'communications');
    const { token, phoneId, version } = await this.settings.sender(user.tenantId);
    const result = await this.post(`https://graph.facebook.com/${version}/${phoneId}/messages`, { messaging_product: 'whatsapp', recipient_type: 'individual', to: body.to.replace(/[^\d]/g, ''), type: 'text', text: { body: body.text } }, { Authorization: `Bearer ${token}` });
    const communication = await this.logMessage(user, 'whatsapp', body.to, '', body.text);
    return { provider: result, communication };
  }
  @Post('social/:channel')
  async social(@CurrentUser() user: SessionUser, @Param('channel') channel: string, @Body({ schema: z.object({ to: z.string().regex(/^\d{1,32}$/), text: z.string().trim().min(1).max(1000) }) }) body: { to: string; text: string }) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'communications');
    if (!['instagram', 'messenger'].includes(channel)) throw new NotFoundException('Unknown channel');
    const group = channel === 'instagram' ? 'instagram' : 'facebook';
    const config = await this.integrations.resolve(user.tenantId, group);
    if (config.INSTAGRAM_TOKEN_EXPIRES && Date.parse(config.INSTAGRAM_TOKEN_EXPIRES) <= Date.now()) throw new HttpException('Reconnect Instagram in Settings → Integrations', HttpStatus.SERVICE_UNAVAILABLE);
    const account = channel === 'instagram' ? config.INSTAGRAM_ACCOUNT_ID : config.META_PAGE_ID;
    const legacy = process.env.INBOUND_TENANT_ID === user.tenantId ? process.env : {};
    const id = account || legacy.META_PAGE_ID;
    const token = account ? (channel === 'instagram' ? config.INSTAGRAM_ACCESS_TOKEN : config.META_PAGE_ACCESS_TOKEN) : legacy.META_PAGE_ACCESS_TOKEN;
    const version = (account ? config.META_GRAPH_API_VERSION : legacy.META_GRAPH_API_VERSION) || 'v27.0';
    if (!id || !/^\d{1,32}$/.test(id) || !token || !/^v\d+\.\d+$/.test(version)) throw new HttpException('Connect this Meta channel in Settings → Integrations', HttpStatus.SERVICE_UNAVAILABLE);
    const incoming = await this.db.crmRecord.findFirst({ where: { AND: [
      recordScope(user), { type: 'communications' }, { data: { path: ['channel'], equals: channel } },
      { data: { path: ['recipient'], equals: body.to } }, { data: { path: ['direction'], equals: 'inbound' } },
      ...(account && !(channel === 'messenger' && legacy.META_PAGE_ID === account)
        ? [{ data: { path: ['accountId'], equals: account } }] : []),
    ] }, orderBy: { createdAt: 'desc' } });
    if (!incoming) throw new NotFoundException('Inbound conversation not found');
    const instagramLogin = Boolean(account && channel === 'instagram');
    const host = instagramLogin ? 'graph.instagram.com' : 'graph.facebook.com';
    const result = await this.post(`https://${host}/${version}/${id}/messages`, { recipient: { id: body.to }, ...(!instagramLogin ? { messaging_type: 'RESPONSE' } : {}), message: { text: body.text } }, { Authorization: `Bearer ${token}` });
    const communication = await this.logMessage(user, channel, body.to, '', body.text, incoming);
    return { provider: result, communication };
  }
  @Get('sms/status')
  smsStatus(@CurrentUser() user: SessionUser) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'communications');
    return this.smsDelivery.status(user.tenantId);
  }
  @Post('sms')
  @HttpCode(200)
  sms(@CurrentUser() user: SessionUser, @Body({ schema: smsInput }) input: z.infer<typeof smsInput>) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'communications');
    return this.smsDelivery.send(user, input);
  }
  @Post('call')
  async consentedCall(@CurrentUser() user: SessionUser, @Body({ schema: z.object({ to: z.string().regex(phonePattern), consent: z.literal(true), message: z.string().max(1000).optional() }) }) body: { to: string; consent: true; message?: string }) {
    if (user.role === 'HR') throw new ForbiddenException();
    requireArea(user, 'voice');
    const id = randomUUID().replaceAll('-', '');
    const payload = { channel: 'call', recipient: body.to, direction: 'outbound', owner: user.name };
    await this.db.crmRecord.create({ data: { id, tenantId: user.tenantId, ownerId: user.id, branch: user.branch, type: 'communications', title: body.to, data: { ...payload, status: 'Processing' } } });
    let result: Awaited<ReturnType<typeof placeCall>>;
    try { result = await placeCall({ ...body, id }, await this.integrations.calling(user.tenantId)); }
    catch (error) {
      await this.db.crmRecord.updateMany({ where: { id, data: { path: ['status'], equals: 'Processing' } }, data: { data: { ...payload, status: error instanceof HttpException ? 'Failed' : 'Needs review' } } });
      if (error instanceof HttpException) throw error;
      throw new HttpException('Call acceptance could not be confirmed. Check call history before retrying.', HttpStatus.BAD_GATEWAY);
    }
    const communication = await this.db.$transaction(async tx => {
      await tx.crmRecord.updateMany({ where: { id, data: { path: ['status'], equals: 'Processing' } }, data: { identity: result.reference, data: { ...payload, status: 'Initiated', provider: result.provider, reference: result.reference } } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'send', resource: 'call', resourceId: id } });
      return tx.crmRecord.findUniqueOrThrow({ where: { id } });
    });
    return { provider: result, communication };
  }
  private async logMessage(user: SessionUser, channel: string, to: string, subject: string, text: string, thread?: { ownerId: string | null; branch: string; title: string }) {
    const detail = `${channel === 'whatsapp' ? 'WhatsApp' : channel === 'email' ? 'Email' : channel} · ${subject || text.slice(0, 70)}`;
    const record = await this.db.$transaction(async tx => {
      const result = await tx.crmRecord.create({ data: { tenantId: user.tenantId, ownerId: thread ? thread.ownerId : user.id, branch: thread?.branch ?? user.branch, type: 'communications', title: thread?.title || to, data: { detail, due: new Date().toISOString(), status: 'Sent', owner: user.name, channel, recipient: to, subject, message: text, direction: 'outbound' } } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'send', resource: channel, resourceId: result.id } });
      return result;
    });
    this.events.changed(user.tenantId);
    return record;
  }
  private async post(url: string, body: unknown, headers: Record<string, string>) {
    const formBody = body instanceof URLSearchParams;
    const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { 'Content-Type': formBody ? 'application/x-www-form-urlencoded' : 'application/json', ...headers }, body: typeof body === 'string' || formBody ? body : JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new BadRequestException({ message: 'Messaging provider rejected the request', providerStatus: response.status, details: data });
    return data;
  }
}
