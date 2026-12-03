import type { FormEvent } from 'react'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, Cloud, CreditCard, Mail, MessageCircle, PhoneCall, Sparkles, Users, Workflow } from 'lucide-react'
import { base, request } from './api'
import { automationDestinations, automationEventColumns, sampleAutomationEvent } from './automation'
import { Status, Tabs } from './ui'
import { GoogleCalendarSettings } from './Calendar'
import { MailboxConnection } from './MailboxConnection'
import { WhatsAppConnection } from './WhatsAppConnection'
import { MetaChannelConnection } from './MetaChannelConnection'

type Providers = {
  storage: 'r2' | 'r2-incomplete' | 's3' | 'postgres'
  whatsapp: { source: 'server' | 'workspace' | null; phoneId: string; version: string; inbound: boolean }
  llm: boolean
  voice: boolean
  voiceProvider: string
  tenantId: string
  configuration: Record<Group, GroupSettings>
}
type Destination = (typeof automationDestinations)[number]
type Group = 'calling' | 'llm' | 'speech' | 'storage' | 'webhook' | 'email' | 'facebook' | 'instagram' | 'google-ads' | 'form-capture' | 'sms' | 'razorpay' | Destination['id']
type GroupSettings = { saved: boolean; values: Record<string, string>; secrets: string[] }
type Provider = 'exotel' | 'twilio' | 'smartflo'
type Field = { name: string; label: string; type?: string; options?: [string, string][]; optional?: boolean; placeholder?: string; defaultValue?: string }
const endpoint = '/api/settings/integrations'
const integrationCategories = ['Connect', 'Messaging', 'Email', 'Lead sources', 'Calendar', 'Payments', 'Automations', 'Other providers'] as const
export type IntegrationCategory = (typeof integrationCategories)[number]

const callFields: Record<Provider, Field[]> = {
  exotel: [
    { name: 'EXOTEL_ACCOUNT_SID', label: 'Account SID' }, { name: 'EXOTEL_REGION', label: 'Region', options: [['in', 'India'], ['sg', 'Singapore']] },
    { name: 'EXOTEL_API_KEY', label: 'API key', type: 'password' }, { name: 'EXOTEL_API_TOKEN', label: 'API token', type: 'password' },
    { name: 'EXOTEL_AGENT_PHONE', label: 'Agent phone', type: 'tel' }, { name: 'EXOTEL_CALLER_ID', label: 'Caller ID' },
    { name: 'EXOTEL_STATUS_CALLBACK_URL', label: 'Status callback URL', type: 'url', optional: true }, { name: 'EXOTEL_RECORD_CALLS', label: 'Provider recording', options: [['false', 'Off'], ['true', 'On']] },
  ],
  twilio: [
    { name: 'TWILIO_ACCOUNT_SID', label: 'Account SID' }, { name: 'TWILIO_AUTH_TOKEN', label: 'Auth token', type: 'password' },
    { name: 'TWILIO_PHONE_NUMBER', label: 'Twilio phone number', type: 'tel', placeholder: '+12025550123' },
  ],
  smartflo: [
    { name: 'SMARTFLO_TOKEN', label: 'Smartflo access token', type: 'password' }, { name: 'SMARTFLO_AGENT_NUMBER', label: 'Agent number' },
    { name: 'SMARTFLO_CALLER_ID', label: 'Caller ID', optional: true }, { name: 'SMARTFLO_SUPPORT_API_KEY', label: 'Voice Bot API key', type: 'password', optional: true },
    { name: 'SMARTFLO_VOICE_URL', label: 'Public WSS origin', placeholder: 'wss://crm.example.com', optional: true },
    { name: 'SMARTFLO_VOICE_SECRET', label: 'Voice Bot webhook secret', type: 'password', optional: true },
  ],
}
const llmFields: Field[] = [
  { name: 'AI_API_URL', label: 'Chat Completions URL', type: 'url', placeholder: 'https://api.openai.com/v1/chat/completions' },
  { name: 'AI_MODEL', label: 'Model ID', placeholder: 'Enter the model ID from your provider' },
  { name: 'AI_API_KEY', label: 'API key', type: 'password', optional: true },
]
const speechFields: Field[] = [
  { name: 'AI_REALTIME_MODEL', label: 'Realtime model' }, { name: 'AI_REALTIME_VOICE', label: 'Text-to-speech voice', placeholder: 'marin' },
  { name: 'AI_TRANSCRIPTION_MODEL', label: 'Speech-to-text model', placeholder: 'gpt-4o-mini-transcribe' }, { name: 'AI_REALTIME_KEY', label: 'Realtime API key', type: 'password' },
]
const storageFields: Field[] = [
  { name: 'R2_ACCOUNT_ID', label: 'Cloudflare account ID' }, { name: 'R2_BUCKET', label: 'Private bucket name' },
  { name: 'R2_JURISDICTION', label: 'Bucket jurisdiction', options: [['', 'Default'], ['eu', 'European Union'], ['fedramp', 'FedRAMP']] },
  { name: 'R2_ACCESS_KEY_ID', label: 'Access key ID', type: 'password' }, { name: 'R2_SECRET_ACCESS_KEY', label: 'Secret access key', type: 'password' },
]
const webhookFields: Field[] = [{ name: 'META_APP_SECRET', label: 'Meta app secret', type: 'password' }, { name: 'META_VERIFY_TOKEN', label: 'Webhook verify token', type: 'password' }]
const graphVersion: Field = { name: 'META_GRAPH_API_VERSION', label: 'Graph API version', defaultValue: 'v27.0' }
const facebookFields: Field[] = [
  { name: 'META_PAGE_ID', label: 'Facebook Page ID' }, graphVersion,
  { name: 'META_PAGE_ACCESS_TOKEN', label: 'Page access token', type: 'password' }, ...webhookFields,
]
const instagramFields: Field[] = [
  { name: 'INSTAGRAM_ACCOUNT_ID', label: 'Instagram professional account ID' }, graphVersion,
  { name: 'INSTAGRAM_ACCESS_TOKEN', label: 'Instagram access token', type: 'password' }, ...webhookFields,
]
const googleFields: Field[] = [{ name: 'GOOGLE_ADS_WEBHOOK_KEY', label: 'Webhook key', type: 'password', placeholder: 'Enter at least 16 characters' }]
const formFields: Field[] = [{ name: 'FORM_CAPTURE_KEY', label: 'Form capture key', type: 'password', placeholder: 'Enter at least 16 characters' }]
const smsFields: Field[] = [
  { name: 'MSG91_AUTH_KEY', label: 'MSG91 authkey', type: 'password' },
  { name: 'MSG91_TEMPLATE_ID', label: 'SMS template ID' },
  { name: 'MSG91_VARIABLES', label: 'Template variable names', optional: true, placeholder: 'name, appointment_date' },
]
const senderField: Field = { name: 'EMAIL_FROM', label: 'Sender email', type: 'email' }
const razorpayFields: Field[] = [
  { name: 'RAZORPAY_KEY_ID', label: 'Razorpay key ID', placeholder: 'rzp_test_…' },
  { name: 'RAZORPAY_KEY_SECRET', label: 'Razorpay key secret', type: 'password' },
  { name: 'RAZORPAY_WEBHOOK_SECRET', label: 'Webhook secret', type: 'password' },
]
const smtpFields: Field[] = [
  { name: 'SMTP_HOST', label: 'SMTP host', options: ['smtp.gmail.com', 'smtp.office365.com', 'smtp.resend.com', 'smtp.mailgun.org'].map(host => [host, host]) },
  { name: 'SMTP_PORT', label: 'Port', options: [['465', '465 · TLS'], ['587', '587 · STARTTLS']] },
  { name: 'SMTP_USER', label: 'SMTP username' },
]
const smtpOAuth: Field[] = [
  { name: 'SMTP_OAUTH_CLIENT_ID', label: 'OAuth client ID' },
  { name: 'SMTP_OAUTH_CLIENT_SECRET', label: 'OAuth client secret', type: 'password' },
  { name: 'SMTP_OAUTH_REFRESH_TOKEN', label: 'OAuth refresh token', type: 'password' },
]
const webhookUrl: Field = { name: 'AUTOMATION_WEBHOOK_URL', label: 'HTTPS webhook URL', type: 'password' }
const automationFields: Record<Destination['id'], Field[]> = {
  zapier: [webhookUrl],
  pabbly: [webhookUrl],
  make: [webhookUrl, { name: 'AUTOMATION_WEBHOOK_TOKEN', label: 'Make API key', type: 'password', optional: true }],
  n8n: [webhookUrl, { name: 'AUTOMATION_WEBHOOK_TOKEN', label: 'Bearer token', type: 'password', optional: true }],
  'google-sheets': [
    { name: 'SHEETS_SPREADSHEET_ID', label: 'Spreadsheet ID' },
    { name: 'SHEETS_TAB', label: 'Tab name', placeholder: 'Sheet1' },
    { name: 'SHEETS_CLIENT_EMAIL', label: 'Service account email', type: 'email' },
    { name: 'SHEETS_PRIVATE_KEY', label: 'Service account private key', type: 'secret-textarea' },
  ],
}

function ConnectionField({ field, settings }: { field: Field; settings?: GroupSettings }) {
  const hidden = field.type === 'password' || field.type === 'secret-textarea'
  const retained = hidden && settings?.secrets.includes(field.name)
  const label = field.label + (field.optional ? ' (optional)' : '')
  if (field.type === 'secret-textarea') return <label className="full-field">{label}<textarea name={field.name} required={!retained} rows={4} spellCheck={false} autoComplete="off" placeholder={retained ? 'Leave blank to keep saved key' : 'Paste the private_key value from the service account JSON'} /></label>
  return <label>{label}{field.options
    ? <select name={field.name} defaultValue={settings?.values[field.name] ?? field.options[0][0]}>{field.options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select>
    : <input name={field.name} type={field.type || 'text'} defaultValue={hidden ? undefined : settings?.values[field.name] ?? field.defaultValue} autoComplete={hidden ? 'new-password' : 'off'} required={!field.optional && !retained} placeholder={retained ? 'Leave blank to keep saved value' : field.placeholder} />}</label>
}

function ConnectionForm({ group, settings, fields, disabled, onSave }: { group: Group; settings?: GroupSettings; fields: Field[]; disabled: boolean; onSave: (group: Group, values: Record<string, FormDataEntryValue>) => Promise<void> }) {
  const [provider, setProvider] = useState<Provider>(settings?.values.CALL_PROVIDER === 'twilio' || settings?.values.CALL_PROVIDER === 'smartflo' ? settings.values.CALL_PROVIDER : 'exotel')
  const [emailProvider, setEmailProvider] = useState(settings?.values.EMAIL_PROVIDER === 'resend' ? 'resend' : 'smtp')
  const [smtpAuth, setSmtpAuth] = useState(settings?.values.SMTP_AUTH_METHOD === 'oauth2' ? 'oauth2' : 'password')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    setBusy(true); setError('')
    try {
      await onSave(group, Object.fromEntries(new FormData(form)))
      form.reset()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save these settings')
    } finally { setBusy(false) }
  }
  return <form className="provider-form" onSubmit={event => void submit(event)}>
    <fieldset className="field-grid" disabled={disabled || busy}>
      {group === 'calling' && <label className="full-field">Calling provider<select name="CALL_PROVIDER" value={provider} onChange={event => setProvider(event.target.value as Provider)}><option value="exotel">Exotel</option><option value="twilio">Twilio</option><option value="smartflo">Smartflo</option></select></label>}
      {group === 'email' && <label>Email provider<select name="EMAIL_PROVIDER" value={emailProvider} onChange={event => setEmailProvider(event.target.value)}><option value="smtp">SMTP</option><option value="resend">Resend</option></select></label>}
      {group === 'email' && emailProvider === 'smtp' && <label>SMTP authentication<select name="SMTP_AUTH_METHOD" value={smtpAuth} onChange={event => setSmtpAuth(event.target.value)}><option value="password">Password or app password</option><option value="oauth2">OAuth 2.0</option></select></label>}
      {(group === 'calling' ? callFields[provider] : group === 'email' ? [
        senderField,
        ...(emailProvider === 'resend' ? [{ name: 'RESEND_API_KEY', label: 'Resend API key', type: 'password' }] : [
          ...smtpFields, ...(smtpAuth === 'oauth2' ? smtpOAuth : [{ name: 'SMTP_PASSWORD', label: 'SMTP password', type: 'password' }]),
        ]),
      ] : fields).map(field => <ConnectionField key={field.name} field={field} settings={settings} />)}
    </fieldset>
    {group === 'calling' && provider === 'smartflo' && <p>For live AI calls, add the Voice Bot fields, configure AI speech below, and point your Smartflo Voice Bot to <code>/integrations/voice/endpoint</code> on your public CRM API. Use the webhook secret in the <code>X-Folio-Voice-Secret</code> header.</p>}
    {error && <div className="inline-error" role="alert">{error}</div>}
    <div className="integration-actions"><button className="button primary" disabled={disabled || busy}>{busy ? 'Saving…' : 'Save settings'}</button></div>
  </form>
}

function AutomationConnection({ destination, token, ready, config, onSave }: {
  destination: Destination; token: string; ready: boolean; config?: GroupSettings;
  onSave: (group: Group, values: Record<string, FormDataEntryValue>) => Promise<void>;
}) {
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [testing, setTesting] = useState(false)
  const test = async () => {
    setError('')
    setResult('')
    if (!token) {
      const event = sampleAutomationEvent()
      setResult(JSON.stringify(destination.id === 'google-sheets' ? { values: [Object.values(event)] } : event, null, 2))
      return
    }
    setTesting(true)
    try {
      const response = await request<{ eventId: string }>(`${endpoint}/automation/${destination.id}/test`, token, { method: 'POST' })
      setResult(destination.id === 'google-sheets' ? `Sample row appended. Event ID ${response.eventId}` : `Webhook accepted the sample event. Event ID ${response.eventId}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The test event could not be sent')
    } finally { setTesting(false) }
  }
  return <div className="automation-connection">
    <div className="automation-connection-heading"><h3>{destination.name}</h3><Status value={token ? config?.saved ? 'Saved' : 'Setup required' : 'Demo preview'} /></div>
    <p>{destination.setup}</p>
    {destination.id === 'google-sheets' && <p>Use a dedicated tab. Events append to columns A–J in this order: <span className="automation-event-columns">{automationEventColumns.join(', ')}</span>.</p>}
    {token && <ConnectionForm key={JSON.stringify(config?.values)} group={destination.id} fields={automationFields[destination.id]} settings={config} disabled={!ready || testing} onSave={onSave} />}
    <button type="button" className="button secondary" onClick={() => void test()} disabled={testing || (Boolean(token) && !config?.saved)}>{testing ? 'Sending…' : token ? destination.id === 'google-sheets' ? 'Append sample row' : 'Send test event' : 'Preview test event'}</button>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {result && (token ? <p className="notice" role="status">{result}</p> : <pre className="automation-payload" aria-label="Sample automation payload">{result}</pre>)}
  </div>
}

function WebhookAddress({ path }: { path: string }) {
  return <p className="integration-endpoint">Webhook URL <code>{base.startsWith('https://') ? base : 'https://your-crm-api.example'}{path}</code></p>
}

export function ProviderSettings({ token, onNotice, initialCategory = 'Connect', onWebsite }: { token: string; onNotice: (text: string) => void; initialCategory?: IntegrationCategory; onWebsite: () => void }) {
  const cache = useQueryClient()
  const queryKey = ['provider-settings', token]
  const state = useQuery({ queryKey, queryFn: () => request<Providers>(endpoint, token), enabled: Boolean(token) })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [category, setCategory] = useState<string>(initialCategory)
  const [destinationName, setDestinationName] = useState<string>(automationDestinations[0].name)
  const destination = automationDestinations.find(item => item.name === destinationName) || automationDestinations[0]
  const providers = state.data
  const whatsapp = providers?.whatsapp
  const config = providers?.configuration
  const workspaceId = providers?.tenantId || 'YOUR_WORKSPACE_ID'
  const saveConfiguration = async (group: Group, values: Record<string, FormDataEntryValue>) => {
    const updated = await request<Providers>(endpoint + '/config/' + group, token, { method: 'PUT', body: JSON.stringify(values) })
    cache.setQueryData(queryKey, updated)
    void cache.invalidateQueries({ queryKey: ['voice-status', token] })
    void cache.invalidateQueries({ queryKey: ['ai-status', token] })
    void cache.invalidateQueries({ queryKey: ['sms-status', token] })
    onNotice('Integration settings saved')
  }
  const settingsForm = (group: Group, fields: Field[]) => <ConnectionForm key={group + JSON.stringify(config?.[group]?.values)} group={group} fields={fields} settings={config?.[group]} disabled={!token || !providers} onSave={saveConfiguration} />
  const saved = (group: Group) => <Status value={config?.[group]?.saved ? 'Saved' : 'Setup required'} />
  const facebookCard = (leadSource: boolean) => <section className="glass-card settings-card">
    <div className="integration-heading">
      <span className="section-icon mint">{leadSource ? <Users size={21} /> : <MessageCircle size={21} />}</span>
      <div><h2>{leadSource ? 'Meta Lead Ads' : 'Facebook Messenger'}</h2><p>{leadSource ? 'Capture leads from Facebook and Instagram instant forms.' : 'Receive and reply to Facebook Page messages in Chat.'}</p></div>
    </div>
    <MetaChannelConnection provider="facebook" token={token} onNotice={onNotice} leadAds={leadSource} />
    {category !== 'Connect' && <details className="integration-details"><summary>Set up Facebook manually</summary>
      <WebhookAddress path={'/integrations/meta/' + workspaceId + '/facebook'} />
      <p>Use a Page access token and enter the Facebook app’s secret and verify token. Subscribe the app and Page to <code>{leadSource ? 'leadgen' : 'messages'}</code> and grant <code>{leadSource ? 'leads_retrieval' : 'pages_messaging'}</code>. Messenger and Lead Ads share this Page connection.</p>
      {settingsForm('facebook', facebookFields)}
    </details>}
  </section>
  const instagramCard = <section className="glass-card settings-card">
    <div className="integration-heading"><span className="section-icon rose"><MessageCircle size={21} /></span><div><h2>Instagram Direct</h2><p>Receive and reply to Instagram messages in Chat.</p></div></div>
    <MetaChannelConnection provider="instagram" token={token} onNotice={onNotice} />
    {category !== 'Connect' && <details className="integration-details"><summary>Set up Instagram manually</summary>
      <WebhookAddress path={'/integrations/meta/' + workspaceId + '/instagram'} />
      <p>Use Instagram Login with a professional account and grant <code>instagram_business_manage_messages</code>. Subscribe the app and account to <code>messages</code>.</p>
      {settingsForm('instagram', instagramFields)}
    </details>}
  </section>
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const body = Object.fromEntries(new FormData(form))
    setSaving(true)
    setError('')
    try {
      const value = await request<Providers>(endpoint + '/whatsapp', token, { method: 'PUT', body: JSON.stringify(body) })
      form.reset()
      cache.setQueryData(queryKey, value)
      void cache.invalidateQueries({ queryKey: ['whatsapp-connection', token] })
      onNotice('WhatsApp settings saved')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save WhatsApp settings')
    } finally { setSaving(false) }
  }
  const whatsappCard = <section className="glass-card settings-card whatsapp-settings">
      <div className="integration-heading"><span className="section-icon mint"><MessageCircle size={22} /></span><div><h2>WhatsApp Business</h2><p>Send and receive WhatsApp messages in Chat.</p></div></div>
      {!token && <p className="notice">Sign in as a workspace admin to connect an account.</p>}
      <WhatsAppConnection token={token} onNotice={onNotice} />
      {category !== 'Connect' && <>
      <details className="integration-details"><summary>Set up WhatsApp manually</summary>
      <form className="whatsapp-form" onSubmit={event => void save(event)} key={(whatsapp?.phoneId || '') + (whatsapp?.version || '')}>
        <fieldset disabled={!token || !providers || saving} className="field-grid">
          <label>Phone Number ID<input name="phoneId" autoComplete="off" inputMode="numeric" pattern="[0-9]{5,32}" required placeholder="From Meta’s WhatsApp API Setup" defaultValue={whatsapp?.phoneId} /></label>
          <label>Graph API version<input name="version" required defaultValue={whatsapp?.version || 'v27.0'} /></label>
          <label className="full-field">{whatsapp?.source ? 'Replacement access token' : 'Access token'}<input type="password" name="token" autoComplete="new-password" required minLength={10} placeholder={whatsapp?.source ? 'Enter a new token to update this connection' : 'Paste your Meta access token'} /></label>
        </fieldset>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="integration-actions"><button className="button primary" disabled={!token || !providers || saving}>{saving ? 'Saving…' : 'Save WhatsApp settings'}</button><span>Tokens are encrypted on the server.</span></div>
      </form>
      </details>
      <details className="integration-details"><summary>Receive WhatsApp replies</summary>
        <p>Use the same verify token here and in Meta. Subscribe to <code>messages</code> using your public HTTPS API address{providers ? <> with the path <code>/integrations/meta/{providers.tenantId}</code>.</> : '.'}</p>
        {providers && base.startsWith('https://') && <p><code>{base}/integrations/meta/{providers.tenantId}</code></p>}
        {settingsForm('webhook', webhookFields)}
        <Status value={whatsapp?.inbound ? 'Webhook settings present' : 'Webhook setup required'} />
      </details>
      </>}
    </section>
  return <div className="integrations-layout">
    {token && state.isPending && <p className="notice" role="status">Loading provider settings…</p>}
    {state.isError && <p className="notice" role="alert">Provider settings could not be loaded. <button className="text-button" onClick={() => void state.refetch()}>Retry</button></p>}
    <Tabs items={[...integrationCategories]} selected={category} onChange={setCategory} label="Integration categories" />
    {category === 'Connect' && <div className="integration-grid">
      {whatsappCard}
      <MailboxConnection token={token} onNotice={onNotice} />
      <GoogleCalendarSettings token={token} onNotice={onNotice} />
      {facebookCard(false)}
      {instagramCard}
    </div>}
    {category === 'Calendar' && <GoogleCalendarSettings token={token} onNotice={onNotice} />}
    {category === 'Email' && <div className="integration-grid">
      <MailboxConnection token={token} onNotice={onNotice} />
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon mint"><Mail size={21} /></span><div><h2>SMTP and Resend</h2><p>These settings apply when there is no linked mailbox.</p></div><Status value={config?.email?.saved ? 'Saved' : 'Server defaults'} /></div>
        <details className="integration-details"><summary>Set up email manually</summary>{settingsForm('email', [])}</details>
      </section>
    </div>}
    {category === 'Payments' && <section className="glass-card settings-card">
      <div className="integration-heading"><span className="section-icon mint"><CreditCard size={21} /></span><div><h2>Razorpay</h2><p>Collect the outstanding balance on issued INR invoices.</p></div>{saved('razorpay')}</div>
      <WebhookAddress path={'/integrations/razorpay/' + workspaceId} />
      <p>In Razorpay, subscribe this URL to <code>payment_link.paid</code>, <code>payment_link.cancelled</code>, <code>payment_link.expired</code> and <code>refund.processed</code> with the same webhook secret. Use a test key for a test workspace.</p>
      {settingsForm('razorpay', razorpayFields)}
    </section>}
    {category === 'Automations' && <section className="glass-card settings-card automation-connections">
      <div className="integration-heading"><span className="section-icon violet"><Workflow size={21} /></span><div><h2>Automation destinations</h2><p>Connect an app here, then select it as an action in Automations.</p></div></div>
      <Tabs items={automationDestinations.map(item => item.name)} selected={destination.name} onChange={setDestinationName} label="Automation destinations" />
      <AutomationConnection key={destination.id} destination={destination} token={token} ready={Boolean(providers)} config={config?.[destination.id]} onSave={saveConfiguration} />
    </section>}
    {category === 'Messaging' && <>
    {whatsappCard}
    <div className="integration-grid">
      {facebookCard(false)}
      {instagramCard}
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon violet"><MessageCircle size={21} /></span><div><h2>MSG91 SMS</h2><p>Send SMS from Chat using an approved template.</p></div>{saved('sms')}</div>
        <p>Paste the template ID from MSG91 and enter its case-sensitive variable names separated by commas.</p>
        {settingsForm('sms', smsFields)}
      </section>
    </div>
    </>}
    {category === 'Lead sources' && <div className="integration-grid">
      {facebookCard(true)}
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon lemon"><Users size={21} /></span><div><h2>Google Ads lead forms</h2><p>Import submissions from Google Ads lead form assets.</p></div>{saved('google-ads')}</div>
        <WebhookAddress path={'/integrations/leads/google-ads/' + workspaceId} />
        <p>Save a key here, then enter the same key and this webhook URL in the lead form asset. Use Send test data in Google Ads to validate the connection.</p>
        {settingsForm('google-ads', googleFields)}
      </section>
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon mint"><Users size={21} /></span><div><h2>External forms</h2><p>Capture submissions from a form service or your own website.</p></div>{saved('form-capture')}</div>
        <WebhookAddress path={'/integrations/leads/forms/' + workspaceId} />
        <p>Send a JSON POST from your form service with the capture key in the <code>Authorization: Bearer</code> header.</p>
        <details className="integration-details"><summary>View example submission</summary>
          <pre className="automation-payload">{JSON.stringify({ id: 'submission-123', formId: 'admissions', name: 'Sample applicant', email: 'applicant@example.com', phone: '+919876543210', country: 'Canada', course: 'Business', consent: false }, null, 2)}</pre>
          <p>Use the same submission ID for retries. Add <code>"test": true</code> to validate the webhook without creating a lead.</p>
        </details>
        {settingsForm('form-capture', formFields)}
      </section>
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon violet"><Users size={21} /></span><div><h2>CRM website form</h2><p>Your published CRM website sends enquiries directly to Leads.</p></div></div>
        <button className="button secondary" onClick={onWebsite}>Open website settings</button>
      </section>
    </div>}
    {category === 'Other providers' && <div className="integration-grid">
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon lemon"><PhoneCall size={21} /></span><div><h2>Calling</h2><p>Switch the provider used by manual calls and the call queue.</p></div><Status value={config?.calling?.saved ? 'Saved' : 'Server defaults'} /></div>
        {settingsForm('calling', [])}
      </section>
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon lemon"><AudioLines size={21} /></span><div><h2>AI speech</h2><p>Choose the model, speaking voice, and transcription model for live Smartflo calls.</p></div><Status value={providers?.voice ? 'Configured' : 'Setup required'} /></div>
        {settingsForm('speech', speechFields)}
      </section>
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon violet"><Sparkles size={21} /></span><div><h2>Language model</h2><p>Configure the model used for drafts and call summaries.</p></div><Status value={providers?.llm ? 'Configured' : 'Setup required'} /></div>
        {settingsForm('llm', llmFields)}
      </section>
      <section className="glass-card settings-card">
        <div className="integration-heading"><span className="section-icon lemon"><Cloud size={21} /></span><div><h2>Cloudflare R2</h2><p>Choose the private bucket used for new document uploads.</p></div><Status value={providers?.storage === 'r2' ? 'Configured' : 'Setup required'} /></div>
        {settingsForm('storage', storageFields)}
      </section>
    </div>}
  </div>
}
