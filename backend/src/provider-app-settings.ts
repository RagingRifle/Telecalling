import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Put, UseGuards } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { frontendRedirect } from './connection-attempt.js';
import { IntegrationConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';

const appProvider = z.enum(['google', 'microsoft', 'whatsapp', 'facebook', 'instagram']);
type Provider = z.infer<typeof appProvider>;
const assetId = z.string().regex(/^\d{5,32}$/);
const secret = z.string().trim().min(8).max(2048);
const input = z.strictObject({ clientId: z.string().trim().min(1).max(300), clientSecret: secret.optional(), configId: assetId.optional(), webhookSecret: secret.optional() });
const redirect = (path: string) => frontendRedirect(undefined, path);

export function publicApiOrigin(value: string | undefined) {
  const url = URL.parse(value || '');
  return url?.protocol === 'https:' && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash ? url.origin : '';
}

export function workspaceMetaCallback(tenantId: string, provider: 'facebook' | 'instagram') {
  const origin = publicApiOrigin(process.env.META_CONNECT_API_ORIGIN);
  return origin ? `${origin}/integrations/meta/${encodeURIComponent(tenantId)}/${provider}-app` : '';
}

export function workspaceMetaVerifyToken(tenantId: string, provider: 'facebook' | 'instagram') {
  const key = process.env.AUTH_SECRET;
  return key && key.length >= 32 ? createHmac('sha256', key).update(`crm-meta-app-webhook:${tenantId}:${provider}`).digest('hex') : '';
}

@Controller('api/settings/integration-apps') @UseGuards(AuthGuard, StaffGuard)
export class ProviderAppSettingsController {
  constructor(private readonly db: PrismaService, private readonly integrations: IntegrationConfig) {}

  private async view(tenantId: string, provider: Provider) {
    const app = await this.integrations.oauthApplication(tenantId, provider);
    const urls = provider === 'google' ? [redirect('/email-connect/gmail'), redirect('/google-calendar/callback')]
      : provider === 'microsoft' ? [redirect('/email-connect/outlook')]
        : provider === 'whatsapp' ? [redirect('/')]
          : [redirect(`/connect/${provider}`)];
    const callback = provider === 'facebook' || provider === 'instagram' ? workspaceMetaCallback(tenantId, provider) : '';
    return { clientId: app?.clientId || '', configId: app?.configId || '', hasSecret: !!app?.clientSecret, urls: urls.filter(Boolean), callback,
      verifyToken: callback && (provider === 'facebook' || provider === 'instagram') ? workspaceMetaVerifyToken(tenantId, provider) : '' };
  }

  @Get(':provider') get(@CurrentUser() user: SessionUser, @Param('provider', { schema: appProvider }) provider: Provider) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.view(user.tenantId, provider);
  }

  @Put(':provider') async save(@CurrentUser() user: SessionUser, @Param('provider', { schema: appProvider }) provider: Provider,
    @Body({ schema: input }) body: z.infer<typeof input>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    const clientId = body.clientId;
    const validId = provider === 'google' ? /^[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(clientId)
      : provider === 'microsoft' ? z.uuid().safeParse(clientId).success : assetId.safeParse(clientId).success;
    if (!validId) throw new BadRequestException('Enter the application ID from the provider dashboard.');
    const needsConfig = provider === 'whatsapp' || provider === 'facebook';
    if (needsConfig && !body.configId) throw new BadRequestException('Enter the Meta configuration ID.');
    await this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${user.tenantId}), hashtext(${`oauth-application:${provider}`}))`;
      const previous = await this.integrations.oauthApplication(user.tenantId, provider, tx);
      const sameApp = previous?.clientId === clientId;
      const clientSecret = body.clientSecret || (sameApp ? previous.clientSecret : undefined);
      if (!clientSecret) throw new BadRequestException('Enter the application secret from the provider dashboard.');
      await this.integrations.saveOAuthApplication(tx, user.tenantId, provider, { clientId, clientSecret,
        ...(needsConfig ? { configId: body.configId! } : {}),
        ...(provider === 'instagram' && (body.webhookSecret || sameApp && previous.webhookSecret) ? { webhookSecret: body.webhookSecret || previous?.webhookSecret } : {}),
      });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'integration', action: `configure ${provider} application` } });
    });
    return this.view(user.tenantId, provider);
  }
}
