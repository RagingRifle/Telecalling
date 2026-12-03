import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Param, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { beginConnection, cancelConnections, claimConnection, connectionCode, connectionState } from './connection-attempt.js';
import { IntegrationConfig } from './integration-config.js';
import { hasSendPermission, mailboxAddress, mailboxProvider, mailboxSettings, mailboxToken, type MailboxProvider } from './mail-oauth-providers.js';
import { PrismaService } from './prisma.service.js';

const attemptName = 'mailbox';
const finishInput = z.object({ code: connectionCode, state: connectionState });

@Injectable()
export class MailboxConnection {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig) {}

  private admin(user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
  }

  private async settings(user: SessionUser, provider: MailboxProvider) {
    return mailboxSettings(provider, await this.config.oauthApplication(user.tenantId, provider === 'gmail' ? 'google' : 'microsoft'));
  }

  async status(user: SessionUser) {
    this.admin(user);
    const connected = await this.config.mailbox(user.tenantId);
    const current = mailboxProvider.safeParse(connected?.EMAIL_PROVIDER).data;
    const providers = await Promise.all(mailboxProvider.options.map(async provider => {
      const { clientId, configured, redirectUri } = await this.settings(user, provider);
      return { provider, configured, redirectUri, needsReconnect: current === provider && (!configured || clientId !== connected?.EMAIL_OAUTH_CLIENT_ID) };
    }));
    return { providers, connection: current ? { provider: current, email: connected?.EMAIL_FROM || '' } : null };
  }

  async begin(user: SessionUser, provider: MailboxProvider) {
    this.admin(user);
    const settings = await this.settings(user, provider);
    if (!settings.configured || !settings.clientId) throw new ServiceUnavailableException(`Configure the ${settings.title} OAuth application first.`);
    const { state, challenge } = await beginConnection(this.db, user, attemptName, provider);
    const url = new URL(settings.authorize);
    url.search = new URLSearchParams({
      client_id: settings.clientId, redirect_uri: settings.redirectUri, response_type: 'code', scope: settings.scope,
      state, code_challenge: challenge, code_challenge_method: 'S256',
      ...(provider === 'gmail' ? { access_type: 'offline', prompt: 'consent select_account' } : { response_mode: 'query', prompt: 'select_account' }),
    }).toString();
    return { url: url.href };
  }

  async finish(user: SessionUser, provider: MailboxProvider, input: z.infer<typeof finishInput>) {
    this.admin(user);
    const settings = await this.settings(user, provider);
    if (!settings.configured || !settings.clientId) throw new ServiceUnavailableException(`Configure the ${settings.title} OAuth application first.`);
    const attempt = await claimConnection(this.db, user, attemptName, input.state, provider);
    const authorization = await mailboxToken(provider, settings, { grant_type: 'authorization_code', redirect_uri: settings.redirectUri, code: input.code, code_verifier: attempt.verifier });
    if (!authorization.refresh_token || !hasSendPermission(provider, authorization.scope)) throw new BadRequestException('Allow email sending and offline access, then reconnect the mailbox.');
    const email = await mailboxAddress(provider, authorization.access_token);
    await this.db.$transaction(async tx => {
      await attempt.consume(tx);
      await this.config.storeMailbox(tx, user.tenantId, { EMAIL_PROVIDER: provider, EMAIL_FROM: email, EMAIL_OAUTH_CLIENT_ID: settings.clientId, EMAIL_OAUTH_REFRESH_TOKEN: authorization.refresh_token,
        ...(settings.workspaceApp ? { EMAIL_OAUTH_LINKED_APP_SECRET: settings.clientSecret } : {}) });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'connect mailbox', resource: 'integration' } });
    });
    return this.status(user);
  }

  async disconnect(user: SessionUser) {
    this.admin(user);
    await this.db.$transaction(async tx => {
      await cancelConnections(tx, user.tenantId, [attemptName]);
      await this.config.removeMailbox(tx, user.tenantId);
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: 'disconnect mailbox', resource: 'integration' } });
    });
  }
}

@Controller('api/email-connection') @UseGuards(AuthGuard, StaffGuard)
export class MailboxConnectionController {
  constructor(private readonly connection: MailboxConnection) {}
  @Get() status(@CurrentUser() user: SessionUser) { return this.connection.status(user); }
  @Post(':provider/connect') @HttpCode(200)
  begin(@CurrentUser() user: SessionUser, @Param('provider', { schema: mailboxProvider }) provider: MailboxProvider) { return this.connection.begin(user, provider); }
  @Post(':provider/complete') @HttpCode(200)
  finish(@CurrentUser() user: SessionUser, @Param('provider', { schema: mailboxProvider }) provider: MailboxProvider, @Body({ schema: finishInput }) body: z.infer<typeof finishInput>) { return this.connection.finish(user, provider, body); }
  @Delete() @HttpCode(204) disconnect(@CurrentUser() user: SessionUser) { return this.connection.disconnect(user); }
}
