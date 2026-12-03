import { Body, Controller, Headers, HttpCode, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { InboundService } from './integrations.js';

const received = z.object({ type: z.literal('email.received'), data: z.object({ email_id: z.uuid() }) });
const email = z.object({
  from: z.string().max(500), subject: z.string().nullable().optional(),
  text: z.string().nullable().optional(), html: z.string().nullable().optional(),
});

@Controller('integrations/resend')
export class ResendWebhookController {
  constructor(private readonly inbound: InboundService) {}

  @Post() @HttpCode(200)
  async receive(
    @Req() request: { rawBody?: Buffer },
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
    @Body() body?: unknown,
  ) {
    const { RESEND_INBOUND_TENANT_ID: tenantId, RESEND_INBOUND_API_KEY: apiKey, RESEND_INBOUND_WEBHOOK_SECRET: secret } = process.env;
    if (!tenantId || !apiKey || !secret || !/^whsec_[A-Za-z0-9+/=_-]+$/.test(secret)) throw new ServiceUnavailableException('Inbound email is unavailable');
    if (!request.rawBody || !id || !/^[\w-]{1,150}$/.test(id) || !timestamp || !/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 || !signature || signature.length > 2048) throw new UnauthorizedException();
    const key = Buffer.from(secret.slice(6), 'base64');
    if (key.length < 16) throw new ServiceUnavailableException('Configure a valid inbound email signing secret');
    const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(request.rawBody).digest();
    const valid = signature.split(' ').some(part => {
      if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(part)) return false;
      const candidate = Buffer.from(part.slice(3), 'base64');
      return candidate.length === expected.length && timingSafeEqual(candidate, expected);
    });
    if (!valid) throw new UnauthorizedException();
    const event = received.safeParse(body).data;
    if (!event) return { accepted: true };
    let result: z.infer<typeof email> | undefined;
    try {
      const response = await fetch(`https://api.resend.com/emails/receiving/${event.data.email_id}?html_format=cid`, {
        headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(12_000),
      });
      if (response.ok) result = email.safeParse(await response.json()).data;
    } catch { throw new ServiceUnavailableException('The email provider did not respond'); }
    if (!result) throw new ServiceUnavailableException('The received email could not be retrieved');
    const address = result.from.match(/<([^<>]+)>\s*$/)?.[1] || result.from;
    const sender = z.email().max(254).safeParse(address.trim().toLowerCase()).data;
    if (!sender) return { accepted: true };
    const fallback = result.html?.slice(0, 60_000).replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<\/?(?:p|br|div|li)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
    const message = (result.text?.trim() || fallback || 'No text body.').slice(0, 6000);
    await this.inbound.message(tenantId, { id: event.data.email_id, channel: 'email', sender, subject: result.subject?.slice(0, 200), message });
    return { accepted: true };
  }
}
