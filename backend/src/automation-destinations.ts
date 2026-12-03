import { BadGatewayException, ServiceUnavailableException } from '@nestjs/common';
import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { z } from 'zod';
import type { RuntimeConfig } from './integration-config.js';

const actions = {
  'Send to Zapier': 'zapier',
  'Send to Pabbly Connect': 'pabbly',
  'Send to Make': 'make',
  'Send to n8n': 'n8n',
  'Append to Google Sheets': 'google-sheets',
} as const;

export const destinationId = z.enum(['zapier', 'pabbly', 'make', 'n8n', 'google-sheets']);
type Destination = z.infer<typeof destinationId>;
type WebhookDestination = Exclude<Destination, 'google-sheets'>;

export const destinationForAction = (action: unknown) =>
  typeof action === 'string' && Object.hasOwn(actions, action) ? actions[action as keyof typeof actions] : undefined;

const triggerTypes = {
  'Lead created': 'leads', 'Call answered': 'communications', 'Call missed': 'communications',
  'Task overdue': 'tasks-workflows', 'Application deadline': 'applications', 'Invoice paid': 'sales-finance',
} as const;
export const recordTypeForTrigger = (trigger: unknown) =>
  typeof trigger === 'string' && Object.hasOwn(triggerTypes, trigger) ? triggerTypes[trigger as keyof typeof triggerTypes] : undefined;

const webhookHosts: Record<WebhookDestination, (host: string) => boolean> = {
  zapier: host => host === 'hooks.zapier.com',
  pabbly: host => host === 'connect.pabbly.com',
  make: host => /^hook(?:\.[a-z0-9-]+)?\.(?:make\.com|integromat\.com)$/.test(host),
  n8n: host => host.includes('.') && !isIP(host),
};

function webhookUrl(destination: WebhookDestination, value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
    url.pathname === '/' || !webhookHosts[destination](url.hostname)) return undefined;
  return url;
}

const webhook = (destination: WebhookDestination) => z.string().trim().max(4096)
  .refine(value => !value || Boolean(webhookUrl(destination, value)), 'Enter a valid public HTTPS webhook URL')
  .optional();
const webhookToken = z.string().trim().max(4096).regex(/^[\x21-\x7e]*$/, 'Enter a webhook credential without spaces').optional();

export const destinationSchemas = {
  zapier: z.strictObject({ AUTOMATION_WEBHOOK_URL: webhook('zapier') }),
  pabbly: z.strictObject({ AUTOMATION_WEBHOOK_URL: webhook('pabbly') }),
  make: z.strictObject({ AUTOMATION_WEBHOOK_URL: webhook('make'), AUTOMATION_WEBHOOK_TOKEN: webhookToken }),
  n8n: z.strictObject({ AUTOMATION_WEBHOOK_URL: webhook('n8n'), AUTOMATION_WEBHOOK_TOKEN: webhookToken }),
  'google-sheets': z.strictObject({
    SHEETS_SPREADSHEET_ID: z.string().trim().regex(/^[\w-]{10,200}$/, 'Enter the spreadsheet ID from the Google Sheets URL'),
    SHEETS_TAB: z.string().trim().min(1).max(100).regex(/^[^\r\n\[\]:*?/\\]+$/, 'Enter a valid sheet tab name'),
    SHEETS_CLIENT_EMAIL: z.email(),
    SHEETS_PRIVATE_KEY: z.string().trim().max(8192).transform(value => value.replaceAll('\\n', '\n')).refine(value => {
      if (!value) return true;
      try { return createPrivateKey(value).asymmetricKeyType === 'rsa'; }
      catch { return false; }
    }, 'Paste the RSA private key from your Google service account').optional(),
  }),
};

export type AutomationEvent = {
  eventId: string;
  test: boolean;
  trigger: string;
  occurredAt: string;
  ruleId: string;
  recordId: string;
  recordType: string;
  recordTitle: string;
  status: string;
  leadId: string;
};

export function sampleAutomationEvent(): AutomationEvent {
  return { eventId: randomUUID(), test: true, trigger: 'Lead created', occurredAt: new Date().toISOString(), ruleId: 'test-rule',
    recordId: 'test-lead', recordType: 'leads', recordTitle: 'Sample admissions enquiry', status: 'New enquiry', leadId: 'test-lead' };
}

const nonPublic = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(address, prefix);
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) nonPublic.addSubnet(address, prefix, 'ipv6');
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');

async function publicAddresses(host: string) {
  const dns = new Resolver({ timeout: 2000, tries: 1 });
  const results = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
  const addresses = results.flatMap((result, index) => result.status === 'fulfilled'
    ? result.value.map(address => ({ address, family: index === 0 ? 4 : 6 })) : []);
  if (!addresses.length || addresses.some(({ address, family }) => family === 4
    ? nonPublic.check(address)
    : !globalIPv6.check(address, 'ipv6') || nonPublic.check(address, 'ipv6'))) {
    throw new ServiceUnavailableException('The webhook must resolve to a public address');
  }
  return addresses;
}

export class DeliveryUnconfirmed extends BadGatewayException {
  constructor() { super('Delivery could not be confirmed. Check the destination before retrying.'); }
}

async function postWebhook(url: URL, event: AutomationEvent, headers: Record<string, string>) {
  const addresses = await publicAddresses(url.hostname);
  const body = JSON.stringify(event);
  const status = await new Promise<number>((resolve, reject) => {
    const outgoing = request(url, {
      method: 'POST', agent: false, signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Idempotency-Key': event.eventId, ...headers },
      // Connect only to the validated addresses and retain the hostname for TLS verification.
      lookup: (_hostname, options, callback) => {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    }, incoming => {
      resolve(incoming.statusCode || 502);
      incoming.destroy();
    });
    outgoing.on('error', () => reject(new DeliveryUnconfirmed()));
    outgoing.end(body);
  });
  checkDelivery(status);
}

function checkDelivery(status: number) {
  if (status >= 500) throw new DeliveryUnconfirmed();
  if (status < 200 || status >= 300) throw new BadGatewayException(`The destination returned HTTP ${status}`);
}

async function appendToSheets(config: RuntimeConfig, event: AutomationEvent) {
  const { SHEETS_CLIENT_EMAIL: email, SHEETS_PRIVATE_KEY: key, SHEETS_SPREADSHEET_ID: sheet, SHEETS_TAB: tab } = config;
  if (!email || !key || !sheet || !tab) throw new ServiceUnavailableException('Connect Google Sheets in Settings → Integrations');
  const tokenUrl = 'https://oauth2.googleapis.com/token';
  const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const issued = Math.floor(Date.now() / 1000);
  const claims = { iss: email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: tokenUrl, iat: issued, exp: issued + 300 };
  const jwt = `${base64({ alg: 'RS256', typ: 'JWT' })}.${base64(claims)}`;
  const assertion = `${jwt}.${sign('RSA-SHA256', Buffer.from(jwt), key).toString('base64url')}`;
  const token = await fetch(tokenUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  }).then(async result => result.ok ? z.object({ access_token: z.string().min(1) }).safeParse(await result.json()) : undefined).catch(() => undefined);
  if (!token?.success) throw new BadGatewayException('Google could not authorize the service account. Check its email and private key.');
  const range = encodeURIComponent(`'${tab.replaceAll("'", "''")}'!A:J`);
  const { eventId, test, trigger, occurredAt, ruleId, recordId, recordType, recordTitle, status, leadId } = event;
  const response = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheet)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.data.access_token}` },
    body: JSON.stringify({ values: [[eventId, test, trigger, occurredAt, ruleId, recordId, recordType, recordTitle, status, leadId]] }),
  }).catch(() => { throw new DeliveryUnconfirmed(); });
  await response.body?.cancel().catch(() => undefined);
  checkDelivery(response.status);
}

export async function deliverAutomation(destination: Destination, config: RuntimeConfig, event: AutomationEvent) {
  if (destination === 'google-sheets') return appendToSheets(config, event);
  const url = webhookUrl(destination, config.AUTOMATION_WEBHOOK_URL || '');
  if (!url) throw new ServiceUnavailableException('Save a webhook URL in Settings → Integrations');
  const token = config.AUTOMATION_WEBHOOK_TOKEN;
  const headers: Record<string, string> = {};
  if (token && destination === 'make') headers['x-make-apikey'] = token;
  if (token && destination === 'n8n') headers.Authorization = `Bearer ${token}`;
  await postWebhook(url, event, headers);
}
