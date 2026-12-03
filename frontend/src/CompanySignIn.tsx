import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Brand, Dialog } from './ui'

const settingsPath = '/api/settings/company-sign-in'
const accountPath = '/api/account/company-sign-in'
const publicPath = '/auth/company'
const storageKey = 'company-sign-in-attempt'
const securityUrl = '/?account=security#settings'
const providerLabel = { google: 'Google Workspace', microsoft: 'Microsoft Entra' }
type Provider = keyof typeof providerLabel
type Account = { enabled: boolean; linked: boolean; provider?: Provider }
type Settings = { enabled: boolean; slug?: string; provider?: Provider; organization?: string; clientId?: string; version: string | null; hasSecret: boolean; redirectUri: string }
type Completion = { linked?: boolean; requiresCode?: boolean; token?: string }
type Attempt = { proof: string; mode: 'link' | 'login' }
const json = (data: unknown, method = 'POST') => ({ method, body: JSON.stringify(data) })
const message = (error: unknown) => error instanceof Error ? error.message : 'Company sign-in could not be completed'

async function start(mode: Attempt['mode'], values: Record<string, unknown>, token = '') {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const proof = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const { url } = await request<{ url: string }>(`${mode === 'link' ? accountPath : publicPath}/begin`, token, json({ ...values, proof }))
  const destination = new URL(url)
  if (!['https://accounts.google.com', 'https://login.microsoftonline.com'].includes(destination.origin)) throw new Error('The company sign-in address is invalid')
  sessionStorage.setItem(storageKey, JSON.stringify({ proof, mode }))
  location.assign(destination.href)
}

export function CompanyLogin() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const slug = new FormData(event.currentTarget).get('slug')
    setBusy(true); setError('')
    try { await start('login', { slug }) }
    catch (cause) { setError(message(cause)); setBusy(false) }
  }
  return <form onSubmit={submit}>
    <label>Workspace code<input name="slug" autoComplete="organization" minLength={3} maxLength={48} required /></label>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <button className="button primary" disabled={busy}>{busy ? 'Opening provider…' : 'Continue to company sign-in'}</button>
  </form>
}

export function CompanySignInSettings({ token }: { token: string }) {
  const cache = useQueryClient()
  const key = ['company-sign-in-settings', token]
  const query = useQuery({ queryKey: key, queryFn: () => request<Settings>(settingsPath, token), enabled: !!token })
  const [provider, setProvider] = useState<Provider>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = provider ?? query.data?.provider ?? 'google'
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!query.data || busy) return
    const form = new FormData(event.currentTarget)
    setBusy(true); setError(''); setNotice('')
    try {
      const saved = await request<Settings>(settingsPath, token, json({ enabled: form.has('enabled'), slug: form.get('slug'), provider: selected,
        organization: form.get('organization'), clientId: form.get('clientId'), clientSecret: form.get('clientSecret') || undefined, version: query.data.version }, 'PUT'))
      cache.setQueryData(key, saved)
      void cache.invalidateQueries({ queryKey: ['company-sign-in-account', token] })
      setProvider(undefined); setNotice('Company sign-in settings saved.')
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }
  return <form className="glass-card settings-card" key={query.data?.version ?? 'new'} onSubmit={submit}>
    <h2>Workspace company sign-in</h2>
    {query.isError && <p className="inline-error" role="alert">{query.error.message}</p>}
    {!query.data && !query.isError && <p>{token ? 'Loading company sign-in…' : 'Sign in as an administrator to configure a provider.'}</p>}
    {query.data && <>
      <p>Register this callback as a web redirect URI in your provider app. Give staff the workspace code after they link their accounts.</p>
      <label>Callback URL<input value={query.data.redirectUri || 'Callback URL unavailable'} readOnly /></label>
      <div className="field-grid">
        <label>Workspace code<input name="slug" defaultValue={query.data.slug} placeholder="your-workspace" minLength={3} maxLength={48} required /></label>
        <label>Identity provider<select value={selected} onChange={event => setProvider(event.target.value as Provider)}><option value="google">Google Workspace</option><option value="microsoft">Microsoft Entra</option></select></label>
        <label key={selected}>{selected === 'google' ? 'Google Workspace domain' : 'Entra directory tenant ID'}<input name="organization" maxLength={253} defaultValue={selected === query.data.provider ? query.data.organization : ''} required /></label>
        <label key={`client-${selected}`}>Client ID<input name="clientId" defaultValue={selected === query.data.provider ? query.data.clientId : ''} required maxLength={500} /></label>
        <label className="full-field">Client secret<input name="clientSecret" type="password" autoComplete="new-password" maxLength={1024} placeholder={query.data.hasSecret ? 'Leave blank to keep the saved secret' : 'Enter the secret from your provider app'} /></label>
      </div>
      <label className="check-field"><input type="checkbox" name="enabled" defaultChecked={query.data.enabled} /> Enable company sign-in</label>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save company sign-in'}</button>
    </>}
  </form>
}

export function CompanySignInAccount({ token }: { token: string }) {
  const cache = useQueryClient()
  const key = ['company-sign-in-account', token]
  const query = useQuery({ queryKey: key, queryFn: () => request<Account>(accountPath, token), enabled: !!token })
  const [mode, setMode] = useState<'link' | 'unlink'>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const account = query.data
  if (query.isError) return <section className="glass-card settings-card"><h2>Company account</h2><p className="inline-error" role="alert">{query.error.message}</p></section>
  if (!account?.provider || (!account.enabled && !account.linked)) return null
  const provider = providerLabel[account.provider]
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const password = new FormData(event.currentTarget).get('password')
    setBusy(true); setError('')
    try {
      if (mode === 'link') { await start('link', { password }, token); return }
      await request(`${accountPath}/unlink`, token, json({ password }))
      cache.setQueryData(key, { ...account, linked: false }); setMode(undefined)
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }
  return <section className="glass-card settings-card">
    <h2>Company account</h2>
    <p>{account.linked ? `${provider} is linked to your CRM account.` : `Link your ${provider} account to use company sign-in.`}</p>
    {account.linked && !account.enabled && <p>Company sign-in is currently disabled for this workspace.</p>}
    <button type="button" className="button secondary" onClick={() => { setError(''); setMode(account.linked ? 'unlink' : 'link') }}>{account.linked ? 'Unlink company account' : `Link ${provider}`}</button>
    {mode && <Dialog title={mode === 'link' ? `Link ${provider}` : 'Unlink company account'} onClose={() => { if (!busy) setMode(undefined) }}>
      <form onSubmit={submit}>
        <div className="dialog-body"><label>Current CRM password<input name="password" type="password" autoComplete="current-password" maxLength={256} required /></label>{error && <p className="inline-error" role="alert">{error}</p>}</div>
        <footer className="dialog-footer"><button type="button" className="button secondary" disabled={busy} onClick={() => setMode(undefined)}>Cancel</button><button className="button primary" disabled={busy}>{busy ? 'Working…' : mode === 'link' ? 'Continue to provider' : 'Unlink account'}</button></footer>
      </form>
    </Dialog>}
  </section>
}

function readAttempt(): Attempt | null {
  try {
    const attempt = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
    return attempt?.proof && ['link', 'login'].includes(attempt.mode) ? attempt : null
  } catch { return null }
}

export function CompanySignInCallback({ token }: { token: string }) {
  const [attempt] = useState(readAttempt)
  const [query] = useState(() => new URLSearchParams(location.search))
  const state = query.get('state')
  const authorizationCode = query.get('code')
  const [error, setError] = useState('')
  const [requiresCode, setRequiresCode] = useState(false)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)
  const destination = attempt?.mode === 'link' && token ? securityUrl : '/'
  const invalid = !attempt || !state || !authorizationCode || (attempt.mode === 'link' && !token)
  const failure = error || (invalid ? query.has('error') ? 'The identity provider cancelled this sign-in.' : 'Start company sign-in again in this tab.' : '')
  const signIn = (session: string) => {
    sessionStorage.removeItem(storageKey)
    sessionStorage.setItem('folio-session', session)
    location.replace('/')
  }

  useEffect(() => {
    if (started.current) return
    started.current = true
    history.replaceState(null, '', location.pathname)
    if (invalid) {
      sessionStorage.removeItem(storageKey)
      return
    }
    const linking = attempt.mode === 'link'
    request<Completion>(`${linking ? accountPath : publicPath}/complete`, linking ? token : '', json({ state, code: authorizationCode, proof: attempt.proof }))
      .then(result => {
        if (linking && result.linked) { sessionStorage.removeItem(storageKey); location.replace(securityUrl) }
        else if (result.requiresCode) setRequiresCode(true)
        else if (result.token) signIn(result.token)
        else throw new Error('The identity provider did not complete company sign-in')
      }).catch(cause => { sessionStorage.removeItem(storageKey); setError(message(cause)) })
  }, [attempt, authorizationCode, invalid, state, token])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!attempt || !state || busy) return
    const code = new FormData(event.currentTarget).get('code')
    setBusy(true); setError('')
    try { signIn((await request<{ token: string }>(`${publicPath}/code`, '', json({ state, code, proof: attempt.proof }))).token) }
    catch (cause) { setError(message(cause)); setBusy(false) }
  }

  return <main className="public-page"><section className="glass-card settings-card login-panel">
    <Brand /><h1>Company sign-in</h1>
    {requiresCode ? <form onSubmit={submit}>
      <label>Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
      <button className="button primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
    </form> : !failure && <p role="status">Verifying your company account…</p>}
    {failure && <p className="inline-error" role="alert">{failure}</p>}
    {(failure || requiresCode) && <a className="button secondary" href={destination} onClick={() => sessionStorage.removeItem(storageKey)}>{destination === '/' ? 'Return to sign-in' : 'Return to security settings'}</a>}
  </section></main>
}
