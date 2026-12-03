import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { frontendRedirect } from './connection-attempt.js';
import type { RuntimeConfig } from './integration-config.js';

export const mailboxProvider = z.enum(['gmail', 'outlook']);
export type MailboxProvider = z.infer<typeof mailboxProvider>;
const gmailSend = 'https://www.googleapis.com/auth/gmail.send';
const graphSend = 'https://graph.microsoft.com/Mail.Send';
const providerInfo = {
  gmail: { title: 'Gmail', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: `openid email ${gmailSend}` },
  outlook: { title: 'Microsoft 365', authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token', scope: `offline_access https://graph.microsoft.com/User.Read ${graphSend}` },
};
const grant = z.object({ access_token: z.string().min(1).max(16000), refresh_token: z.string().min(1).max(16000).optional(), scope: z.string().optional() });
type Email = { to: string; subject: string; text: string };

export function mailboxSettings(provider: MailboxProvider, app?: RuntimeConfig) {
  const google = provider === 'gmail';
  const ownGoogleClient = process.env.GOOGLE_EMAIL_CLIENT_ID || process.env.GOOGLE_EMAIL_CLIENT_SECRET;
  const clientId = app?.clientId ?? (google ? ownGoogleClient ? process.env.GOOGLE_EMAIL_CLIENT_ID : process.env.GOOGLE_CALENDAR_CLIENT_ID : process.env.MICROSOFT_EMAIL_CLIENT_ID)?.trim();
  const clientSecret = app?.clientSecret ?? (google ? ownGoogleClient ? process.env.GOOGLE_EMAIL_CLIENT_SECRET : process.env.GOOGLE_CALENDAR_CLIENT_SECRET : process.env.MICROSOFT_EMAIL_CLIENT_SECRET)?.trim();
  const redirectUri = frontendRedirect(app ? undefined : google ? process.env.GOOGLE_EMAIL_REDIRECT_URI : process.env.MICROSOFT_EMAIL_REDIRECT_URI, `/email-connect/${provider}`);
  return { ...providerInfo[provider], clientId, clientSecret, redirectUri, workspaceApp: !!app, configured: Boolean(clientId && clientSecret && redirectUri) };
}

export async function mailboxToken(provider: MailboxProvider, settings: ReturnType<typeof mailboxSettings>, parameters: Record<string, string>) {
  if (!settings.clientId || !settings.clientSecret) throw new ServiceUnavailableException(`Configure the ${settings.title} OAuth application first.`);
  const response = await fetch(settings.token, { method: 'POST', body: new URLSearchParams({ client_id: settings.clientId, client_secret: settings.clientSecret, ...parameters }), redirect: 'error', signal: AbortSignal.timeout(8000) })
    .catch(() => { throw new BadGatewayException(`Could not reach ${settings.title} to authorize the mailbox.`); });
  const result = grant.safeParse(await response.json().catch(() => null)).data;
  if (!response.ok || !result) throw new BadGatewayException(`${settings.title} could not authorize the mailbox. Reconnect and try again.`);
  return result;
}

export function hasSendPermission(provider: MailboxProvider, scope?: string) {
  if (!scope) return false;
  return scope.split(/\s+/).some(value => provider === 'gmail' ? value === gmailSend : ['mail.send', graphSend.toLowerCase()].includes(value.toLowerCase()));
}

export async function mailboxAddress(provider: MailboxProvider, accessToken: string) {
  const endpoint = provider === 'gmail' ? 'https://openidconnect.googleapis.com/v1/userinfo' : 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName';
  const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(8000) })
    .catch(() => { throw new BadGatewayException('Could not look up the signed-in email address.'); });
  const profile = await response.json().catch(() => null);
  const value = provider === 'gmail' ? (profile?.email_verified === true ? profile.email : '') : profile?.mail || profile?.userPrincipalName;
  const email = z.email().max(254).safeParse(value).data;
  if (!response.ok || !email) throw new BadGatewayException('The provider did not return a usable email address.');
  return email;
}

export async function sendConnectedMail(input: Email, config: RuntimeConfig, provider: MailboxProvider) {
  const app = config.CRM_OAUTH_APP_ID ? { clientId: config.CRM_OAUTH_APP_ID, clientSecret: config.CRM_OAUTH_APP_SECRET } : undefined;
  const settings = mailboxSettings(provider, app);
  const { EMAIL_FROM: from, EMAIL_OAUTH_REFRESH_TOKEN: refresh_token, EMAIL_OAUTH_CLIENT_ID: expected } = config;
  if (!from || !refresh_token || !settings.configured || settings.clientId !== expected) throw new ServiceUnavailableException(`Reconnect ${settings.title} from Settings → Integrations.`);
  const { access_token } = await mailboxToken(provider, settings, { grant_type: 'refresh_token', refresh_token });
  const message = provider === 'gmail' ? {
    raw: (await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail({ from, ...input })).message.toString('base64url'),
  } : { message: { subject: input.subject, body: { contentType: 'Text', content: input.text }, toRecipients: [{ emailAddress: { address: input.to } }] }, saveToSentItems: true };
  const url = provider === 'gmail' ? 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send' : 'https://graph.microsoft.com/v1.0/me/sendMail';
  const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(message), redirect: 'error', signal: AbortSignal.timeout(12000) })
    .catch(() => { throw new BadGatewayException(`${settings.title} could not confirm the send.`); });
  if (!response.ok) throw new BadGatewayException(`${settings.title} did not accept the message.`);
  if (provider === 'outlook') return { messageId: response.headers.get('request-id') || randomUUID() };
  const info = z.object({ id: z.string().min(1) }).safeParse(await response.json().catch(() => null)).data;
  if (!info) throw new BadGatewayException('Gmail did not return a message ID.');
  return { messageId: info.id };
}
