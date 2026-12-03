import { BadGatewayException, BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Injectable, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { beginConnection, claimConnection, connectionCode, connectionState } from './connection-attempt.js';
import { PrismaService } from './prisma.service.js';
import { ProviderSettings } from './provider-settings.js';
import { IntegrationConfig, type RuntimeConfig } from './integration-config.js';
import { publicApiOrigin } from './provider-app-settings.js';

const asset = z.string().regex(/^\d{5,32}$/);
const finish = z.object({ state: connectionState, code: connectionCode, wabaId: asset.optional(),
  messagingAccountIds: z.array(asset).min(1).max(10).optional(), phoneId: asset.optional(), businessApp: z.boolean().default(false) })
  .refine(input => Boolean(input.wabaId) !== Boolean(input.messagingAccountIds), 'Select a Meta Messaging account')
  .refine(input => Boolean(input.phoneId || input.businessApp), 'Select a WhatsApp Business phone number');
const registration = z.object({ pin: z.string().regex(/^\d{6}$/) });
const phones = z.object({ data: z.array(z.object({ id: asset, status: z.string().optional(), display_phone_number: z.string().max(160).optional() })) });
const businessPhone = z.object({ id: asset, is_on_biz_app: z.literal(true), platform_type: z.literal('CLOUD_API') });
const success = z.object({ success: z.literal(true) });
const name = 'whatsapp-embedded';

function config(app?: RuntimeConfig) {
  const appId = asset.safeParse(app?.clientId ?? process.env.WHATSAPP_EMBEDDED_APP_ID?.trim()).data;
  const configId = asset.safeParse(app?.configId ?? process.env.WHATSAPP_EMBEDDED_CONFIG_ID?.trim()).data;
  const secret = app?.clientSecret ?? process.env.WHATSAPP_EMBEDDED_APP_SECRET?.trim();
  const version = z.string().regex(/^v\d{1,3}\.\d{1,2}$/).safeParse(process.env.WHATSAPP_EMBEDDED_GRAPH_VERSION || 'v27.0').data;
  const signupVersion = z.enum(['v4', 'v5']).safeParse(process.env.WHATSAPP_EMBEDDED_SIGNUP_VERSION || 'v5').data;
  const origin = publicApiOrigin(process.env.WHATSAPP_EMBEDDED_API_ORIGIN);
  return { appId, configId, secret, version, origin, signupVersion };
}

function embeddedWebhook(tenantId: string, app?: RuntimeConfig): Record<string, string | undefined> {
  const { secret, version } = config(app);
  const auth = process.env.AUTH_SECRET;
  return {
    META_APP_SECRET: secret, META_GRAPH_API_VERSION: version,
    META_VERIFY_TOKEN: secret && auth && auth.length >= 32 ? createHmac('sha256', auth).update(`crm-whatsapp-embedded:${tenantId}`).digest('hex') : undefined,
  };
}

@Injectable()
export class WhatsAppConnection {
  constructor(private readonly db: PrismaService, private readonly providers: ProviderSettings, private readonly applications: IntegrationConfig) {}

  private admin(user: SessionUser) { if (user.role !== 'ADMIN') throw new ForbiddenException(); }

  private async ready(tenantId: string) {
    const app = await this.applications.oauthApplication(tenantId, 'whatsapp');
    const settings = config(app);
    if (!settings.appId || !settings.configId || !settings.secret || !settings.version || !settings.signupVersion) throw new ServiceUnavailableException('Configure the WhatsApp Embedded Signup app on the server.');
    return { ...settings, appId: settings.appId, configId: settings.configId, secret: settings.secret, version: settings.version, signupVersion: settings.signupVersion, workspaceApp: !!app };
  }

  async webhook(tenantId: string) {
    const [connection, app] = await Promise.all([this.providers.embedded(tenantId), this.applications.oauthApplication(tenantId, 'whatsapp')]);
    return embeddedWebhook(tenantId, connection && !connection.workspaceApp ? undefined : app);
  }

  async status(user: SessionUser) {
    this.admin(user);
    const app = await this.applications.oauthApplication(user.tenantId, 'whatsapp');
    const { appId, configId, secret, version, origin, signupVersion } = config(app);
    const connection = await this.providers.embedded(user.tenantId);
    const configured = Boolean(appId && configId && secret && version && signupVersion);
    return {
      configured, ...(configured ? { appId, configId, version, signupVersion } : {}), canSubscribe: Boolean(configured && origin && embeddedWebhook(user.tenantId, app).META_VERIFY_TOKEN),
      connection: connection ? { phoneId: connection.phoneId, label: connection.label, registered: connection.registered, inbound: connection.inbound, businessApp: connection.businessApp } : null,
    };
  }

  async begin(user: SessionUser) {
    this.admin(user);
    await this.ready(user.tenantId);
    const { state } = await beginConnection(this.db, user, name);
    return { state };
  }

  private async graph<T>(version: string, route: string, schema: z.ZodType<T>, token?: string, data?: object) {
    const headers = { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) };
    const response = await fetch(`https://graph.facebook.com/${version}/${route}`, { headers, redirect: 'error', signal: AbortSignal.timeout(9000), ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}) })
      .catch(() => { throw new BadGatewayException('Meta did not respond. Try the connection again.'); });
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!response.ok || !parsed.success) throw new BadGatewayException('Meta could not complete this WhatsApp step. Check the business account permissions and try again.');
    return parsed.data;
  }

  async finish(user: SessionUser, input: z.infer<typeof finish>) {
    this.admin(user);
    const { appId, secret, version, workspaceApp } = await this.ready(user.tenantId);
    const attempt = await claimConnection(this.db, user, name, input.state);
    const tokenQuery = new URLSearchParams({ client_id: appId, client_secret: secret, code: input.code });
    const token = (await this.graph(version, `oauth/access_token?${tokenQuery}`, z.object({ access_token: z.string().min(10).max(4096) }))).access_token;
    const accounts = [...new Set(input.messagingAccountIds ?? [input.wabaId!])];
    const lists = await Promise.all(accounts.map(async wabaId => {
      const list = await this.graph(version, `${wabaId}/phone_numbers?fields=id,status,display_phone_number&limit=100`, phones, token);
      return list.data.map(phone => ({ wabaId, phone }));
    }));
    const candidates = lists.flat().filter(item => !input.phoneId || item.phone.id === input.phoneId);
    if (candidates.length !== 1) throw new BadRequestException('Choose a single WhatsApp Business phone number from the selected account.');
    const { wabaId, phone } = candidates[0];
    if (input.businessApp) {
      const confirmed = await this.graph(version, `${phone.id}?fields=id,is_on_biz_app,platform_type`, businessPhone, token);
      if (confirmed.id !== phone.id) throw new BadRequestException('Meta could not verify the WhatsApp Business app number.');
    }
    await this.db.$transaction(async tx => {
      await attempt.consume(tx);
      await this.providers.storeWhatsApp(tx, user, { phoneId: phone.id, version, token }, {
        revision: randomUUID(), wabaId, label: phone.display_phone_number || phone.id,
        registered: input.businessApp || phone.status === 'CONNECTED', inbound: false, businessApp: input.businessApp, appId, workspaceApp,
      });
    });
    return this.finishSetup(user);
  }

  async register(user: SessionUser, pin: string) {
    this.admin(user);
    const connection = await this.providers.embeddedCredentials(user.tenantId);
    if (!connection.registered) {
      await this.graph(connection.version, `${connection.phoneId}/register`, success, connection.token, { messaging_product: 'whatsapp', pin });
      await this.providers.updateEmbedded(user, connection.revision, { registered: true });
    }
    return this.finishSetup(user);
  }

  private async finishSetup(user: SessionUser) {
    const state = await this.status(user);
    if (!state.canSubscribe || !state.connection?.registered || state.connection.inbound) return state;
    try { return await this.subscribe(user); }
    catch { return { ...await this.status(user), repliesPending: true }; }
  }

  async subscribe(user: SessionUser) {
    this.admin(user);
    const { origin } = await this.ready(user.tenantId);
    const verify_token = (await this.webhook(user.tenantId)).META_VERIFY_TOKEN;
    const connection = await this.providers.embeddedCredentials(user.tenantId);
    if (!connection.registered) throw new BadRequestException('Register the number before enabling replies.');
    if (connection.inbound) return this.status(user);
    if (!origin || !verify_token) throw new ServiceUnavailableException('Set a public HTTPS API origin to receive WhatsApp replies.');
    const override_callback_uri = `${origin}/integrations/meta/${encodeURIComponent(user.tenantId)}/${name}`;
    await this.graph(connection.version, `${connection.wabaId}/subscribed_apps`, success, connection.token, { override_callback_uri, verify_token });
    await this.providers.updateEmbedded(user, connection.revision, { inbound: true });
    return this.status(user);
  }
}

@Controller('api/whatsapp-connection') @UseGuards(AuthGuard, StaffGuard)
export class WhatsAppConnectionController {
  constructor(private readonly connection: WhatsAppConnection) {}
  @Get() status(@CurrentUser() user: SessionUser) { return this.connection.status(user); }
  @Post('connect') @HttpCode(200) begin(@CurrentUser() user: SessionUser) { return this.connection.begin(user); }
  @Post('complete') @HttpCode(200) finish(@CurrentUser() user: SessionUser, @Body({ schema: finish }) body: z.infer<typeof finish>) { return this.connection.finish(user, body); }
  @Post('register') @HttpCode(200) register(@CurrentUser() user: SessionUser, @Body({ schema: registration }) body: z.infer<typeof registration>) { return this.connection.register(user, body.pin); }
  @Post('subscribe') @HttpCode(200) subscribe(@CurrentUser() user: SessionUser) { return this.connection.subscribe(user); }
}
