import { BadRequestException, Body, Controller, Headers, HttpCode, Param, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { InboundService, leadEvent } from './integrations.js';
import { IntegrationConfig } from './integration-config.js';
import { phonePattern } from './voice-provider.js';
import { webhookJson } from './webhook-json.js';

const externalForm = leadEvent.omit({ source: true }).extend({ test: z.boolean().optional() });
const googleId = z.union([z.string().regex(/^\d{1,40}$/), z.number().int().nonnegative()]).transform(String);
const googleIdFields = new Set(['form_id', 'campaign_id', 'creative_id']);
const googleLead = z.object({
  google_key: z.string().max(512),
  lead_id: leadEvent.shape.id,
  is_test: z.boolean().optional(),
  form_id: googleId.optional(),
  campaign_id: googleId.optional(),
  creative_id: googleId.optional(),
  gcl_id: z.string().trim().max(512).optional(),
  user_column_data: z.array(z.object({ column_id: z.string().optional(), column_name: z.string().optional(), string_value: z.string().max(2000).optional() })).max(100).default([]),
});

function authenticate(value: string | undefined, expected: string | undefined) {
  if (!expected) throw new ServiceUnavailableException('Connect this lead source in Settings → Integrations');
  if (typeof value !== 'string' || Buffer.byteLength(value) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(value), Buffer.from(expected))) {
    throw new UnauthorizedException('Invalid lead webhook key');
  }
}

@Controller('integrations/leads')
export class LeadCaptureController {
  constructor(private readonly config: IntegrationConfig, private readonly inbound: InboundService) {}

  @Post('google-ads/:workspaceId')
  @HttpCode(200)
  async fromGoogle(@Param('workspaceId') tenantId: string, @Req() request: { rawBody?: Buffer }, @Body() body: unknown) {
    const parsed = googleLead.safeParse(request.rawBody ? webhookJson(request.rawBody, googleIdFields) : body);
    if (!parsed.success) throw new BadRequestException('Invalid Google Ads lead payload');
    const input = parsed.data;
    const config = await this.config.resolve(tenantId, 'google-ads');
    authenticate(input.google_key, config.GOOGLE_ADS_WEBHOOK_KEY);
    if (!input.is_test) {
      const column = (...keys: string[]) => keys.map(key => input.user_column_data.find(field => (field.column_id || field.column_name) === key)?.string_value?.trim()).find(Boolean) || '';
      const email = z.email().max(254).safeParse(column('EMAIL', 'WORK_EMAIL', 'User Email')).data;
      const rawPhone = column('PHONE_NUMBER', 'WORK_PHONE', 'User Phone').replace(/[\s().-]/g, '').replace(/^00/, '+');
      const phone = phonePattern.test(rawPhone) ? rawPhone : undefined;
      const name = column('FULL_NAME', 'Full Name') || [column('FIRST_NAME', 'First Name'), column('LAST_NAME', 'Last Name')].filter(Boolean).join(' ') || email || phone || 'Google Ads enquiry';
      await this.inbound.lead(tenantId, {
        id: input.lead_id, source: 'Google Ads', name: name.slice(0, 200), email, phone, consent: false,
        course: column('EDUCATION_COURSE', 'EDUCATION_PROGRAM').slice(0, 200) || undefined,
        formId: input.form_id, campaignId: input.campaign_id, adId: input.creative_id, clickId: input.gcl_id,
      });
    }
    return { accepted: true, test: Boolean(input.is_test) };
  }

  @Post('forms/:workspaceId')
  @HttpCode(200)
  async fromForm(@Param('workspaceId') tenantId: string, @Headers('authorization') authorization: string | undefined,
    @Body({ schema: externalForm }) input: z.infer<typeof externalForm>) {
    const config = await this.config.resolve(tenantId, 'form-capture');
    authenticate(authorization?.match(/^Bearer (.+)$/i)?.[1], config.FORM_CAPTURE_KEY);
    if (!input.test) await this.inbound.lead(tenantId, { ...input, source: 'External form' });
    return { accepted: true, test: Boolean(input.test) };
  }
}
