import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Injectable, Param, Post, Put, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { VaultService } from './vault.js';
import { aiVoiceAvailable, voiceProvider } from './voice-provider.js';
import { IntegrationConfig } from './integration-config.js';
import { deliverAutomation, destinationId, sampleAutomationEvent } from './automation-destinations.js';

const type = 'provider-whatsapp';
const identity = 'meta';
const phoneId = z.string().trim().regex(/^\d{5,32}$/, 'Enter the Meta Phone Number ID');
const version = z.string().trim().regex(/^v\d{1,3}\.\d{1,2}$/, 'Use a Graph API version such as v27.0');
const whatsappInput = z.object({ phoneId, version, token: z.string().trim().min(10).max(4096) });
const embeddedSettings = z.object({ revision: z.string(), wabaId: phoneId, label: z.string().max(160), registered: z.boolean(), inbound: z.boolean(), businessApp: z.boolean().default(false),
  workspaceApp: z.boolean().default(false), appId: phoneId.optional() });
const storedSettings = z.object({ phoneId, version, encryptedToken: z.string().min(1), embedded: embeddedSettings.optional() });

function key() {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) throw new ServiceUnavailableException('Provider credential encryption is unavailable');
  return createHmac('sha256', secret).update('folio-whatsapp-token-v1').digest();
}

@Injectable()
export class ProviderSettings {
  constructor(private readonly db: PrismaService, private readonly vault: VaultService, private readonly integrations: IntegrationConfig) {}

  async testDestination(tenantId: string, group: string) {
    const destination = destinationId.safeParse(group);
    if (!destination.success) throw new BadRequestException('Choose an automation destination');
    const event = sampleAutomationEvent();
    await deliverAutomation(destination.data, await this.integrations.resolve(tenantId, destination.data), event);
    return { eventId: event.eventId };
  }

  private selector(tenantId: string) { return { tenantId_type_identity: { tenantId, type, identity } }; }

  private async whatsapp(tenantId: string) {
    const record = await this.db.crmRecord.findUnique({ where: this.selector(tenantId), select: { data: true } });
    if (!record) return { source: 'server' as const, ...this.envWhatsapp(tenantId) };
    const parsed = storedSettings.safeParse(record.data);
    if (!parsed.success) throw new ServiceUnavailableException('The WhatsApp settings need to be saved again');
    return { source: 'workspace' as const, ...parsed.data };
  }

  private envWhatsapp(tenantId: string): Partial<z.infer<typeof whatsappInput>> {
    // A process-wide sender belongs to the webhook tenant when one is configured.
    if (process.env.INBOUND_TENANT_ID && tenantId !== process.env.INBOUND_TENANT_ID) return {};
    const result = whatsappInput.safeParse({ phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID, version: process.env.WHATSAPP_API_VERSION || 'v26.0', token: process.env.WHATSAPP_TOKEN });
    return result.success ? result.data : {};
  }

  async sender(tenantId: string) {
    const config = await this.whatsapp(tenantId);
    if (config.source === 'workspace') {
      if (config.embedded && !config.embedded.registered) throw new ServiceUnavailableException('Finish registering the WhatsApp number in Settings → Integrations.');
      return { phoneId: config.phoneId, version: config.version, token: this.decrypt(tenantId, config.encryptedToken) };
    }
    if (!config.phoneId || !config.version || !config.token) throw new ServiceUnavailableException('An admin can connect WhatsApp in Settings → Integrations');
    return { phoneId: config.phoneId, version: config.version, token: config.token };
  }

  private decrypt(tenantId: string, encryptedToken: string) {
    try {
      const bytes = Buffer.from(encryptedToken, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(tenantId));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
    } catch { throw new ServiceUnavailableException('The WhatsApp access token needs to be saved again'); }
  }

  async embedded(tenantId: string) {
    const config = await this.whatsapp(tenantId);
    return config.source === 'workspace' && config.embedded ? { ...config.embedded, phoneId: config.phoneId, version: config.version } : null;
  }

  async embeddedCredentials(tenantId: string) {
    const config = await this.whatsapp(tenantId);
    if (config.source !== 'workspace' || !config.embedded) throw new BadRequestException('Connect an account with Meta first.');
    return { ...config.embedded, phoneId: config.phoneId, version: config.version, token: this.decrypt(tenantId, config.encryptedToken) };
  }

  async updateEmbedded(user: SessionUser, revision: string, changes: Pick<Partial<z.infer<typeof embeddedSettings>>, 'registered' | 'inbound'>) {
    await this.db.$transaction(async tx => {
      const row = await tx.crmRecord.findUnique({ where: this.selector(user.tenantId) });
      const current = storedSettings.safeParse(row?.data).data;
      if (!row || current?.embedded?.revision !== revision) throw new ConflictException('The WhatsApp connection changed. Reload and try again.');
      const saved = await tx.crmRecord.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { data: { ...current, embedded: { ...current.embedded, ...changes } } } });
      if (!saved.count) throw new ConflictException('The WhatsApp connection changed. Reload and try again.');
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: type, resourceId: row.id, action: changes.inbound ? 'subscribe WhatsApp replies' : 'register WhatsApp number' } });
    });
  }

  async acceptsWhatsApp(tenantId: string, incomingPhoneId?: string) {
    const config = await this.whatsapp(tenantId);
    return !config.phoneId || config.phoneId === incomingPhoneId;
  }

  async status(tenantId: string) {
    const [whatsapp, storage, configuration, calling, llm, webhook] = await Promise.all([
      this.whatsapp(tenantId), this.vault.workspaceStorageMode(tenantId),
      this.integrations.publicSettings(tenantId), this.integrations.calling(tenantId),
      this.integrations.resolve(tenantId, 'llm'), this.integrations.resolve(tenantId, 'webhook'),
    ]);
    return {
      storage,
      configuration,
      whatsapp: {
        source: whatsapp.phoneId ? whatsapp.source : null,
        phoneId: whatsapp.phoneId ?? '',
        version: whatsapp.version ?? 'v27.0',
        inbound: whatsapp.source === 'workspace' && whatsapp.embedded ? whatsapp.embedded.inbound : Boolean(webhook.META_APP_SECRET && webhook.META_VERIFY_TOKEN || whatsapp.phoneId && process.env.INBOUND_TENANT_ID === tenantId && process.env.META_APP_SECRET && process.env.META_VERIFY_TOKEN),
      },
      llm: Boolean(llm.AI_API_URL && llm.AI_MODEL),
      voice: aiVoiceAvailable(calling),
      voiceProvider: voiceProvider(calling),
      tenantId,
    };
  }

  async save(user: SessionUser, input: z.infer<typeof whatsappInput>) {
    await this.db.$transaction(tx => this.storeWhatsApp(tx, user, input));
    return this.status(user.tenantId);
  }

  async storeWhatsApp(tx: Prisma.TransactionClient, user: SessionUser, input: z.infer<typeof whatsappInput>, embedded?: z.infer<typeof embeddedSettings>) {
    if (embedded) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('whatsapp-messaging-account'), hashtext(${embedded.wabaId}))`;
      const elsewhere = await tx.crmRecord.findFirst({ where: { type, identity, tenantId: { not: user.tenantId }, data: { path: ['embedded', 'wabaId'], equals: embedded.wabaId } }, select: { id: true } });
      if (elsewhere) throw new ConflictException('This WhatsApp Messaging account is already connected to another workspace');
      const current = storedSettings.safeParse((await tx.crmRecord.findUnique({ where: this.selector(user.tenantId), select: { data: true } }))?.data).data;
      if (current?.embedded?.wabaId === embedded.wabaId && current.phoneId === input.phoneId && current.embedded.inbound &&
        current.embedded.workspaceApp === embedded.workspaceApp && (current.embedded.appId === embedded.appId || !current.embedded.appId && !embedded.workspaceApp)) embedded = { ...embedded, inbound: true };
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(), iv);
    cipher.setAAD(Buffer.from(user.tenantId));
    const ciphertext = Buffer.concat([cipher.update(input.token, 'utf8'), cipher.final()]);
    const data = { phoneId: input.phoneId, version: input.version, encryptedToken: Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url'), ...(embedded ? { embedded } : {}) };
    const record = await tx.crmRecord.upsert({ where: this.selector(user.tenantId), update: { data }, create: { tenantId: user.tenantId, type, title: 'WhatsApp provider', identity, data }, select: { id: true } });
    await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: type, resourceId: record.id, action: embedded ? 'connect WhatsApp with Meta' : 'configure' } });
  }
}

@Controller('api/settings/integrations')
@UseGuards(AuthGuard, StaffGuard)
export class ProviderSettingsController {
  constructor(private readonly settings: ProviderSettings, private readonly integrations: IntegrationConfig) {}

  @Get()
  status(@CurrentUser() user: SessionUser) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.settings.status(user.tenantId);
  }

  @Put('whatsapp')
  save(@CurrentUser() user: SessionUser, @Body({ schema: whatsappInput }) input: z.infer<typeof whatsappInput>) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.settings.save(user, input);
  }

  @Put('config/:group')
  async configure(@CurrentUser() user: SessionUser, @Param('group') group: string, @Body() input: unknown) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    await this.integrations.save(user, group, input);
    return this.settings.status(user.tenantId);
  }

  @Post('automation/:group/test')
  @HttpCode(200)
  testDestination(@CurrentUser() user: SessionUser, @Param('group') group: string) {
    if (user.role !== 'ADMIN') throw new ForbiddenException();
    return this.settings.testDestination(user.tenantId, group);
  }
}
