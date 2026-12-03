import { BadGatewayException, BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { requireArea } from './access-policy.js';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { frontendRedirect } from './connection-attempt.js';
import { IntegrationConfig, type RuntimeConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { WorkspaceEvents } from './workspace-events.js';

const oauthType = 'google-calendar-oauth';
const oauthIdentity = 'workspace';
const calendarScope = 'https://www.googleapis.com/auth/calendar.events.owned';
const calendarDetailsScope = 'https://www.googleapis.com/auth/calendar.calendars.readonly';
const busyScope = 'https://www.googleapis.com/auth/calendar.events.freebusy';
const busyInput = z.object({ checkAvailability: z.boolean().optional() }).optional();
const busyResult = z.object({ busy: z.array(z.object({ start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }) })), errors: z.array(z.unknown()).optional() });
const tokenResponse = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1).optional(), scope: z.string().optional() });
const primaryCalendar = z.object({
  id: z.string().min(1), summary: z.string().optional(),
  conferenceProperties: z.object({ allowedConferenceSolutionTypes: z.array(z.string()).optional() }).optional(),
});
const oauthInput = z.object({ code: z.string().min(1).max(4096), state: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const oauthAttempt = z.object({ hash: z.string(), verifier: z.string(), expiresAt: z.number(), used: z.boolean().optional(), sessionVersion: z.number(), checkAvailability: z.boolean().optional() });
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

function oauthSettings(app?: RuntimeConfig) {
  const clientId = app?.clientId ?? process.env.GOOGLE_CALENDAR_CLIENT_ID?.trim();
  const clientSecret = app?.clientSecret ?? process.env.GOOGLE_CALENDAR_CLIENT_SECRET?.trim();
  const redirectUri = frontendRedirect(app ? undefined : process.env.GOOGLE_CALENDAR_REDIRECT_URI?.trim(), '/google-calendar/callback');
  return { clientId, clientSecret, workspaceApp: !!app, redirectUri: redirectUri && new URL(redirectUri).pathname === '/google-calendar/callback' ? redirectUri : undefined };
}

async function googleToken(input: URLSearchParams) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000), body: input,
  }).catch(() => { throw new BadGatewayException('Google did not respond. Try again.'); });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 500 || response.status === 429) throw new BadGatewayException('Google could not authorize this request. Try again.');
    throw new BadRequestException('Google could not authorize the calendar. Reconnect it in Settings → Integrations.');
  }
  const result = tokenResponse.safeParse(await response.json().catch(() => null));
  if (!result.success) throw new BadGatewayException('Google returned an incomplete authorization response.');
  return result.data;
}

@Injectable()
export class GoogleCalendarConnection {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig, private readonly events: WorkspaceEvents) {}

  async status(user: SessionUser) {
    const settings = oauthSettings(await this.config.oauthApplication(user.tenantId, 'google'));
    const connection = await this.config.googleCalendar(user.tenantId);
    const configured = Boolean(settings.clientId && settings.clientSecret && settings.redirectUri);
    return {
      configured, connected: Boolean(configured && connection?.refreshToken && connection.clientId === settings.clientId),
      saved: Boolean(connection?.refreshToken), calendar: connection?.label || '', supportsMeet: connection?.supportsMeet !== 'false', supportsFreeBusy: connection?.supportsFreeBusy === 'true',
      ...(user.role === 'ADMIN' ? { redirectUri: settings.redirectUri } : {}),
    };
  }

  private async credentials(tenantId: string) {
    const { clientId, clientSecret, redirectUri, workspaceApp } = oauthSettings(await this.config.oauthApplication(tenantId, 'google'));
    if (!clientId || !clientSecret || !redirectUri) throw new ServiceUnavailableException('Configure Google Calendar OAuth on the server first.');
    return { clientId, clientSecret, redirectUri, workspaceApp };
  }

  async begin(user: SessionUser, checkAvailability = false) {
    const { clientId, redirectUri } = await this.credentials(user.tenantId);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(48).toString('base64url');
    const data = { hash: digest(state), verifier, expiresAt: Date.now() + 10 * 60_000, sessionVersion: user.sessionVersion, checkAvailability };
    await this.db.crmRecord.upsert({
      where: { tenantId_type_identity: { tenantId: user.tenantId, type: oauthType, identity: oauthIdentity } },
      update: { data, ownerId: user.id },
      create: { tenantId: user.tenantId, type: oauthType, identity: oauthIdentity, ownerId: user.id, title: 'Google Calendar authorization', data },
    });
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: [calendarScope, calendarDetailsScope, ...(checkAvailability ? [busyScope] : [])].join(' '),
      access_type: 'offline', prompt: 'consent select_account', state, code_challenge: digest(verifier), code_challenge_method: 'S256',
    }).toString();
    return { url: url.href };
  }

  async complete(user: SessionUser, input: z.infer<typeof oauthInput>) {
    const { clientId, clientSecret, redirectUri, workspaceApp } = await this.credentials(user.tenantId);
    const where = { tenantId: user.tenantId, type: oauthType, identity: oauthIdentity, ownerId: user.id };
    const row = await this.db.crmRecord.findFirst({ where });
    const attempt = oauthAttempt.safeParse(row?.data).data;
    if (!row || !attempt || attempt.used || attempt.expiresAt < Date.now() || attempt.sessionVersion !== user.sessionVersion || attempt.hash !== digest(input.state)) {
      throw new BadRequestException('The authorization request expired or was already used. Start a new connection.');
    }
    const claim = await this.db.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { data: { ...attempt, used: true } } });
    if (!claim.count) throw new ConflictException('The authorization request changed. Start a new connection.');
    const authorization = await googleToken(new URLSearchParams({
      client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, code: input.code,
      code_verifier: attempt.verifier, grant_type: 'authorization_code',
    }));
    if (!authorization.refresh_token || authorization.scope && ![calendarScope, calendarDetailsScope].every(scope => authorization.scope!.split(' ').includes(scope))) {
      throw new BadRequestException('Allow both Google Calendar permissions and reconnect the account.');
    }
    const lookup = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary', {
      headers: { Authorization: 'Bearer ' + authorization.access_token }, redirect: 'error', signal: AbortSignal.timeout(8000),
    }).catch(() => { throw new BadGatewayException('The primary calendar could not be reached. Try again.'); });
    const calendar = primaryCalendar.safeParse(await lookup.json().catch(() => null));
    if (!lookup.ok || !calendar.success) throw new BadGatewayException('Google did not return an accessible primary calendar.');
    const refreshToken = authorization.refresh_token;
    await this.db.$transaction(async tx => {
      const consumed = await tx.crmRecord.deleteMany({ where: { ...where, id: row.id, data: { path: ['hash'], equals: attempt.hash } } });
      if (!consumed.count) throw new ConflictException('The authorization request was replaced. Start a new connection.');
      await this.config.storeGoogleCalendar(tx, user.tenantId, {
        clientId, refreshToken, account: calendar.data.id, label: calendar.data.summary || calendar.data.id, ...(workspaceApp ? { linkedAppSecret: clientSecret } : {}),
        supportsMeet: String(calendar.data.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet') ?? true),
        supportsFreeBusy: String(attempt.checkAvailability === true && (!authorization.scope || authorization.scope.split(' ').includes(busyScope))),
      });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'connect', resource: 'google-calendar' } });
    });
    this.events.changed(user.tenantId);
    return this.status(user);
  }

  async remove(user: SessionUser) {
    await this.db.$transaction(async tx => {
      await tx.crmRecord.deleteMany({ where: { tenantId: user.tenantId, type: oauthType, identity: oauthIdentity } });
      await this.config.removeGoogleCalendar(tx, user.tenantId);
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'disconnect', resource: 'google-calendar' } });
    });
    this.events.changed(user.tenantId);
  }

  async account(tenantId: string) {
    const connection = await this.config.googleCalendar(tenantId);
    if (!connection?.refreshToken || !connection.account) throw new ServiceUnavailableException('Connect Google Calendar in Settings → Integrations.');
    const clientId = connection.clientId;
    const current = oauthSettings(await this.config.oauthApplication(tenantId, 'google'));
    const defaults = oauthSettings();
    const clientSecret = current.clientId === clientId ? current.clientSecret : connection.linkedAppSecret || (defaults.clientId === clientId ? defaults.clientSecret : undefined);
    if (!clientId || !clientSecret) throw new ServiceUnavailableException('Reconnect Google Calendar in Settings → Integrations.');
    const refreshToken = connection.refreshToken;
    return {
      id: connection.account, supportsMeet: connection.supportsMeet !== 'false', supportsFreeBusy: connection.supportsFreeBusy === 'true',
      authorize: async () => (await googleToken(new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken,
      }))).access_token,
    };
  }

  async busy(tenantId: string, start: number, end: number) {
    try {
      const account = await this.account(tenantId);
      if (!account.supportsFreeBusy) throw new Error('The calendar does not have availability permission');
      const response = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
        headers: { Authorization: 'Bearer ' + await account.authorize(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(), items: [{ id: account.id }] }),
      });
      const body = response.ok ? await response.json() as { calendars?: Record<string, unknown> } : undefined;
      if (!response.ok) await response.body?.cancel().catch(() => undefined);
      const parsed = busyResult.safeParse(body?.calendars?.[account.id]);
      if (parsed.success && !parsed.data.errors?.length) return parsed.data.busy.map(item => ({ start: Date.parse(item.start), busyUntil: Date.parse(item.end) }));
    } catch {
      // Keep public booking responses independent of provider and calendar details.
    }
    throw new ServiceUnavailableException('Calendar availability is temporarily unavailable. Try again shortly.');
  }
}

@Controller('api/google-calendar')
@UseGuards(AuthGuard, StaffGuard)
export class GoogleCalendarConnectionController {
  constructor(private readonly connection: GoogleCalendarConnection) {}

  @Get('status')
  status(@CurrentUser() user: SessionUser) { requireArea(user, 'appointments'); return this.connection.status(user); }

  @Post('connect')
  @HttpCode(200)
  connect(@CurrentUser() user: SessionUser, @Body({ schema: busyInput }) input: z.infer<typeof busyInput>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.connection.begin(user, input?.checkAvailability);
  }

  @Post('complete')
  @HttpCode(200)
  complete(@CurrentUser() user: SessionUser, @Body({ schema: oauthInput }) input: z.infer<typeof oauthInput>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.connection.complete(user, input);
  }

  @Delete('connection')
  @HttpCode(204)
  remove(@CurrentUser() user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.connection.remove(user);
  }
}
