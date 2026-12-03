import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Status } from './ui'
import { ProviderAppSetup } from './ProviderAppSetup'

type Provider = 'facebook' | 'instagram'
type Link = { id: string; label: string; subscribed: boolean; leads: boolean; expires?: string }
type Configuration = { provider: Provider; configured: boolean; redirectUri: string; callback: string; canSubscribe: boolean; needsReconnect: boolean; account: Link | null }
type Selection = { connected: false; ticket: string; pages: { id: string; label: string }[] }
type Completion = Selection | { connected: true; account: Link | null }
const api = '/api/meta-channel-connections'
const names = { facebook: 'Facebook', instagram: 'Instagram' }
const hosts = { facebook: 'https://www.facebook.com', instagram: 'https://www.instagram.com' }
const returnUrl = '/?integration=messaging#settings'
const message = (cause: unknown) => cause instanceof Error ? cause.message : 'The connection could not be completed.'
const json = (body: object) => ({ method: 'POST', body: JSON.stringify(body) })

export function MetaChannelConnection({ provider, token, onNotice, leadAds = false }: { provider: Provider; token: string; onNotice: (text: string) => void; leadAds?: boolean }) {
  const cache = useQueryClient()
  const key = ['meta-channel-connections', token]
  const status = useQuery({ queryKey: key, queryFn: () => request<Configuration[]>(api, token), enabled: Boolean(token) })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [setup, setSetup] = useState(false)
  const details = status.data?.find(option => option.provider === provider)
  if (!token) return null
  const action = async (mode: 'connect' | 'disconnect' | 'subscribe') => {
    if (mode === 'disconnect' && !window.confirm(`Disconnect this ${names[provider]} account from the workspace?`)) return
    setBusy(true); setError('')
    try {
      const endpoint = `${api}/${provider}`
      if (mode === 'connect') {
        const { url } = await request<{ url: string }>(`${endpoint}/connect`, token, { method: 'POST' })
        const destination = new URL(url)
        if (destination.origin !== hosts[provider]) throw new Error('The sign-in address is invalid.')
        location.assign(destination.href)
        return
      }
      await request(mode === 'disconnect' ? endpoint : `${endpoint}/subscribe`, token, { method: mode === 'disconnect' ? 'DELETE' : 'POST' })
      await cache.invalidateQueries({ queryKey: key })
      onNotice(mode === 'disconnect' ? `${names[provider]} disconnected.` : 'Incoming messages enabled.')
    } catch (cause) { setError(message(cause)) }
    setBusy(false)
  }
  const account = details?.account
  return <div className="connection-option">
    {status.isPending && <p role="status">Checking {names[provider]} setup…</p>}
    {status.isError && <p className="inline-error" role="alert">{status.error.message} <button type="button" className="text-button" onClick={() => void status.refetch()}>Retry</button></p>}
    {account && <div className="connection-current"><b>{account.label}</b><Status value={details.needsReconnect ? 'Reconnect soon' : 'Connected'} />
      {account.subscribed && <Status value="Incoming messages enabled" />}{account.leads && account.subscribed && <Status value="Lead Ads enabled" />}</div>}
    {account && leadAds && !account.leads && <p>Reconnect the Page and grant lead access to receive Instant Form submissions.</p>}
    {provider === 'instagram' && !account && <p>Sign in with a professional Instagram account.</p>}
    {!account && details && <Status value={details.configured ? 'Ready to connect' : 'One-time setup'} />}
    {details && <div className="integration-actions">
      <button type="button" className="button primary" disabled={busy} onClick={() => details.configured ? void action('connect') : setSetup(true)}>{account ? `Reconnect ${names[provider]}` : provider === 'facebook' ? 'Log in with Facebook' : 'Connect Instagram'}</button>
      {account && <button type="button" className="button secondary" disabled={busy} onClick={() => void action('disconnect')}>Disconnect</button>}
      {details.configured && <button type="button" className="text-button" disabled={busy} onClick={() => setSetup(true)}>Manage {names[provider]} app</button>}
    </div>}
    {account && !account.subscribed && (details?.canSubscribe
      ? <button type="button" className="button secondary" disabled={busy} onClick={() => void action('subscribe')}>Enable incoming messages</button>
      : <p>Configure the app’s public webhook to receive messages.</p>)}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {setup && <ProviderAppSetup provider={provider} token={token} onClose={() => setSetup(false)} onSaved={() => { setSetup(false); void action('connect') }} />}
  </div>
}

export function MetaChannelCallback({ provider, token }: { provider: Provider; token: string }) {
  const [params] = useState(() => new URLSearchParams(location.search))
  const [selection, setSelection] = useState<Selection>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const started = useRef(false)
  const state = params.get('state')
  const code = params.get('code')
  useEffect(() => {
    if (started.current) return
    started.current = true
    history.replaceState(null, '', location.pathname)
    if (!code || !state || !token) return
    void request<Completion>(`${api}/${provider}/complete`, token, json({ code, state })).then(result => {
      if (result.connected) location.replace(returnUrl)
      else setSelection(result)
    }).catch(cause => setError(message(cause)))
  }, [code, provider, state, token])

  const select = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selection || busy) return
    const pageId = new FormData(event.currentTarget).get('pageId')
    setBusy(true); setError('')
    try {
      await request(`${api}/facebook/select`, token, json({ pageId, ticket: selection.ticket }))
      location.replace(returnUrl)
    } catch (cause) { setError(message(cause)); setBusy(false) }
  }
  const problem = error || (params.has('error') ? `${names[provider]} authorization was declined.` : !code || !state || !token ? 'Start the connection from Integrations after signing in as an administrator.' : '')
  return <main className="public-page"><section className="glass-card settings-card login-panel">
    <h1>{names[provider]} connection</h1>
    {selection ? <form className="settings-card" onSubmit={select}>
      <label>Facebook Page<select name="pageId" required defaultValue=""><option value="" disabled>Choose a Page</option>{selection.pages.map(page => <option key={page.id} value={page.id}>{page.label}</option>)}</select></label>
      <button className="button primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect Page'}</button>
    </form> : !problem && <p role="status">Connecting your account…</p>}
    {problem && <p className="inline-error" role="alert">{problem}</p>}
    {(selection || problem) && <a className="button secondary" href={returnUrl}>Return to Integrations</a>}
  </section></main>
}
