import { BadGatewayException, BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Injectable, Param, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { beginConnection, cancelConnections, claimConnection, connectionCode, connectionState, frontendRedirect } from './connection-attempt.js';
import { IntegrationConfig, type RuntimeConfig } from './integration-config.js';
import { PrismaService } from './prisma.service.js';
import { publicApiOrigin, workspaceMetaCallback, workspaceMetaVerifyToken } from './provider-app-settings.js';
import { webhookJson } from './webhook-json.js';

export const metaChannel = z.enum(['facebook', 'instagram']);
type Channel = z.infer<typeof metaChannel>;
const assetId = z.string().regex(/^\d{1,32}$/);
const providerToken = z.string().min(10).max(4096);
const providerName = z.string().trim().min(1).max(200);
const completeInput = z.strictObject({ state: connectionState, code: connectionCode });
const selectInput = z.strictObject({ ticket: connectionState, pageId: assetId });
const pageSchema = z.object({ id: assetId, name: providerName, access_token: providerToken });
const pagesSchema = z.object({ data: z.array(pageSchema).max(100) });
const selection = z.object({ hash: z.string(), until: z.number(), owner: z.string(), sessionVersion: z.number(), leads: z.boolean(), pages: pagesSchema.shape.data });
const connected = z.object({ id: assetId, label: providerName, subscribed: z.boolean(), leads: z.boolean(), expires: z.iso.datetime().optional(), workspaceApp: z.boolean().default(false) });
type Connected = z.infer<typeof connected>;
type Selected = Omit<Connected, 'subscribed' | 'workspaceApp'> & { token: string };
const linkType = 'meta-channel-link';
const instagramScopes = ['instagram_business_basic', 'instagram_business_manage_messages'];
const facebookScopes = ['pages_show_list', 'pages_manage_metadata', 'pages_messaging'];
const accountKey = (tenantId: string, identity: Channel) => ({ tenantId, type: linkType, identity });
const credentialsKey = (provider: Channel) => `meta-channel:${provider}` as const;
const hash = (input: string) => createHash('sha256').update(input).digest('hex');

function configuration(provider: Channel, app?: RuntimeConfig, tenantId?: string) {
  const prefix = provider === 'facebook' ? 'FACEBOOK_CONNECT' : 'INSTAGRAM_CONNECT';
  const path = `/connect/${provider}`;
  const redirect = frontendRedirect(app ? undefined : process.env[`${prefix}_REDIRECT_URI`], path);
  const redirectUri = redirect && new URL(redirect).pathname === path ? redirect : '';
  const appId = assetId.safeParse(app?.clientId ?? process.env[`${prefix}_APP_ID`]?.trim()).data;
  const secret = app?.clientSecret ?? process.env[`${prefix}_APP_SECRET`]?.trim();
  const signingSecret = (provider === 'instagram' ? app ? app.webhookSecret : process.env.INSTAGRAM_CONNECT_WEBHOOK_SECRET?.trim() : undefined) || secret;
  const workspaceApp = Boolean(app && tenantId);
  const verifyToken = workspaceApp && tenantId ? workspaceMetaVerifyToken(tenantId, provider)
    : z.string().min(16).max(512).safeParse(process.env[`${prefix}_VERIFY_TOKEN`] || '').data;
  const configId = assetId.safeParse(app?.configId ?? process.env.FACEBOOK_CONNECT_CONFIG_ID?.trim()).data;
  const version = z.string().regex(/^v\d{1,3}\.\d{1,2}$/).safeParse(process.env.META_CONNECT_GRAPH_VERSION || 'v27.0').data;
  const origin = publicApiOrigin(process.env.META_CONNECT_API_ORIGIN);
  const callback = workspaceApp && tenantId ? workspaceMetaCallback(tenantId, provider) : origin ? `${origin}/integrations/meta/connected/${provider}` : '';
  const graph = `https://graph.${provider}.com`;
  return { appId, secret, signingSecret, verifyToken, configId, version, redirectUri, callback, graph, workspaceApp };
}

export function managedMetaWebhook(provider: Channel): RuntimeConfig {
  const { signingSecret, verifyToken, callback } = configuration(provider);
  return callback ? { META_APP_SECRET: signingSecret, META_VERIFY_TOKEN: verifyToken } : {};
}

const decodedIds = new Set(['id', 'user_id']);
const providerTokenResponse = z.object({ access_token: providerToken });
async function graph<T>(url: string, schema: z.ZodType<T>, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(8000) })
    .catch(() => { throw new BadGatewayException('Meta did not respond. Try the connection again.'); });
  if (!response.ok) throw new BadGatewayException('Meta rejected this step. Check the account permissions and try again.');
  const body = schema.safeParse(await response.text().then(raw => webhookJson(Buffer.from(raw), decodedIds)));
  if (!body.success) throw new BadGatewayException('Meta returned an incomplete connection response. Try again.');
  return body.data;
}
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const queryUrl = (url: string, query: Record<string, string>) => `${url}?${new URLSearchParams(query)}`;

@Injectable()
export class MetaChannelConnections {
  constructor(private readonly db: PrismaService, private readonly config: IntegrationConfig) {}

  async workspaceWebhook(tenantId: string, provider: Channel): Promise<RuntimeConfig> {
    const cfg = await this.settings(tenantId, provider);
    return cfg.workspaceApp && cfg.callback ? { META_APP_SECRET: cfg.signingSecret, META_VERIFY_TOKEN: cfg.verifyToken } : {};
  }

  async status(user: SessionUser) {
    this.admin(user);
    return Promise.all(metaChannel.options.map(async provider => {
      const cfg = await this.settings(user.tenantId, provider);
      const row = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: accountKey(user.tenantId, provider) }, select: { data: true } });
      const account = connected.safeParse(row?.data).data ?? null;
      return { provider, configured: this.configured(provider, cfg), redirectUri: cfg.redirectUri, callback: cfg.callback, canSubscribe: Boolean(cfg.callback && cfg.verifyToken),
        account, needsReconnect: account?.expires ? Date.parse(account.expires) <= Date.now() + 7 * 86_400_000 : false };
    }));
  }

  async begin(user: SessionUser, provider: Channel) {
    this.admin(user);
    const cfg = await this.ready(user.tenantId, provider);
    const { state } = await beginConnection(this.db, user, credentialsKey(provider));
    if (provider === 'facebook') await this.db.$transaction(tx => this.config.removeMetaConnection(tx, user.tenantId, 'meta-page-selection'));
    const params = { client_id: cfg.appId, redirect_uri: cfg.redirectUri, response_type: 'code', state };
    const url = provider === 'facebook'
      ? queryUrl(`https://www.facebook.com/${cfg.version}/dialog/oauth`, { ...params, config_id: cfg.configId!, override_default_response_type: 'true' })
      : queryUrl('https://www.instagram.com/oauth/authorize', { ...params, scope: instagramScopes.join(','), enable_fb_login: '0' });
    return { url };
  }

  async complete(user: SessionUser, provider: Channel, input: z.infer<typeof completeInput>) {
    this.admin(user);
    const cfg = await this.ready(user.tenantId, provider);
    const attempt = await claimConnection(this.db, user, credentialsKey(provider), input.state);
    const params = { client_id: cfg.appId, client_secret: cfg.secret, redirect_uri: cfg.redirectUri, code: input.code };
    if (provider === 'facebook') {
      const endpoint = `${cfg.graph}/${cfg.version}`;
      const short = await graph(queryUrl(`${endpoint}/oauth/access_token`, params), providerTokenResponse);
      const extended = await graph(queryUrl(`${endpoint}/oauth/access_token`, { client_id: cfg.appId, client_secret: cfg.secret,
        grant_type: 'fb_exchange_token', fb_exchange_token: short.access_token }), providerTokenResponse);
      const headers = { headers: bearer(extended.access_token) };
      const [permissions, pages] = await Promise.all([
        graph(`${endpoint}/me/permissions`, z.object({ data: z.array(z.object({ permission: z.string(), status: z.string() })) }), headers),
        graph(`${endpoint}/me/accounts?fields=id,name,access_token&limit=100`, pagesSchema, headers),
      ]);
      const allowed = new Set(permissions.data.filter(permission => permission.status === 'granted').map(permission => permission.permission));
      if (!facebookScopes.every(scope => allowed.has(scope)) || !pages.data.length) throw new ForbiddenException('Choose a Facebook Page you manage and grant Page and messaging access.');
      const leads = allowed.has('leads_retrieval');
      if (pages.data.length === 1) {
        const [page] = pages.data;
        await this.save(user, provider, { id: page.id, label: page.name, token: page.access_token, leads }, attempt.consume);
        return { connected: true, account: await this.finishSetup(user, provider) };
      }
      const ticket = randomBytes(32).toString('base64url');
      const data = { hash: hash(ticket), until: Date.now() + 600_000, owner: user.id, sessionVersion: user.sessionVersion, leads, pages: pages.data };
      await this.db.$transaction(async tx => {
        await this.lock(tx, user.tenantId, provider);
        await attempt.consume(tx);
        await this.config.storeMetaConnection(tx, user.tenantId, 'meta-page-selection', { selection: JSON.stringify(data) });
      });
      return { connected: false, ticket, pages: pages.data.map(page => ({ id: page.id, label: page.name })) };
    }

    const form = new FormData();
    for (const [name, value] of Object.entries({ ...params, grant_type: 'authorization_code' })) form.set(name, value);
    const shortSchema = providerTokenResponse.extend({ permissions: z.union([z.string(), z.array(z.string())]) });
    const token = await graph('https://api.instagram.com/oauth/access_token', z.union([shortSchema, z.object({ data: z.tuple([shortSchema]) })]), { method: 'POST', body: form });
    const grant = 'data' in token ? token.data[0] : token;
    const allowed = Array.isArray(grant.permissions) ? grant.permissions : grant.permissions.split(',').map(scope => scope.trim());
    if (!instagramScopes.every(scope => allowed.includes(scope))) throw new ForbiddenException('Use a professional Instagram account and allow messaging access.');
    const long = await graph(queryUrl(`${cfg.graph}/access_token`, { grant_type: 'ig_exchange_token', client_secret: cfg.secret, access_token: grant.access_token }),
      providerTokenResponse.extend({ expires_in: z.number().int().positive().max(90 * 86_400) }));
    const profile = z.object({ user_id: assetId, username: providerName });
    const identity = await graph(queryUrl(`${cfg.graph}/${cfg.version}/me`, { fields: 'user_id,username' }), z.union([profile, z.object({ data: z.tuple([profile]) })]), { headers: bearer(long.access_token) });
    const account = 'data' in identity ? identity.data[0] : identity;
    await this.save(user, provider, { id: account.user_id, label: `@${account.username}`.slice(0, 200), token: long.access_token,
      expires: new Date(Date.now() + long.expires_in * 1000).toISOString(), leads: false }, attempt.consume);
    return { connected: true, account: await this.finishSetup(user, provider) };
  }

  async select(user: SessionUser, input: z.infer<typeof selectInput>) {
    this.admin(user);
    await this.ready(user.tenantId, 'facebook');
    const get = async (db?: Pick<PrismaService, 'crmRecord'>) => {
      const saved = await this.config.metaPageSelection(user.tenantId, db);
      let data: unknown;
      try { data = JSON.parse(saved?.selection || 'null'); } catch { data = null; }
      const current = selection.safeParse(data).data;
      if (current?.owner !== user.id || current.sessionVersion !== user.sessionVersion || current.hash !== hash(input.ticket) || current.until <= Date.now()) {
        throw new BadRequestException('The Page selection expired. Sign in to Facebook again.');
      }
      const page = current.pages.find(row => row.id === input.pageId);
      if (!page) throw new BadRequestException('Choose a Page that Facebook shared with the CRM.');
      return { id: page.id, label: page.name, token: page.access_token, leads: current.leads };
    };
    const page = await get();
    await this.save(user, 'facebook', page, async tx => {
      await get(tx);
      await this.config.removeMetaConnection(tx, user.tenantId, 'meta-page-selection');
    });
    return { connected: true, account: await this.finishSetup(user, 'facebook') };
  }

  async subscribe(user: SessionUser, provider: Channel) {
    this.admin(user);
    const cfg = await this.ready(user.tenantId, provider);
    if (!cfg.callback || !cfg.verifyToken) throw new ServiceUnavailableException('Configure the public webhook for this Meta app on the CRM server.');
    const key = accountKey(user.tenantId, provider);
    const row = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: key } });
    const account = connected.safeParse(row?.data).data;
    if (!row || !account) throw new BadRequestException('Connect a Meta account first.');
    if (account.workspaceApp !== cfg.workspaceApp) throw new BadRequestException('Reconnect the account to use the new Meta app.');
    if (account.subscribed) return account;
    const credentials = await this.config.metaChannel(user.tenantId, provider);
    const token = provider === 'facebook' ? credentials?.META_PAGE_ACCESS_TOKEN : credentials?.INSTAGRAM_ACCESS_TOKEN;
    if (!token) throw new BadRequestException('Reconnect the Meta account before enabling replies.');
    const fields = account.leads ? 'messages,leadgen' : 'messages';
    await graph(queryUrl(`${cfg.graph}/${cfg.version}/${account.id}/subscribed_apps`, { subscribed_fields: fields }), z.object({ success: z.literal(true) }),
      { method: 'POST', headers: bearer(token) });
    const updated = { ...account, subscribed: true };
    const saved = await this.db.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { data: updated } });
    if (!saved.count) throw new ConflictException('The account changed. Open Integrations to check the current connection.');
    return updated;
  }

  async disconnect(user: SessionUser, provider: Channel) {
    this.admin(user);
    await this.db.$transaction(async tx => {
      await this.lock(tx, user.tenantId, provider);
      await cancelConnections(tx, user.tenantId, [credentialsKey(provider)]);
      if (provider === 'facebook') await this.config.removeMetaConnection(tx, user.tenantId, 'meta-page-selection');
      await tx.crmRecord.deleteMany({ where: accountKey(user.tenantId, provider) });
      await this.config.removeMetaConnection(tx, user.tenantId, credentialsKey(provider));
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'integration', action: `disconnect ${provider}` } });
    });
  }

  async routed(provider: Channel, ids: string[], tenantId?: string) {
    if (!ids.length) return new Map<string, { tenantId: string; leads: boolean }>();
    const rows = await this.db.crmRecord.findMany({ where: { tenantId, type: linkType, identity: provider, OR: ids.map(id => ({ data: { path: ['id'], equals: id } })) },
      select: { tenantId: true, data: true } });
    const destinations = new Map<string, { tenantId: string; leads: boolean }>();
    for (const row of rows) {
      const account = connected.safeParse(row.data).data;
      if (account?.subscribed && account.workspaceApp === Boolean(tenantId)) destinations.set(account.id, { tenantId: row.tenantId, leads: account.leads });
    }
    return destinations;
  }

  private async finishSetup(user: SessionUser, provider: Channel) {
    const cfg = await this.settings(user.tenantId, provider);
    if (cfg.callback && cfg.verifyToken) {
      try { return await this.subscribe(user, provider); } catch { /* The account remains linked so subscription can be retried. */ }
    }
    const row = await this.db.crmRecord.findUnique({ where: { tenantId_type_identity: accountKey(user.tenantId, provider) }, select: { data: true } });
    return connected.safeParse(row?.data).data ?? null;
  }

  private async save(user: SessionUser, provider: Channel, { token, ...account }: Selected, consume: (tx: Prisma.TransactionClient) => Promise<void>) {
    const cfg = await this.ready(user.tenantId, provider);
    await this.db.$transaction(async tx => {
      await this.lock(tx, user.tenantId, provider);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`meta-channel-asset:${provider}`}), hashtext(${account.id}))`;
      const key = accountKey(user.tenantId, provider);
      const elsewhere = await tx.crmRecord.findFirst({ where: { type: linkType, identity: provider, tenantId: { not: user.tenantId }, data: { path: ['id'], equals: account.id } }, select: { id: true } });
      if (elsewhere) throw new ConflictException('This Meta account is already connected to another workspace.');
      await consume(tx);
      const data = { ...account, subscribed: false, workspaceApp: cfg.workspaceApp };
      await this.config.storeMetaConnection(tx, user.tenantId, credentialsKey(provider), provider === 'facebook'
        ? { META_GRAPH_API_VERSION: cfg.version, META_PAGE_ID: account.id, META_PAGE_ACCESS_TOKEN: token }
        : { META_GRAPH_API_VERSION: cfg.version, INSTAGRAM_ACCOUNT_ID: account.id, INSTAGRAM_ACCESS_TOKEN: token, INSTAGRAM_TOKEN_EXPIRES: account.expires });
      await tx.crmRecord.upsert({ where: { tenantId_type_identity: key }, create: { ...key, title: 'Connected Meta account', data }, update: { data } });
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'integration', action: `connect ${provider}` } });
    });
  }

  private lock(tx: Prisma.TransactionClient, tenantId: string, provider: Channel) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}), hashtext(${credentialsKey(provider)}))`;
  }

  private configured(provider: Channel, cfg: ReturnType<typeof configuration>) {
    return Boolean(cfg.appId && cfg.secret && cfg.version && cfg.redirectUri && (provider === 'instagram' || cfg.configId));
  }

  private async settings(tenantId: string, provider: Channel) {
    return configuration(provider, await this.config.oauthApplication(tenantId, provider), tenantId);
  }

  private async ready(tenantId: string, provider: Channel) {
    const cfg = await this.settings(tenantId, provider);
    if (!cfg.appId || !cfg.secret || !cfg.version || !this.configured(provider, cfg)) throw new ServiceUnavailableException('Set up the Meta app on the CRM server.');
    return { ...cfg, appId: cfg.appId, secret: cfg.secret, version: cfg.version };
  }

  private admin(user: SessionUser) { if (user.role !== 'ADMIN') throw new ForbiddenException(); }
}

@Controller('api/meta-channel-connections') @UseGuards(AuthGuard, StaffGuard)
export class MetaChannelConnectionsController {
  constructor(private readonly service: MetaChannelConnections) {}
  @Get() status(@CurrentUser() user: SessionUser) { return this.service.status(user); }
  @Post(':provider/connect') @HttpCode(200) begin(@CurrentUser() user: SessionUser, @Param('provider', { schema: metaChannel }) provider: Channel) { return this.service.begin(user, provider); }
  @Post(':provider/complete') @HttpCode(200) complete(@CurrentUser() user: SessionUser, @Param('provider', { schema: metaChannel }) provider: Channel,
    @Body({ schema: completeInput }) body: z.infer<typeof completeInput>) { return this.service.complete(user, provider, body); }
  @Post('facebook/select') @HttpCode(200) select(@CurrentUser() user: SessionUser, @Body({ schema: selectInput }) body: z.infer<typeof selectInput>) { return this.service.select(user, body); }
  @Post(':provider/subscribe') @HttpCode(200) subscribe(@CurrentUser() user: SessionUser, @Param('provider', { schema: metaChannel }) provider: Channel) { return this.service.subscribe(user, provider); }
  @Delete(':provider') @HttpCode(204) disconnect(@CurrentUser() user: SessionUser, @Param('provider', { schema: metaChannel }) provider: Channel) { return this.service.disconnect(user, provider); }
}
