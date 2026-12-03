import { useId, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Dialog } from './ui'

type Provider = 'google' | 'microsoft' | 'whatsapp' | 'facebook' | 'instagram'
type AppDetails = { clientId: string; configId: string; hasSecret: boolean; urls: string[]; callback: string; verifyToken: string }
const setup = {
  google: { name: 'Google', console: 'https://console.cloud.google.com/apis/credentials', guide: 'https://developers.google.com/identity/protocols/oauth2/web-server',
    instruction: 'Create a Web application OAuth client. Enable the Gmail API, the Google Calendar API, or both, and add the matching redirect URLs below.' },
  microsoft: { name: 'Microsoft 365', console: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade', guide: 'https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app',
    instruction: 'Register a multitenant Web app. Add the redirect below and allow delegated Microsoft Graph User.Read and Mail.Send permissions.' },
  whatsapp: { name: 'WhatsApp Business', console: 'https://developers.facebook.com/apps/', guide: 'https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/implementation',
    instruction: 'Use a Meta app with WhatsApp Embedded Signup. Add your HTTPS CRM domain to the allowed domains and create a WhatsApp Embedded Signup configuration.' },
  facebook: { name: 'Facebook', console: 'https://developers.facebook.com/apps/', guide: 'https://developers.facebook.com/documentation/business-messaging/messenger-platform/get-started',
    instruction: 'Create a Facebook Login for Business configuration for a user access token. Allow Page list, metadata and messaging access. Include leads_retrieval for Lead Ads.' },
  instagram: { name: 'Instagram', console: 'https://developers.facebook.com/apps/', guide: 'https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login',
    instruction: 'Set up Business Login for Instagram on a professional account. Add the redirect below and enable professional account and messaging access.' },
}

function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  const id = useId()
  return <div><label htmlFor={id}>{label}</label><div className="integration-actions">
    <input id={id} readOnly value={value} onFocus={event => event.currentTarget.select()} />
    <button type="button" className="button secondary" aria-label={`Copy ${label}`} onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true)).catch(() => setCopied(false))}>{copied ? 'Copied' : 'Copy'}</button>
  </div></div>
}

export function ProviderAppSetup({ provider, token, onClose, onSaved, secureOnly = false }: {
  provider: Provider; token: string; onClose: () => void; onSaved: () => void; secureOnly?: boolean
}) {
  const cache = useQueryClient()
  const endpoint = `/api/settings/integration-apps/${provider}`
  const key = ['integration-app', provider, token]
  const settings = useQuery({ queryKey: key, queryFn: () => request<AppDetails>(endpoint, token), enabled: Boolean(token) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const details = setup[provider]
  const needsConfigId = provider === 'facebook' || provider === 'whatsapp'
  const needsHttps = provider === 'whatsapp' && location.protocol !== 'https:'
  const secureOrigin = needsHttps ? settings.data?.urls.find(url => url.startsWith('https://')) : undefined
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const fields = new FormData(event.currentTarget)
    setBusy(true); setError('')
    try {
      const data = await request<AppDetails>(endpoint, token, { method: 'PUT', body: JSON.stringify(Object.fromEntries([...fields].filter(([, value]) => value !== ''))) })
      cache.setQueryData(key, data)
      for (const queryKey of ['whatsapp-connection', 'email-connection', 'google-calendar', 'meta-channel-connections']) {
        void cache.invalidateQueries({ queryKey: [queryKey, token] })
      }
      onSaved()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the provider app.') }
    finally { setBusy(false) }
  }
  return <Dialog title={secureOnly ? 'Open WhatsApp setup over HTTPS' : `Set up ${details.name} sign-in`} description={secureOnly ? undefined : 'Register the provider app once for this workspace.'} onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={save}>
      <div className="dialog-body dashboard-stack">
        {needsHttps && <p>Meta Embedded Signup requires an HTTPS CRM address with a valid certificate. Your current address uses HTTP.</p>}
        {secureOrigin && <a className="button primary" href={new URL('/?integration=connect#settings', secureOrigin).href}>Open secure CRM</a>}
        <div className="integration-actions">
          <a className="button secondary" href={details.console} target="_blank" rel="noreferrer">Open {provider === 'microsoft' ? 'Microsoft Entra' : provider === 'google' ? 'Google Cloud' : 'Meta for Developers'}</a>
          <a href={details.guide} target="_blank" rel="noreferrer">Provider instructions</a>
        </div>
        {!secureOnly && <>
          <p>{details.instruction}</p>
          {settings.data?.urls.map(url => <CopyValue key={url} label={provider === 'whatsapp' ? 'CRM origin' : `Redirect URL${provider === 'google' ? url.endsWith('/gmail') ? ' for Gmail' : ' for Calendar' : ''}`} value={url} />)}
          {settings.data?.callback && <details className="integration-details"><summary>Set up incoming events</summary>
            <CopyValue label="Webhook callback URL" value={settings.data.callback} />
            <CopyValue label="Webhook verify token" value={settings.data.verifyToken} />
            <p>Subscribe to messages in the Meta app dashboard. Add leadgen for Facebook Lead Ads.</p>
          </details>}
          {settings.isError && <p role="alert" className="inline-error">{settings.error.message} <button type="button" className="text-button" onClick={() => void settings.refetch()}>Retry</button></p>}
          {settings.isPending && <p role="status">Loading setup…</p>}
          {settings.data && <fieldset className="field-grid" disabled={busy}>
            <label>{provider === 'google' || provider === 'microsoft' ? 'Application client ID' : 'Meta app ID'}<input name="clientId" required autoComplete="off" defaultValue={settings.data.clientId} maxLength={300} /></label>
            <label>Application secret<input name="clientSecret" type="password" required={!settings.data.hasSecret} autoComplete="new-password" placeholder={settings.data.hasSecret ? 'Leave blank to keep the saved secret' : undefined} maxLength={2048} /></label>
            {needsConfigId && <label>Meta configuration ID<input name="configId" inputMode="numeric" pattern="[0-9]{5,32}" required defaultValue={settings.data.configId} /></label>}
            {provider === 'instagram' && <label>Webhook signing secret (if different)<input name="webhookSecret" type="password" autoComplete="new-password" maxLength={2048} /></label>}
          </fieldset>}
          {error && <p role="alert" className="inline-error">{error}</p>}
        </>}
      </div>
      <footer className="dialog-footer"><button className="button secondary" type="button" disabled={busy} onClick={onClose}>{secureOnly ? 'Close' : 'Cancel'}</button>
        {!secureOnly && <button className="button primary" disabled={busy || !settings.data}>{busy ? 'Saving…' : provider === 'whatsapp' ? 'Save app' : 'Save and continue to sign-in'}</button>}
      </footer>
    </form>
  </Dialog>
}
