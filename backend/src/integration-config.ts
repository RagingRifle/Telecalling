import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { destinationId, destinationSchemas } from './automation-destinations.js';

const text = z.string().trim().max(512);
const secret = z.string().trim().max(4096);
const metaId = z.string().trim().regex(/^\d{1,32}$/, 'Enter the numeric Meta account ID');
const graphVersion = z.string().trim().regex(/^v\d{1,3}\.\d{1,2}$/, 'Enter a Graph API version such as v27.0');
const webhookKey = z.string().trim().min(16).max(512);
const metaSigning = {
  META_APP_SECRET: z.union([z.literal(''), webhookKey]).optional(),
  META_VERIFY_TOKEN: z.union([z.literal(''), webhookKey]).optional(),
  META_GRAPH_API_VERSION: graphVersion,
};
export const smsVariables = (value: string | undefined) => (value || '').split(/[\s,]+/).filter(Boolean);
const smsVariableList = text.refine(value => {
  const keys = smsVariables(value);
  return keys.length <= 12 && new Set(keys).size === keys.length &&
    keys.every(key => /^[A-Za-z][\w]{0,39}$/.test(key) && !['mobiles', 'constructor', 'prototype'].includes(key.toLowerCase()));
}, 'Enter up to 12 unique MSG91 variable names, separated by commas').optional();
const provider = z.enum(['exotel', 'twilio', 'smartflo']);
const smtpHosts = z.enum(['smtp.gmail.com', 'smtp.office365.com', 'smtp.resend.com', 'smtp.mailgun.org']);
const llmHosts = new Set(['api.openai.com', 'openrouter.ai', 'api.groq.com', 'api.deepseek.com', 'api.mistral.ai', 'api.together.xyz', 'api.x.ai', 'generativelanguage.googleapis.com']);
const llmUrl = z.url().refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash && !url.search && llmHosts.has(url.hostname) && url.pathname.endsWith('/chat/completions');
  } catch { return false; }
}, 'Use the HTTPS chat-completions URL of a supported provider');
const wssOrigin = z.string().refine(value => {
  if (!value) return true;
  try { const url = new URL(value); return url.protocol === 'wss:' && url.origin !== 'null' && !url.username && !url.password && url.pathname === '/' && !url.hash && !url.search; } catch { return false; }
}, 'Enter the public WSS origin for your CRM backend');

const schemas = {
  calling: z.strictObject({
    CALL_PROVIDER: provider,
    EXOTEL_ACCOUNT_SID: text.optional(), EXOTEL_API_KEY: secret.optional(), EXOTEL_API_TOKEN: secret.optional(), EXOTEL_AGENT_PHONE: text.optional(), EXOTEL_CALLER_ID: text.optional(),
    EXOTEL_REGION: z.enum(['in', 'sg']).optional(), EXOTEL_STATUS_CALLBACK_URL: z.union([z.literal(''), z.url({ protocol: /^https$/ })]).optional(), EXOTEL_RECORD_CALLS: z.enum(['true', 'false']).optional(),
    TWILIO_ACCOUNT_SID: text.optional(), TWILIO_AUTH_TOKEN: secret.optional(), TWILIO_PHONE_NUMBER: text.optional(),
    SMARTFLO_TOKEN: secret.optional(), SMARTFLO_AGENT_NUMBER: text.optional(), SMARTFLO_CALLER_ID: text.optional(), SMARTFLO_SUPPORT_API_KEY: secret.optional(), SMARTFLO_VOICE_SECRET: z.union([z.literal(''), z.string().min(32).max(512)]).optional(), SMARTFLO_VOICE_URL: wssOrigin.optional(),
  }),
  llm: z.strictObject({ AI_API_URL: llmUrl, AI_MODEL: text.min(1), AI_API_KEY: secret.optional() }),
  speech: z.strictObject({ AI_REALTIME_MODEL: text.min(1), AI_REALTIME_VOICE: text.min(1), AI_TRANSCRIPTION_MODEL: text.min(1), AI_REALTIME_KEY: secret.optional() }),
  storage: z.strictObject({ R2_ACCOUNT_ID: z.string().trim().toLowerCase().regex(/^[a-f0-9]{32}$/), R2_BUCKET: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/), R2_JURISDICTION: z.enum(['', 'eu', 'fedramp']), R2_ACCESS_KEY_ID: secret.optional(), R2_SECRET_ACCESS_KEY: secret.optional() }),
  webhook: z.strictObject({ META_APP_SECRET: secret.optional(), META_VERIFY_TOKEN: z.union([z.literal(''), z.string().trim().min(16).max(512)]).optional() }),
  facebook: z.strictObject({ ...metaSigning, META_PAGE_ID: metaId, META_PAGE_ACCESS_TOKEN: secret.optional() }),
  instagram: z.strictObject({ ...metaSigning, INSTAGRAM_ACCOUNT_ID: metaId, INSTAGRAM_ACCESS_TOKEN: secret.optional() }),
  'google-ads': z.strictObject({ GOOGLE_ADS_WEBHOOK_KEY: z.union([z.literal(''), webhookKey]).optional() }),
  'form-capture': z.strictObject({ FORM_CAPTURE_KEY: z.union([z.literal(''), webhookKey]).optional() }),
  sms: z.strictObject({ MSG91_AUTH_KEY: secret.optional(), MSG91_TEMPLATE_ID: z.string().trim().regex(/^[\w-]{1,100}$/, 'Enter the MSG91 template ID'), MSG91_VARIABLES: smsVariableList }),
  razorpay: z.strictObject({ RAZORPAY_KEY_ID: z.string().trim().regex(/^rzp_(test|live)_[A-Za-z0-9]+$/), RAZORPAY_KEY_SECRET: secret.optional(), RAZORPAY_WEBHOOK_SECRET: z.union([z.literal(''), webhookKey]).optional() }),
  email: z.strictObject({
    EMAIL_PROVIDER: z.enum(['smtp', 'resend']), EMAIL_FROM: z.email(), RESEND_API_KEY: secret.optional(),
    SMTP_HOST: smtpHosts.optional(),
    SMTP_PORT: z.enum(['465', '587']).optional(), SMTP_AUTH_METHOD: z.enum(['password', 'oauth2']).optional(),
    SMTP_USER: text.optional(), SMTP_PASSWORD: secret.optional(),
    SMTP_OAUTH_CLIENT_ID: text.optional(), SMTP_OAUTH_CLIENT_SECRET: secret.optional(), SMTP_OAUTH_REFRESH_TOKEN: secret.optional(),
  }),
  ...destinationSchemas,
};
export type IntegrationGroup = keyof typeof schemas;
export type RuntimeConfig = Record<string, string | undefined>;
const groups = Object.keys(schemas) as IntegrationGroup[];
const secretFields = new Set(['EXOTEL_API_KEY', 'EXOTEL_API_TOKEN', 'TWILIO_AUTH_TOKEN', 'SMARTFLO_TOKEN', 'SMARTFLO_SUPPORT_API_KEY', 'SMARTFLO_VOICE_SECRET', 'AI_API_KEY', 'AI_REALTIME_KEY', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'META_APP_SECRET', 'META_VERIFY_TOKEN', 'AI_REALTIME_URL', 'RESEND_API_KEY', 'SMTP_PASSWORD', 'SMTP_OAUTH_CLIENT_SECRET', 'SMTP_OAUTH_REFRESH_TOKEN']);
for (const field of ['AUTOMATION_WEBHOOK_URL', 'AUTOMATION_WEBHOOK_TOKEN', 'SHEETS_PRIVATE_KEY']) secretFields.add(field);
for (const field of ['META_PAGE_ACCESS_TOKEN', 'INSTAGRAM_ACCESS_TOKEN', 'GOOGLE_ADS_WEBHOOK_KEY', 'FORM_CAPTURE_KEY', 'MSG91_AUTH_KEY']) secretFields.add(field);
for (const field of ['RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) secretFields.add(field);
const workspaceOnly = new Set<IntegrationGroup>(['webhook', 'facebook', 'instagram', 'google-ads', 'form-capture', 'sms', 'razorpay']);
const kind = 'provider-config';
export type OAuthApplicationProvider = 'google' | 'microsoft' | 'whatsapp' | 'facebook' | 'instagram';
const defaultValues: RuntimeConfig = { CALL_PROVIDER: 'exotel', EXOTEL_REGION: 'in', EXOTEL_RECORD_CALLS: 'false', AI_REALTIME_VOICE: 'marin', AI_TRANSCRIPTION_MODEL: 'gpt-4o-mini-transcribe', R2_JURISDICTION: '', EMAIL_PROVIDER: 'smtp', SMTP_PORT: '465', SMTP_AUTH_METHOD: 'password' };

export const storageProfile = (values: RuntimeConfig) => createHash('sha256').update([values.R2_ACCOUNT_ID, values.R2_BUCKET, values.R2_JURISDICTION || ''].join('/')).digest('hex').slice(0, 24);

function encryptionKey() {
  const root = process.env.AUTH_SECRET;
  if (!root || root.length < 32) throw new ServiceUnavailableException('Integration encryption is unavailable');
  return createHmac('sha256', root).update('crm-integration-config-v1').digest();
}

@Injectable()
export class IntegrationConfig {
  constructor(private readonly db: PrismaService) {}

  private async read(tenantId: string, identity: string, db: Pick<PrismaService, 'crmRecord'> = this.db): Promise<RuntimeConfig | undefined> {
    const row = await db.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId, type: kind, identity } }, select: { data: true } });
    if (!row) return undefined;
    try {
      const { encrypted } = row.data as { encrypted: string };
      const packed = Buffer.from(encrypted, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), packed.subarray(0, 12));
      decipher.setAAD(Buffer.from(`${tenantId}:${identity}`));
      decipher.setAuthTag(packed.subarray(12, 28));
      return z.record(z.string(), z.string()).parse(JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString()));
    } catch { throw new ServiceUnavailableException('Could not read the saved integration credentials'); }
  }

  private encode(tenantId: string, identity: string, values: RuntimeConfig) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
    cipher.setAAD(Buffer.from(`${tenantId}:${identity}`));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
    return { encrypted: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url') };
  }

  async resolve(tenantId: string, group: IntegrationGroup, db: Pick<PrismaService, 'crmRecord'> = this.db, preferConnected = true): Promise<RuntimeConfig> {
    if (group === 'email' && preferConnected) {
      const mailbox = await this.mailbox(tenantId, db);
      if (mailbox) {
        const provider = mailbox.EMAIL_PROVIDER === 'gmail' ? 'google' : 'microsoft';
        const app = await this.oauthApplication(tenantId, provider, db);
        const secret = app?.clientId === mailbox.EMAIL_OAUTH_CLIENT_ID ? app?.clientSecret : mailbox.EMAIL_OAUTH_LINKED_APP_SECRET;
        return secret ? { ...mailbox, CRM_OAUTH_APP_ID: mailbox.EMAIL_OAUTH_CLIENT_ID, CRM_OAUTH_APP_SECRET: secret } : mailbox;
      }
    }
    if ((group === 'facebook' || group === 'instagram') && preferConnected) {
      const connected = await this.metaChannel(tenantId, group, db);
      if (connected) return connected;
    }
    const saved = await this.read(tenantId, group, db);
    const fields = Object.keys(schemas[group].shape);
    const defaults = Object.fromEntries(fields.map(field => [field, defaultValues[field]]));
    if (saved) return { ...defaults, ...saved };
    if (workspaceOnly.has(group) || destinationId.safeParse(group).success) return {};
    if (group === 'speech') fields.push('AI_REALTIME_URL');
    if (group === 'email') fields.push('SMTP_SECURE');
    return { ...defaults, ...Object.fromEntries(fields.filter(field => process.env[field] !== undefined && process.env[field] !== '').map(field => [field, process.env[field]])) };
  }

  async calling(tenantId: string) {
    const [calling, speech] = await Promise.all([this.resolve(tenantId, 'calling'), this.resolve(tenantId, 'speech')]);
    return { ...calling, ...speech };
  }

  async publicSettings(tenantId: string) {
    return Object.fromEntries(await Promise.all(groups.map(async group => {
      const values = await this.resolve(tenantId, group, this.db, false);
      const saved = Boolean(await this.read(tenantId, group));
      const visible = Object.fromEntries(Object.entries(values).filter(([field]) => !secretFields.has(field)));
      if (visible.AI_API_URL && !llmUrl.safeParse(visible.AI_API_URL).success) delete visible.AI_API_URL;
      return [group, { saved, values: visible, secrets: Object.keys(values).filter(field => secretFields.has(field) && Boolean(values[field])) }];
    })));
  }

  storedBucket(tenantId: string, profile?: string) { return this.read(tenantId, profile ? `storage:${profile}` : 'storage'); }

  mailbox(tenantId: string, db: Pick<PrismaService, 'crmRecord'> = this.db) { return this.read(tenantId, 'email-mailbox', db); }

  async storeMailbox(tx: Prisma.TransactionClient, tenantId: string, values: RuntimeConfig) {
    const identity = 'email-mailbox';
    const data = this.encode(tenantId, identity, values);
    await tx.crmRecord.upsert({ where: { tenantId_type_identity: { tenantId, type: kind, identity } }, update: { data }, create: { tenantId, type: kind, identity, title: 'Connected email mailbox', data } });
  }

  removeMailbox(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.crmRecord.deleteMany({ where: { tenantId, type: kind, identity: 'email-mailbox' } });
  }

  oauthApplication(tenantId: string, provider: OAuthApplicationProvider, db: Pick<PrismaService, 'crmRecord'> = this.db) {
    return this.read(tenantId, `oauth-application:${provider}`, db);
  }

  async saveOAuthApplication(tx: Prisma.TransactionClient, tenantId: string, provider: OAuthApplicationProvider, values: RuntimeConfig) {
    const identity = `oauth-application:${provider}`;
    const data = this.encode(tenantId, identity, values);
    await tx.crmRecord.upsert({ where: { tenantId_type_identity: { tenantId, type: kind, identity } }, update: { data },
      create: { tenantId, type: kind, identity, title: 'Workspace OAuth application', data } });
  }

  metaChannel(tenantId: string, provider: 'facebook' | 'instagram', db: Pick<PrismaService, 'crmRecord'> = this.db) {
    return this.read(tenantId, `meta-channel:${provider}`, db);
  }

  metaPageSelection(tenantId: string, db: Pick<PrismaService, 'crmRecord'> = this.db) {
    return this.read(tenantId, 'meta-page-selection', db);
  }

  async storeMetaConnection(tx: Prisma.TransactionClient, tenantId: string, identity: 'meta-channel:facebook' | 'meta-channel:instagram' | 'meta-page-selection', values: RuntimeConfig) {
    const data = this.encode(tenantId, identity, values);
    await tx.crmRecord.upsert({ where: { tenantId_type_identity: { tenantId, type: kind, identity } }, update: { data },
      create: { tenantId, type: kind, identity, title: 'Connected Meta account', data } });
  }

  removeMetaConnection(tx: Prisma.TransactionClient, tenantId: string, identity: 'meta-channel:facebook' | 'meta-channel:instagram' | 'meta-page-selection') {
    return tx.crmRecord.deleteMany({ where: { tenantId, type: kind, identity } });
  }

  googleCalendar(tenantId: string) { return this.read(tenantId, 'google-calendar'); }

  async storeGoogleCalendar(tx: Prisma.TransactionClient, tenantId: string, values: RuntimeConfig) {
    const identity = 'google-calendar';
    const data = this.encode(tenantId, identity, values);
    await tx.crmRecord.upsert({ where: { tenantId_type_identity: { tenantId, type: kind, identity } }, update: { data },
      create: { tenantId, type: kind, title: 'Google Calendar connection', identity, data } });
  }

  async removeGoogleCalendar(tx: Prisma.TransactionClient, tenantId: string) {
    await tx.crmRecord.deleteMany({ where: { tenantId, type: kind, identity: 'google-calendar' } });
  }

  async companyCredentials(tenantId: string, db: Pick<PrismaService, 'crmRecord'> = this.db): Promise<RuntimeConfig> {
    return await this.read(tenantId, 'company-sign-in', db) ?? {};
  }

  async storeCompanyCredentials(tx: Prisma.TransactionClient, tenantId: string, values: RuntimeConfig) {
    const identity = 'company-sign-in';
    const data = this.encode(tenantId, identity, values);
    await tx.crmRecord.upsert({ where: { tenantId_type_identity: { tenantId, type: kind, identity } },
      create: { tenantId, type: kind, identity, title: 'Company sign-in credentials', data }, update: { data } });
  }

  private requiredCredentials(group: IntegrationGroup, values: RuntimeConfig) {
    switch (group) {
      case 'zapier': case 'pabbly': case 'make': case 'n8n': return ['AUTOMATION_WEBHOOK_URL'];
      case 'google-sheets': return ['SHEETS_PRIVATE_KEY'];
      case 'storage': return ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'];
      case 'speech': return ['AI_REALTIME_KEY'];
      case 'webhook': return ['META_APP_SECRET', 'META_VERIFY_TOKEN'];
      case 'facebook': return ['META_APP_SECRET', 'META_VERIFY_TOKEN', 'META_PAGE_ACCESS_TOKEN'];
      case 'instagram': return ['META_APP_SECRET', 'META_VERIFY_TOKEN', 'INSTAGRAM_ACCESS_TOKEN'];
      case 'google-ads': return ['GOOGLE_ADS_WEBHOOK_KEY'];
      case 'form-capture': return ['FORM_CAPTURE_KEY'];
      case 'sms': return ['MSG91_AUTH_KEY'];
      case 'razorpay': return ['RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'];
      case 'email':
        if (values.EMAIL_PROVIDER === 'resend') return ['RESEND_API_KEY'];
        return values.SMTP_AUTH_METHOD === 'oauth2'
          ? ['SMTP_HOST', 'SMTP_USER', 'SMTP_OAUTH_CLIENT_ID', 'SMTP_OAUTH_CLIENT_SECRET', 'SMTP_OAUTH_REFRESH_TOKEN']
          : ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD'];
      case 'calling':
        if (values.CALL_PROVIDER === 'twilio') return ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'];
        if (values.CALL_PROVIDER === 'smartflo') return ['SMARTFLO_TOKEN', 'SMARTFLO_AGENT_NUMBER'];
        return ['EXOTEL_ACCOUNT_SID', 'EXOTEL_API_KEY', 'EXOTEL_API_TOKEN', 'EXOTEL_AGENT_PHONE', 'EXOTEL_CALLER_ID'];
      default: return [];
    }
  }

  async save(user: SessionUser, groupName: string, input: unknown) {
    const group = groups.find(value => value === groupName);
    if (!group) throw new BadRequestException('Unknown integration');
    const parsed = schemas[group].safeParse(input);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(issue => issue.message));
    const patch = parsed.data as RuntimeConfig;
    try { await this.db.$transaction(async tx => {
      const current = await this.resolve(user.tenantId, group, tx, false);
      const endpointChanged = group === 'llm' && current.AI_API_URL !== patch.AI_API_URL;
      const bucketChanged = group === 'storage' && storageProfile(current) !== storageProfile(patch);
      const smtpHostChanged = group === 'email' && patch.SMTP_HOST && patch.SMTP_HOST !== current.SMTP_HOST;
      const baseline = bucketChanged ? await this.read(user.tenantId, `storage:${storageProfile(patch)}`, tx) || {} : { ...current };
      if (endpointChanged) delete baseline.AI_API_KEY;
      if (group === 'facebook' && current.META_PAGE_ID !== patch.META_PAGE_ID) delete baseline.META_PAGE_ACCESS_TOKEN;
      if (group === 'instagram' && current.INSTAGRAM_ACCOUNT_ID !== patch.INSTAGRAM_ACCOUNT_ID) delete baseline.INSTAGRAM_ACCESS_TOKEN;
      if (patch.AUTOMATION_WEBHOOK_URL && current.AUTOMATION_WEBHOOK_URL !== patch.AUTOMATION_WEBHOOK_URL) delete baseline.AUTOMATION_WEBHOOK_TOKEN;
      if (group === 'google-sheets' && current.SHEETS_CLIENT_EMAIL !== patch.SHEETS_CLIENT_EMAIL) delete baseline.SHEETS_PRIVATE_KEY;
      if (smtpHostChanged) {
        delete baseline.SMTP_PASSWORD;
        delete baseline.SMTP_OAUTH_CLIENT_ID;
        delete baseline.SMTP_OAUTH_CLIENT_SECRET;
        delete baseline.SMTP_OAUTH_REFRESH_TOKEN;
      }
      const values = { ...baseline, ...Object.fromEntries(Object.entries(patch).filter(([field, value]) => !secretFields.has(field) || Boolean(value))) };
      delete values.AI_REALTIME_URL;
      if (group === 'email') {
        if (values.EMAIL_PROVIDER === 'smtp' && (!smtpHosts.safeParse(values.SMTP_HOST).success || !['465', '587'].includes(values.SMTP_PORT || ''))) throw new BadRequestException('Choose a supported SMTP host and port');
        delete values.SMTP_SECURE;
        values.SMTP_REQUIRE_TLS = 'true';
      }
      if (this.requiredCredentials(group, values).some(field => !values[field])) throw new BadRequestException('Complete the required provider credentials');
      const profiles = group === 'storage' ? [group, `storage:${storageProfile(values)}`] : [group];
      for (const identity of profiles) {
        const data = this.encode(user.tenantId, identity, values);
        await tx.crmRecord.upsert({ where: { tenantId_type_identity: { tenantId: user.tenantId, type: kind, identity } }, update: { data }, create: { tenantId: user.tenantId, type: kind, title: 'Integration settings', identity, data } });
      }
      await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: 'integration', action: `configure ${group}` } });
    }, { isolationLevel: 'Serializable' }); } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) throw new ConflictException('These settings changed. Refresh and try again');
      throw error;
    }
  }
}
