import type { ProviderSettings } from './provider-settings.js';

export async function sendWhatsAppTemplate(settings: ProviderSettings, tenantId: string, to: string, name: string, language: string, bodyText?: string) {
  const { token, phoneId, version } = await settings.sender(tenantId);
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: to.slice(1), type: 'template', template: {
      name, language: { code: language },
      ...(bodyText ? { components: [{ type: 'body', parameters: [{ type: 'text', text: bodyText }] }] } : {}),
    } }),
  });
  if (!response.ok) throw new Error('Template delivery was not accepted');
}
