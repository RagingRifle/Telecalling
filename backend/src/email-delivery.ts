import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { RuntimeConfig } from './integration-config.js';
import { mailboxProvider, sendConnectedMail } from './mail-oauth-providers.js';

export function hasEmailSender(config: RuntimeConfig) {
  if (mailboxProvider.safeParse(config.EMAIL_PROVIDER).success) return Boolean(config.EMAIL_FROM && config.EMAIL_OAUTH_REFRESH_TOKEN);
  if (config.EMAIL_PROVIDER === 'resend') return Boolean(config.EMAIL_FROM && config.RESEND_API_KEY);
  return Boolean(config.SMTP_HOST && config.SMTP_USER);
}

export async function deliverEmail(input: { to: string; subject: string; text: string }, config: RuntimeConfig) {
  const connected = mailboxProvider.safeParse(config.EMAIL_PROVIDER).data;
  if (connected) return sendConnectedMail(input, config, connected);
  if ((config.EMAIL_PROVIDER || 'smtp').toLowerCase() === 'smtp') {
    const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASSWORD: password } = config;
    if (!host || !user) throw new ServiceUnavailableException('Configure SMTP_HOST and SMTP_USER on the server');
    let auth: Record<string, string>;
    if (config.SMTP_AUTH_METHOD === 'oauth2') {
      const { SMTP_OAUTH_CLIENT_ID: clientId, SMTP_OAUTH_CLIENT_SECRET: clientSecret, SMTP_OAUTH_REFRESH_TOKEN: refreshToken } = config;
      if (!clientId || !clientSecret || !refreshToken) throw new ServiceUnavailableException('Configure SMTP OAuth credentials on the server');
      auth = { type: 'OAuth2', user, clientId, clientSecret, refreshToken };
    } else {
      if (!password) throw new ServiceUnavailableException('Configure SMTP_PASSWORD on the server');
      auth = { user, pass: password };
    }
    const port = Number(config.SMTP_PORT || 465);
    const transport = nodemailer.createTransport({ host, port, secure: config.SMTP_SECURE ? config.SMTP_SECURE === 'true' : port === 465, requireTLS: config.SMTP_REQUIRE_TLS === 'true', auth, connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 15_000 });
    try {
      const result = await transport.sendMail({ from: config.EMAIL_FROM || user, ...input });
      return { messageId: result.messageId };
    } catch { throw new BadGatewayException('Email provider could not confirm delivery'); }
    finally { transport.close(); }
  }
  const { RESEND_API_KEY: key, EMAIL_FROM: from } = config;
  if (!key || !from) throw new ServiceUnavailableException('Configure RESEND_API_KEY and EMAIL_FROM on the server');
  const response = await fetch('https://api.resend.com/emails', { method: 'POST', body: JSON.stringify({ ...input, from, to: [input.to] }), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new BadGatewayException('Email provider rejected the message');
  const result = await response.json() as { id: string };
  return { messageId: result.id };
}
