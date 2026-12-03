import { Controller, ForbiddenException, Get, Header, Headers, HttpCode, NotFoundException, Param, Post, Query, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { InboundService } from './integrations.js';
import { phonePattern } from './voice-provider.js';
import { ProviderSettings } from './provider-settings.js';
import { IntegrationConfig, type RuntimeConfig } from './integration-config.js';
import { webhookJson } from './webhook-json.js';
import { WhatsAppConnection } from './whatsapp-connection.js';
import { managedMetaWebhook, metaChannel, MetaChannelConnections } from './meta-channel-connection.js';

const identifier = z.union([z.string().trim().min(1).max(180), z.number().int().positive().max(Number.MAX_SAFE_INTEGER)]).transform(String);
const assetId = identifier.refine(id => /^\d{1,32}$/.test(id));
const messaging = z.object({
  sender: z.object({ id: assetId }), is_self: z.boolean().optional(),
  message: z.object({ mid: identifier, text: z.string().trim().max(6000).optional(), is_echo: z.boolean().optional(), is_self: z.boolean().optional(), is_deleted: z.boolean().optional(), attachments: z.array(z.unknown()).optional() }),
});
const whatsapp = z.object({ metadata: z.object({ phone_number_id: identifier }).optional(), contacts: z.array(z.object({ wa_id: identifier, profile: z.object({ name: z.string().trim().max(200) }) })).optional(), messages: z.array(z.unknown()) });
const whatsappText = z.object({ id: identifier, from: identifier, type: z.literal('text'), text: z.object({ body: z.string().trim().min(1).max(6000) }) });
const leadChange = z.object({ leadgen_id: assetId, page_id: assetId.optional(), form_id: assetId.optional(), ad_id: assetId.optional() });
const envelope = z.object({ object: z.string(), entry: z.array(z.object({ id: assetId.optional(), messaging: z.array(z.unknown()).optional(), changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional() })).max(1000) });
const formFields = z.object({ field_data: z.array(z.object({ name: z.string(), values: z.array(z.string()) })) });
const paths = ['', ':workspaceId', ':workspaceId/:connection'];
const metaIdFields = new Set(['id', 'leadgen_id', 'page_id', 'form_id', 'ad_id', 'phone_number_id', 'wa_id', 'from']);

@Controller('integrations/meta')
export class MetaWebhookController {
  constructor(private readonly inbound: InboundService, private readonly settings: ProviderSettings, private readonly integrations: IntegrationConfig, private readonly channels: MetaChannelConnections, private readonly whatsapp: WhatsAppConnection) {}

  private async connection(workspaceId?: string, connection?: string): Promise<{ tenantId?: string; config: RuntimeConfig; provider?: 'facebook' | 'instagram' }> {
    if (workspaceId === 'connected') {
      const provider = metaChannel.safeParse(connection).data;
      if (!provider) throw new NotFoundException('Unknown Meta connection');
      return { provider, tenantId: undefined, config: managedMetaWebhook(provider) };
    }
    if (workspaceId && (connection === 'facebook-app' || connection === 'instagram-app')) {
      const provider = connection === 'facebook-app' ? 'facebook' : 'instagram';
      return { provider, tenantId: workspaceId, config: await this.channels.workspaceWebhook(workspaceId, provider) };
    }
    if (workspaceId && connection === 'whatsapp-embedded') return { tenantId: workspaceId, config: await this.whatsapp.webhook(workspaceId) };
    if (connection && connection !== 'facebook' && connection !== 'instagram') throw new NotFoundException('Unknown Meta connection');
    const group = connection === 'facebook' || connection === 'instagram' ? connection : 'webhook';
    const config = workspaceId ? await this.integrations.resolve(workspaceId, group, undefined, false) : process.env;
    return { tenantId: workspaceId || process.env.INBOUND_TENANT_ID, config };
  }

  @Get(paths)
  @Header('Content-Type', 'text/plain; charset=utf-8')
  async verify(@Param('workspaceId') workspaceId?: string, @Param('connection') connection?: string, @Query('hub.mode') mode?: string, @Query('hub.verify_token') token?: string, @Query('hub.challenge') challenge?: string) {
    const { config } = await this.connection(workspaceId, connection);
    const expected = config.META_VERIFY_TOKEN || '';
    if (!expected || typeof token !== 'string' || Buffer.byteLength(token) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(token), Buffer.from(expected)) || mode !== 'subscribe' || typeof challenge !== 'string' || !/^[\w-]{1,128}$/.test(challenge)) throw new ForbiddenException();
    return challenge;
  }

  @Post(paths)
  @HttpCode(200)
  async receive(@Req() request: { rawBody?: Buffer }, @Headers('x-hub-signature-256') header: string, @Param('workspaceId') workspaceId?: string, @Param('connection') connection?: string) {
    const { tenantId: fixedTenant, config, provider } = await this.connection(workspaceId, connection);
    const { META_APP_SECRET: secret } = config;
    if (!secret || (!fixedTenant && !provider)) throw new ServiceUnavailableException('Meta integrations are disabled');
    if (!request.rawBody || typeof header !== 'string' || !/^sha256=[a-f\d]{64}$/i.test(header)) throw new UnauthorizedException();
    const expected = createHmac('sha256', secret).update(request.rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(header.slice(7), 'hex'))) throw new UnauthorizedException();
    const parsed = envelope.safeParse(webhookJson(request.rawBody, metaIdFields));
    if (!parsed.success) return { accepted: true };
    const { object, entry } = parsed.data;
    const channelKind = provider || connection;
    const allowed = channelKind === 'facebook' ? 'page' : channelKind === 'instagram' ? 'instagram' : workspaceId ? 'whatsapp_business_account' : '';
    if (allowed && allowed !== object) return { accepted: true };
    const configuredAccount = connection === 'facebook' ? config.META_PAGE_ID : connection === 'instagram' ? config.INSTAGRAM_ACCOUNT_ID : undefined;
    const embedded = connection === 'whatsapp-embedded' && fixedTenant ? await this.settings.embedded(fixedTenant) : null;
    if (connection === 'whatsapp-embedded' && (!embedded?.registered || !embedded.inbound)) return { accepted: true };
    const managed = provider && await this.channels.routed(provider, [...new Set(entry.flatMap(item => item.id ? [item.id] : []))], fixedTenant);
    const operations: (() => Promise<void>)[] = [];
    for (const item of entry) {
      const destination = item.id && managed ? managed.get(item.id) : undefined;
      const tenantId = provider ? destination?.tenantId : fixedTenant;
      if (!tenantId) continue;
      const accountId = provider ? item.id : configuredAccount;
      if ((channelKind === 'facebook' || channelKind === 'instagram') && (!accountId || item.id !== accountId)) continue;
      if (embedded && item.id !== embedded.wabaId) continue;
      if (object === 'page' || object === 'instagram') {
        const channel = object === 'instagram' ? 'instagram' : 'messenger';
        const events = [...(item.messaging || []), ...(item.changes || []).filter(change => change.field === 'messages').map(change => change.value)];
        for (const event of events) {
          const data = messaging.safeParse(event).data;
          if (!data || data.is_self || data.message.is_echo || data.message.is_self || data.message.is_deleted) continue;
          const message = data.message.text || (data.message.attachments?.length ? 'Attachment received' : '');
          if (message) operations.push(() => this.inbound.message(tenantId, { id: data.message.mid, channel, sender: data.sender.id, message, accountId }));
        }
      }
      for (const change of item.changes || []) {
        if (change.field === 'leadgen' && object === 'page' && (!provider || destination?.leads)) {
          const lead = leadChange.safeParse(change.value).data;
          if (lead && (!accountId || !lead.page_id || lead.page_id === accountId)) operations.push(async () => {
            const channel = provider ? await this.integrations.metaChannel(tenantId, provider) : config;
            const pageToken = channelKind === 'facebook' ? channel?.META_PAGE_ACCESS_TOKEN : !workspaceId ? channel?.META_LEADS_ACCESS_TOKEN : undefined;
            if (pageToken && (!provider || channel?.META_PAGE_ID === accountId)) await this.importLead(tenantId, lead, pageToken, channel?.META_GRAPH_API_VERSION || 'v27.0');
          });
        }
        if (change.field !== 'messages' || object !== 'whatsapp_business_account') continue;
        const data = whatsapp.safeParse(change.value).data;
        if (!data || !await this.settings.acceptsWhatsApp(tenantId, data.metadata?.phone_number_id)) continue;
        for (const entry of data.messages) {
          const message = whatsappText.safeParse(entry).data;
          if (!message) continue;
          const name = data.contacts?.find(contact => contact.wa_id === message.from)?.profile.name;
          operations.push(() => this.inbound.message(tenantId, { id: message.id, sender: message.from, name, channel: 'whatsapp', message: message.text.body }));
        }
      }
    }
    for (let index = 0; index < operations.length; index += 8) await Promise.all(operations.slice(index, index + 8).map(operation => operation()));
    return { accepted: true };
  }

  private async importLead(tenantId: string, lead: z.infer<typeof leadChange>, token: string, version: string) {
    if (!/^v\d+\.\d+$/.test(version)) throw new ServiceUnavailableException('Configure a valid Meta Graph API version');
    const url = `https://graph.facebook.com/${version}/${lead.leadgen_id}?fields=field_data`;
    let fields: z.infer<typeof formFields> | undefined;
    try {
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (response.ok) fields = formFields.safeParse(await response.json()).data;
    } catch { throw new ServiceUnavailableException('Meta lead retrieval did not respond'); }
    if (!fields) throw new ServiceUnavailableException('Meta lead could not be retrieved');
    const value = (name: string) => fields.field_data.find(field => field.name === name)?.values[0]?.trim() || '';
    const name = value('full_name') || `${value('first_name')} ${value('last_name')}`.trim() || `Meta lead ${lead.leadgen_id}`;
    const phone = value('phone_number').replace(/[\s().-]/g, '').replace(/^00/, '+');
    const email = z.email().max(254).safeParse(value('email').toLowerCase()).data;
    await this.inbound.lead(tenantId, {
      id: lead.leadgen_id, source: 'Meta Ads', name: name.slice(0, 200), email, phone: phonePattern.test(phone) ? phone : undefined,
      consent: false, formId: lead.form_id, adId: lead.ad_id,
    });
  }
}
