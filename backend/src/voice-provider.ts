import { BadGatewayException, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { RuntimeConfig } from './integration-config.js';

export const phonePattern = /^\+[1-9]\d{7,14}$/;
export const voiceProvider = (config: RuntimeConfig) => (config.CALL_PROVIDER || 'exotel').toLowerCase();
type CallInput = { to: string; id?: string; message?: string; aiVoice?: boolean };
export const aiVoiceAvailable = (config: RuntimeConfig) => voiceProvider(config) === 'smartflo' && Boolean(config.SMARTFLO_SUPPORT_API_KEY && config.SMARTFLO_TOKEN && config.SMARTFLO_VOICE_URL?.startsWith('wss://') && (config.SMARTFLO_VOICE_SECRET?.length || 0) >= 32 && config.AI_REALTIME_KEY && config.AI_REALTIME_MODEL);

export async function placeCall(input: CallInput, config: RuntimeConfig): Promise<{ provider: string; reference: string }> {
  const provider = voiceProvider(config);
  let url: string;
  let body: URLSearchParams | string;
  let authorization: string;
  if (provider === 'smartflo') {
    const { SMARTFLO_TOKEN: token, SMARTFLO_AGENT_NUMBER: agent, SMARTFLO_CALLER_ID: caller } = config;
    if (!token || input.aiVoice && !aiVoiceAvailable(config) || !input.aiVoice && !agent) throw new ServiceUnavailableException('Configure Smartflo in Settings → Integrations');
    const destination = input.to.startsWith('+91') && input.to.length === 13 ? input.to.slice(3) : input.to.slice(1);
    if (destination.length < 10 || destination.length > (input.aiVoice ? 12 : 13)) throw new BadRequestException('The destination is outside Smartflo’s supported number length');
    url = `https://api-smartflo.tatateleservices.com/v1/${input.aiVoice ? 'click_to_call_support' : 'click_to_call'}`;
    authorization = `Bearer ${token}`;
    body = JSON.stringify({ ...(input.aiVoice ? { api_key: config.SMARTFLO_SUPPORT_API_KEY, customer_number: destination, call_timeout: 300 } : { agent_number: agent, destination_number: destination }), ...(caller ? { caller_id: caller } : {}), async: 1, ...(input.id ? { custom_identifier: { folioCallId: input.id } } : {}) });
  } else if (provider === 'exotel') {
    const { EXOTEL_ACCOUNT_SID: sid, EXOTEL_API_KEY: key, EXOTEL_API_TOKEN: token, EXOTEL_AGENT_PHONE: agent, EXOTEL_CALLER_ID: caller } = config;
    if (!sid || !key || !token || !agent || !caller) throw new ServiceUnavailableException('Configure Exotel in Settings → Integrations');
    const host = config.EXOTEL_REGION?.toLowerCase() === 'sg' ? 'api.exotel.com' : 'api.in.exotel.com';
    url = `https://${host}/v1/Accounts/${encodeURIComponent(sid)}/Calls/connect`;
    authorization = `Basic ${Buffer.from(`${key}:${token}`).toString('base64')}`;
    body = new URLSearchParams({ From: agent, To: input.to, CallerId: caller, CallType: 'trans', Record: config.EXOTEL_RECORD_CALLS === 'true' ? 'true' : 'false' });
    if (config.EXOTEL_STATUS_CALLBACK_URL) body.set('StatusCallback', config.EXOTEL_STATUS_CALLBACK_URL);
  } else if (provider === 'twilio') {
    const { TWILIO_ACCOUNT_SID: sid, TWILIO_AUTH_TOKEN: token, TWILIO_PHONE_NUMBER: from } = config;
    if (!sid || !token || !from) throw new ServiceUnavailableException('Configure Twilio in Settings → Integrations');
    const spoken = (input.message || 'Hello. This is a call from your admissions counsellor.').replace(/[<>&'"]/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[char]!);
    url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`;
    authorization = `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`;
    body = new URLSearchParams({ To: input.to, From: from, Twiml: `<Response><Say>${spoken}</Say></Response>` });
  } else throw new ServiceUnavailableException('Choose smartflo, exotel, or twilio as the call provider');

  const response = await fetch(url, { method: 'POST', body, headers: { Authorization: authorization, 'Content-Type': typeof body === 'string' ? 'application/json' : 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(12_000) });
  const result = await response.json().catch(() => null);
  if (response.status >= 500 || !result) throw new Error('Call acceptance could not be determined');
  if (!response.ok || result?.success === false) throw new BadGatewayException('Voice provider rejected the call request');
  const reference = result.ref_id || result.sid || result.Call?.Sid;
  if (typeof reference !== 'string' || !reference) throw new Error('Voice provider returned no call reference');
  return { provider, reference };
}
