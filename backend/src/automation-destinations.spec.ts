import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverAutomation, DeliveryUnconfirmed, destinationForAction, destinationSchemas, sampleAutomationEvent } from './automation-destinations.js';

const mocks = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn(), request: vi.fn() }));
vi.mock('node:dns/promises', () => ({
  Resolver: class { resolve4 = mocks.resolve4; resolve6 = mocks.resolve6; },
}));
vi.mock('node:https', () => ({ request: mocks.request }));

describe('Automation destinations', () => {
  const event = sampleAutomationEvent();
  const send = vi.fn();
  const destroy = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolve4.mockResolvedValue(['8.8.8.8']);
    mocks.resolve6.mockResolvedValue([]);
    mocks.request.mockImplementation((_url, _options, respond) => ({
      on: vi.fn(),
      end: (body: string) => { send(body); respond({ statusCode: 200, destroy }); },
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['Send to Zapier', 'zapier', 'https://hooks.zapier.com/hooks/catch/123456/key'],
    ['Send to Pabbly Connect', 'pabbly', 'https://connect.pabbly.com/workflow/sendwebhookdata/key'],
    ['Send to Make', 'make', 'https://hook.eu1.make.com/key'],
    ['Send to n8n', 'n8n', 'https://automation.example.com/webhook/key'],
  ] as const)('sends the same event shape for %s', async (action, destination, url) => {
    expect(destinationForAction(action)).toBe(destination);
    await deliverAutomation(destination, { AUTOMATION_WEBHOOK_URL: url, AUTOMATION_WEBHOOK_TOKEN: 'example-token' }, event);
    expect(mocks.request).toHaveBeenCalledWith(new URL(url), expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({
        'Content-Type': 'application/json',
        'Idempotency-Key': event.eventId,
        ...(destination === 'n8n' ? { Authorization: 'Bearer example-token' } : {}),
        ...(destination === 'make' ? { 'x-make-apikey': 'example-token' } : {}),
      }),
    }), expect.any(Function));
    expect(send).toHaveBeenCalledWith(JSON.stringify(event));
  });

  it('limits hosted providers to their domains and prevents a private DNS destination', async () => {
    expect(destinationSchemas.zapier.safeParse({ AUTOMATION_WEBHOOK_URL: 'https://hooks.zapier.com.example.com/hooks/catch/key' }).success).toBe(false);
    expect(destinationSchemas.n8n.safeParse({ AUTOMATION_WEBHOOK_URL: 'https://127.0.0.1/webhook/key' }).success).toBe(false);
    mocks.resolve6.mockResolvedValue(['fd00::1']);
    await expect(deliverAutomation('n8n', { AUTOMATION_WEBHOOK_URL: 'https://automation.example.com/webhook/key' }, event)).rejects.toThrow('public address');
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('reports an uncertain webhook response for review', async () => {
    mocks.request.mockImplementation((_url, _options, respond) => ({
      on: vi.fn(),
      end: () => respond({ statusCode: 503, destroy }),
    }));
    await expect(deliverAutomation('make', { AUTOMATION_WEBHOOK_URL: 'https://hook.eu1.make.com/key' }, event)).rejects.toBeInstanceOf(DeliveryUnconfirmed);
  });

  it('appends a row to the configured Google Sheets tab with literal values', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'example-access-token' }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    const sheetEvent = { ...event, recordTitle: '=1+1' };
    await deliverAutomation('google-sheets', {
      SHEETS_CLIENT_EMAIL: 'automation@example.iam.gserviceaccount.com',
      SHEETS_PRIVATE_KEY: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
      SHEETS_SPREADSHEET_ID: 'sample-sheet-id',
      SHEETS_TAB: 'CRM Events',
    }, sheetEvent);
    expect(fetchMock.mock.calls[0][0]).toBe('https://oauth2.googleapis.com/token');
    const [url, options] = fetchMock.mock.calls[1];
    expect(decodeURIComponent(url)).toContain("'CRM Events'!A:J:append?valueInputOption=RAW");
    expect(options.headers.Authorization).toBe('Bearer example-access-token');
    expect(JSON.parse(options.body).values).toEqual([Object.values(sheetEvent)]);
  });
});
