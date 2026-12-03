import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { CrmRecord, Prisma } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuthGuard, CurrentUser, issueToken, StaffGuard, verifyPassword, type SessionUser } from './auth.js';
import { companyAuthorization, companyIdentity, companyProvider, directoryId, googleDomain } from './company-identity-provider.js';
import { connectionState, frontendRedirect } from './connection-attempt.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { decryptTotp, matchCode } from './totp.js';

const settingsType = 'company-sign-in';
const attemptsType = 'company-sign-in-attempt';
const linksType = 'company-sign-in-identity';
const callbackPath = '/company-sign-in/callback';
const lifetime = 10 * 60_000;
const workspaceCode = z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{2,47}$/, 'Use 3–48 letters, digits, or hyphens for the workspace code');
const settingsSchema = z.object({ enabled: z.boolean(), slug: workspaceCode, provider: companyProvider,
  organization: z.string().trim().min(1).max(253), clientId: z.string().trim().min(1).max(500) });
const saveSchema = settingsSchema.extend({ version: z.iso.datetime().nullable(), clientSecret: z.string().trim().min(1).max(1024).optional() });
const password = z.string().min(1).max(256);
const beginSchema = z.strictObject({ slug: workspaceCode, proof: connectionState });
const linkSchema = z.strictObject({ proof: connectionState, password });
const proofSchema = z.strictObject({ state: connectionState, proof: connectionState });
const completeSchema = proofSchema.extend({ code: z.string().min(1).max(4096) });
const codeSchema = proofSchema.extend({ code: z.string().regex(/^\d{6}$/) });
const attemptSchema = z.object({ revision: z.string(), proof: connectionState, until: z.number(),
  phase: z.enum(['Authorizing', 'Verifying', 'MFA']), verifier: z.string(), nonce: connectionState,
  userId: z.string().optional(), sessionVersion: z.number().optional(), identity: z.string().optional(), tries: z.number().default(0) });
type Attempt = z.infer<typeof attemptSchema>;
type Settings = z.infer<typeof settingsSchema>;
type Proof = z.infer<typeof proofSchema>;
type Db = Pick<PrismaService, 'crmRecord'>;

const settingsKey = (tenantId: string) => ({ tenantId, type: settingsType, identity: 'workspace' });
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const random = () => randomBytes(32).toString('base64url');
const realm = (settings: Settings) => `${settings.provider}:${settings.organization}:${settings.clientId}`;
const identityKey = (tenantId: string, identity: string) => ({ tenantId, type: linksType, identity });
const unavailable = () => new ForbiddenException('Company sign-in is unavailable for this workspace');
const expired = () => new ForbiddenException('This sign-in request expired or was already used. Start again.');
const callback = () => {
  const url = frontendRedirect(process.env.COMPANY_SIGN_IN_REDIRECT_URI, callbackPath);
  return url && new URL(url).pathname === callbackPath ? url : '';
};

@Injectable()
export class CompanySignIn {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly auth: AuthGuard) {}

  async settings(user: SessionUser) {
    this.requireAdmin(user);
    const row = await this.readSettings(this.db, user.tenantId);
    return this.settingsView(row, !!(await this.config.companyCredentials(user.tenantId)).COMPANY_CLIENT_SECRET);
  }

  async save(user: SessionUser, input: z.infer<typeof saveSchema>) {
    this.requireAdmin(user);
    const { version, clientSecret, ...data } = input;
    const org = (data.provider === 'google' ? googleDomain : directoryId).safeParse(data.organization);
    if (!org.success) throw new BadRequestException(data.provider === 'google' ? 'Enter a Google Workspace domain' : 'Enter a Microsoft Entra work directory tenant ID');
    data.organization = org.data;
    if (data.enabled && !callback()) throw new BadRequestException('Configure the company sign-in callback before enabling it');
    return this.db.$transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('company-sign-in-workspace-codes'))::text`;
      await this.lock(tx, user.tenantId);
      const admin = await tx.user.findFirst({ where: { ...this.activeStaff(user.tenantId, user.id, user.sessionVersion), role: 'ADMIN' }, select: { id: true } });
      if (!admin) throw new ForbiddenException();
      const current = await this.readSettings(tx, user.tenantId);
      if ((current?.updatedAt.toISOString() ?? null) !== version) throw new ConflictException('Company sign-in settings changed. Reload before saving.');
      const conflicting = await tx.crmRecord.findFirst({ where: { type: settingsType, tenantId: { not: user.tenantId }, data: { path: ['slug'], equals: data.slug } }, select: { id: true } });
      if (conflicting) throw new ConflictException('This workspace code is already in use');
      const previous = settingsSchema.safeParse(current?.data).data;
      const secrets = await this.config.companyCredentials(user.tenantId, tx);
      if (!clientSecret && (data.enabled && !secrets.COMPANY_CLIENT_SECRET || secrets.COMPANY_CLIENT_SECRET && previous && realm(previous) !== realm(data))) {
        throw new BadRequestException('Enter the client secret for this identity provider');
      }
      if (clientSecret) await this.config.storeCompanyCredentials(tx, user.tenantId, { COMPANY_CLIENT_SECRET: clientSecret });
      const key = settingsKey(user.tenantId);
      const updatedAt = new Date(Math.max(Date.now(), (current?.updatedAt.getTime() ?? 0) + 1));
      const row = await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Company sign-in', data }, update: { data, updatedAt } });
      await this.audit(tx, user, 'configure company sign-in', settingsType, row.id);
      return this.settingsView(row, !!(clientSecret || secrets.COMPANY_CLIENT_SECRET));
    });
  }

  async account(user: SessionUser) {
    const row = await this.readSettings(this.db, user.tenantId);
    const settings = settingsSchema.safeParse(row?.data).data;
    if (!settings) return { enabled: false, linked: false };
    const linked = await this.db.crmRecord.findFirst({ where: this.ownedLink(user, settings), select: { id: true } });
    return { enabled: settings.enabled, linked: !!linked, provider: settings.provider };
  }

  async begin(input: z.infer<typeof beginSchema>) {
    const row = await this.db.crmRecord.findFirst({ where: { type: settingsType, data: { path: ['slug'], equals: input.slug } } });
    if (!row) throw unavailable();
    return this.authorize(row, input.proof);
  }

  async beginLink(user: SessionUser, input: z.infer<typeof linkSchema>) {
    await this.confirmPassword(user, input.password);
    const row = await this.readSettings(this.db, user.tenantId);
    if (!row) throw unavailable();
    return this.authorize(row, input.proof, user);
  }

  async unlink(user: SessionUser, value: string) {
    await this.confirmPassword(user, value);
    return this.db.$transaction(async tx => {
      await this.lock(tx, user.tenantId);
      if (!await tx.user.findFirst({ where: this.activeStaff(user.tenantId, user.id, user.sessionVersion), select: { id: true } })) throw expired();
      const settings = settingsSchema.safeParse((await this.readSettings(tx, user.tenantId))?.data).data;
      if (!settings) return { linked: false };
      const result = await tx.crmRecord.deleteMany({ where: this.ownedLink(user, settings) });
      if (result.count) await this.audit(tx, user, 'unlink company sign-in', linksType);
      await tx.crmRecord.deleteMany({ where: { tenantId: user.tenantId, type: attemptsType, ownerId: user.id } });
      return { linked: false };
    });
  }

  async complete(input: z.infer<typeof completeSchema>, user?: SessionUser, ipAddress?: string) {
    const { row, attempt } = await this.attempt(input, 'Authorizing');
    if (user ? attempt.userId !== user.id || row.tenantId !== user.tenantId || attempt.sessionVersion !== user.sessionVersion : !!attempt.userId) throw expired();
    const { settings } = await this.checkSettings(this.db, row.tenantId, attempt.revision);
    await this.advance(this.db, row, { ...attempt, phase: 'Verifying' });
    const connection = await this.connection(row.tenantId, settings);
    const { subject, email } = await companyIdentity(connection, input.code, attempt.verifier, attempt.nonce);
    const identity = digest(JSON.stringify([realm(settings), subject]));
    const result = await this.db.$transaction(async tx => {
      await this.lock(tx, row.tenantId);
      await this.checkSettings(tx, row.tenantId, attempt.revision);
      const current = await tx.crmRecord.findFirst({ where: { id: row.id, data: { path: ['phase'], equals: 'Verifying' } } });
      if (!current || attempt.until <= Date.now()) throw expired();
      const key = identityKey(row.tenantId, identity);
      const linked = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } });
      const userId = user?.id ?? linked?.ownerId;
      if (!userId) throw new ForbiddenException('Link your company account in workspace security settings first');
      const account = await tx.user.findFirst({ where: this.activeStaff(row.tenantId, userId, user?.sessionVersion) });
      if (!account) throw new ForbiddenException('This company account cannot access the workspace');
      if (user) {
        if (email && account.email.toLowerCase() !== email) throw new ForbiddenException('Choose the Google Workspace account matching your CRM email');
        if (linked && linked.ownerId !== user.id) throw new ConflictException('This company account is already linked');
        const existing = await tx.crmRecord.findFirst({ where: this.ownedLink(user, settings), select: { identity: true } });
        if (existing && existing.identity !== identity) throw new ConflictException('Unlink your current company account before linking another');
        if (!linked) {
          await tx.crmRecord.create({ data: { ...key, ownerId: user.id, title: 'Company identity', data: { realm: realm(settings) } } });
          await this.audit(tx, user, 'link company sign-in', linksType);
        }
        await tx.crmRecord.delete({ where: { id: current.id } });
        return { linked: true } as const;
      }
      const session = { id: account.id, tenantId: account.tenantId, sessionVersion: account.sessionVersion };
      if (account.mfaSecret) {
        await this.advance(tx, current, { ...attempt, phase: 'MFA', verifier: '', userId: account.id, sessionVersion: account.sessionVersion, identity }, account.id);
        return { requiresCode: true } as const;
      }
      await tx.crmRecord.delete({ where: { id: current.id } });
      await this.audit(tx, session, 'login', 'session', undefined, ipAddress);
      return { session, mfa: false } as const;
    });
    return result.session ? this.session(result.session, result.mfa) : result;
  }

  async code(input: z.infer<typeof codeSchema>, ipAddress?: string) {
    const { row, attempt } = await this.attempt(input, 'MFA');
    const { userId, identity, sessionVersion } = attempt;
    if (!userId || !identity || sessionVersion === undefined || attempt.tries >= 5) throw expired();
    const key = identityKey(row.tenantId, identity);
    const session = await this.db.$transaction(async tx => {
      await this.lock(tx, row.tenantId);
      await this.checkSettings(tx, row.tenantId, attempt.revision);
      if (attempt.until <= Date.now()) throw expired();
      await this.advance(tx, row, { ...attempt, tries: attempt.tries + 1 });
      const linked = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key }, select: { ownerId: true } });
      const account = await tx.user.findFirst({ where: this.activeStaff(row.tenantId, userId, sessionVersion) });
      if (!account?.mfaSecret || linked?.ownerId !== account.id) throw expired();
      const counter = matchCode(decryptTotp(account.mfaSecret, account.id), input.code, account.mfaCounter);
      if (counter === undefined) return null;
      const updated = await tx.user.updateMany({ where: { ...this.activeStaff(row.tenantId, account.id, account.sessionVersion), mfaCounter: { lt: counter } }, data: { mfaCounter: counter } });
      if (!updated.count) return null;
      await tx.crmRecord.delete({ where: { id: row.id } });
      const session = { id: account.id, tenantId: account.tenantId, sessionVersion: account.sessionVersion };
      await this.audit(tx, session, 'login', 'session', undefined, ipAddress);
      return session;
    });
    if (!session) throw new ForbiddenException('Enter a fresh authenticator code');
    return this.session(session, true);
  }

  private async authorize(row: CrmRecord, proof: string, user?: SessionUser) {
    const settings = settingsSchema.safeParse(row.data).data;
    if (!settings?.enabled) throw unavailable();
    const connection = await this.connection(row.tenantId, settings);
    const state = random();
    const nonce = random();
    const verifier = randomBytes(48).toString('base64url');
    await this.db.crmRecord.deleteMany({ where: { type: attemptsType, tenantId: row.tenantId, createdAt: { lt: new Date(Date.now() - lifetime) } } });
    const data = { revision: row.updatedAt.toISOString(), proof: digest(proof), nonce, verifier, phase: 'Authorizing' as const, until: Date.now() + lifetime,
      ...(user ? { userId: user.id, sessionVersion: user.sessionVersion } : {}) };
    await this.db.crmRecord.create({ data: { tenantId: row.tenantId, type: attemptsType, identity: digest(state), title: 'Company sign-in request', ownerId: user?.id, data } });
    return { url: companyAuthorization(connection, { state, nonce, challenge: digest(verifier), email: user?.email }) };
  }

  private async attempt(input: Proof, phase: Attempt['phase']) {
    const row = await this.db.crmRecord.findFirst({ where: { type: attemptsType, identity: digest(input.state) } });
    const attempt = attemptSchema.safeParse(row?.data).data;
    if (!row || !attempt || attempt.phase !== phase || attempt.until <= Date.now() || !timingSafeEqual(Buffer.from(attempt.proof), Buffer.from(digest(input.proof)))) throw expired();
    return { row, attempt };
  }

  private async advance(db: Db, row: CrmRecord, attempt: Attempt, ownerId?: string) {
    const result = await db.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt, data: { equals: row.data as Prisma.InputJsonValue } }, data: { data: attempt, ownerId } });
    if (!result.count) throw expired();
  }

  private readSettings(db: Db, tenantId: string) {
    return db.crmRecord.findUnique({ where: { tenantId_type_identity: settingsKey(tenantId) } });
  }

  private async checkSettings(db: Db, tenantId: string, revision: string) {
    const row = await this.readSettings(db, tenantId);
    const settings = settingsSchema.safeParse(row?.data).data;
    if (!settings?.enabled || row?.updatedAt.toISOString() !== revision) throw expired();
    return { settings };
  }

  private async connection(tenantId: string, settings: Settings) {
    const { COMPANY_CLIENT_SECRET: clientSecret } = await this.config.companyCredentials(tenantId);
    const redirectUri = callback();
    if (!clientSecret || !redirectUri) throw unavailable();
    return { ...settings, clientSecret, redirectUri };
  }

  private settingsView(row: CrmRecord | null, hasSecret: boolean) {
    const settings = settingsSchema.safeParse(row?.data).data;
    return { ...settings, enabled: settings?.enabled ?? false, version: row?.updatedAt.toISOString() ?? null, hasSecret, redirectUri: callback() };
  }

  private requireAdmin(user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
  }

  private activeStaff(tenantId: string, id: string, sessionVersion?: number) {
    return { tenantId, id, sessionVersion, isActive: true, role: { not: 'PARTNER' as const } };
  }

  private async confirmPassword(user: SessionUser, value: string) {
    const account = await this.db.user.findFirst({ where: this.activeStaff(user.tenantId, user.id, user.sessionVersion), select: { passwordHash: true } });
    if (!await verifyPassword(value, account?.passwordHash) || !account) throw new ForbiddenException('Enter your current workspace password');
  }

  private ownedLink(user: SessionUser, settings: Settings) {
    return { tenantId: user.tenantId, type: linksType, ownerId: user.id, data: { path: ['realm'], equals: realm(settings) } };
  }

  private lock(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`company-sign-in:${tenantId}`}))::text`;
  }

  private audit(tx: Prisma.TransactionClient, user: Pick<SessionUser, 'tenantId' | 'id'>, action: string, resource: string, resourceId?: string, ipAddress?: string) {
    return tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action, resource, resourceId, ipAddress, detail: 'Company sign-in' } });
  }

  private async session(account: Pick<SessionUser, 'id' | 'tenantId' | 'sessionVersion'>, mfa: boolean) {
    const user = await this.auth.loadUser(account);
    if (user.role === 'PARTNER' || user.mfaEnabled !== mfa) throw expired();
    return { user, token: issueToken(user) };
  }
}

@Controller('api/settings/company-sign-in') @UseGuards(AuthGuard, StaffGuard)
export class CompanySignInSettingsController {
  constructor(private readonly service: CompanySignIn) {}
  @Get() settings(@CurrentUser() user: SessionUser) { return this.service.settings(user); }
  @Put() save(@CurrentUser() user: SessionUser, @Body({ schema: saveSchema }) body: z.infer<typeof saveSchema>) { return this.service.save(user, body); }
}

@Controller('api/account/company-sign-in') @UseGuards(AuthGuard, StaffGuard)
export class CompanySignInAccountController {
  constructor(private readonly service: CompanySignIn) {}
  @Get() account(@CurrentUser() user: SessionUser) { return this.service.account(user); }
  @Post('begin') @HttpCode(200) begin(@CurrentUser() user: SessionUser, @Body({ schema: linkSchema }) body: z.infer<typeof linkSchema>) { return this.service.beginLink(user, body); }
  @Post('complete') @HttpCode(200) complete(@CurrentUser() user: SessionUser, @Body({ schema: completeSchema }) body: z.infer<typeof completeSchema>) { return this.service.complete(body, user); }
  @Post('unlink') @HttpCode(200) unlink(@CurrentUser() user: SessionUser, @Body({ schema: z.strictObject({ password }) }) body: { password: string }) { return this.service.unlink(user, body.password); }
}

@Controller('auth/company')
export class PublicCompanySignInController {
  constructor(private readonly service: CompanySignIn) {}
  @Post('begin') @HttpCode(200) begin(@Body({ schema: beginSchema }) body: z.infer<typeof beginSchema>) { return this.service.begin(body); }
  @Post('complete') @HttpCode(200) complete(@Body({ schema: completeSchema }) body: z.infer<typeof completeSchema>, @Req() req: { ip?: string }) { return this.service.complete(body, undefined, req.ip); }
  @Post('code') @HttpCode(200) code(@Body({ schema: codeSchema }) body: z.infer<typeof codeSchema>, @Req() req: { ip?: string }) { return this.service.code(body, req.ip); }
}
