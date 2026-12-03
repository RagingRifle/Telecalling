import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Mail } from 'lucide-react'
import { request } from './api'
import { Status } from './ui'
import { ProviderAppSetup } from './ProviderAppSetup'

type Provider = 'gmail' | 'outlook'
type Connection = { providers: { provider: Provider; configured: boolean; needsReconnect: boolean; redirectUri: string }[]; connection: { provider: Provider; email: string } | null }
const labels = { gmail: 'Gmail', outlook: 'Microsoft 365' }
const endpoint = '/api/email-connection'
const returnUrl = '/?integration=email#settings'
const message = (cause: unknown) => cause instanceof Error ? cause.message : 'Could not finish the email connection.'

export function MailboxConnection({ token, onNotice }: { token: string; onNotice: (message: string) => void }) {
  const cache = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [setup, setSetup] = useState<Provider>()
  const queryKey = ['email-connection', token]
  const status = useQuery({ queryKey, queryFn: () => request<Connection>(endpoint, token), enabled: Boolean(token) })

  async function connect(provider: Provider) {
    setBusy(true)
    setError('')
    try {
      const { url } = await request<{ url: string }>(`${endpoint}/${provider}/connect`, token, { method: 'POST' })
      window.location.assign(url)
    } catch (cause) { setError(message(cause)); setBusy(false) }
  }

  async function disconnect() {
    setBusy(true)
    setError('')
    try {
      await request(endpoint, token, { method: 'DELETE' })
      await cache.invalidateQueries({ queryKey })
      onNotice('Mailbox disconnected. Your manual email settings are available again.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  return <section className="glass-card settings-card">
    <div className="integration-heading"><span className="section-icon mint"><Mail size={21} /></span><div><h2>Connect a mailbox</h2><p>Sign in with your email provider and allow the CRM to send from that address.</p></div></div>
    {!token && <p>Sign in as an administrator to connect an email account.</p>}
    {token && status.isPending && <p role="status">Loading email connections…</p>}
    {status.isError && <p role="alert" className="inline-error">{status.error.message} <button type="button" className="text-button" onClick={() => void status.refetch()}>Retry</button></p>}
    {status.data?.connection && <div className="connection-current"><span><b>{status.data.connection.email}</b> · {labels[status.data.connection.provider]}</span>
      <Status value={status.data.providers.some(item => item.needsReconnect) ? 'Reconnect required' : 'Connected'} />
      <button type="button" className="button secondary" disabled={busy} onClick={() => void disconnect()}>Disconnect mailbox</button>
    </div>}
    {status.data?.providers.map(item => <div key={item.provider} className="connection-option">
      <button type="button" className="button primary" disabled={busy} onClick={() => item.configured ? void connect(item.provider) : setSetup(item.provider)}>
        {status.data?.connection?.provider === item.provider ? `Reconnect ${labels[item.provider]}` : `Connect ${labels[item.provider]}`}
      </button>
      {!item.configured && <Status value="One-time setup" />}
      {item.configured && <button type="button" className="text-button" disabled={busy} onClick={() => setSetup(item.provider)}>Manage {labels[item.provider]} app</button>}
    </div>)}
    {setup && <ProviderAppSetup provider={setup === 'gmail' ? 'google' : 'microsoft'} token={token} onClose={() => setSetup(undefined)} onSaved={() => { setSetup(undefined); void connect(setup) }} />}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </section>
}

export function MailboxCallback({ token, provider }: { token: string; provider: Provider }) {
  const [params] = useState(() => new URLSearchParams(window.location.search))
  const [error, setError] = useState('')
  const started = useRef(false)
  const code = params.get('code')
  const state = params.get('state')
  const declined = params.has('error')
  useEffect(() => {
    if (started.current) return
    started.current = true
    window.history.replaceState(null, '', window.location.pathname)
    if (!token || !code || !state || declined) return
    void request(`${endpoint}/${provider}/complete`, token, { method: 'POST', body: JSON.stringify({ code, state }) })
      .then(() => window.location.replace(returnUrl)).catch(cause => setError(message(cause)))
  }, [code, state, declined, provider, token])
  const issue = error || (declined ? 'The email provider declined or cancelled authorization.' : !token ? 'Sign in to your CRM in this browser and start again.' : !code || !state ? 'Start the connection in Settings → Integrations → Email.' : '')
  return <main className="public-page"><section className="glass-card settings-card google-calendar-return"><h1>{labels[provider]}</h1>
    {issue ? <><p role="alert">{issue}</p><a className="button secondary" href={returnUrl}>Return to Email integrations</a></> : <p role="status">Connecting your mailbox…</p>}
  </section></main>
}
