import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Status } from './ui'
import { ProviderAppSetup } from './ProviderAppSetup'

type SignupExtras = { version: 'v5' } | { version: 'v4'; setup: object; featureType: 'whatsapp_business_app_onboarding' }
type SDK = { init(settings: { appId: string; version: string }): void; login(callback: (value?: { authResponse?: { code?: string } }) => void, options: { config_id: string; response_type: 'code'; override_default_response_type: true; extras: SignupExtras }): void }
type Connection = { configured: boolean; appId?: string; configId?: string; version?: string; signupVersion?: 'v4' | 'v5'; canSubscribe: boolean; repliesPending?: boolean; connection: { phoneId: string; label: string; registered: boolean; inbound: boolean; businessApp?: boolean } | null }
type Assets = { messagingAccountIds: string[]; phoneId?: string; businessApp: boolean }
type MetaResult = { type?: unknown; event?: unknown; data?: { waba_id?: unknown; phone_number_id?: unknown; messaging_account_ids?: unknown; is_on_biz_app?: unknown } }
const endpoint = '/api/whatsapp-connection'
const metaOrigins = new Set(['https://www.facebook.com', 'https://web.facebook.com', 'https://business.facebook.com', 'https://facebook.com'])
const isAssetId = (value: unknown): value is string => typeof value === 'string' && /^\d{5,32}$/.test(value)
const message = (cause: unknown) => cause instanceof Error ? cause.message : 'Could not finish the WhatsApp setup.'
const businessAppUrl = 'https://business.whatsapp.com/products/business-app'
let sdkLoad: Promise<SDK> | undefined

function loadMeta() {
  if (!sdkLoad) sdkLoad = new Promise<SDK>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://connect.facebook.net/en_US/sdk.js'
    script.async = true
    script.crossOrigin = 'anonymous'
    const timer = window.setTimeout(fail, 10000)
    function fail() {
      window.clearTimeout(timer)
      script.remove()
      sdkLoad = undefined
      reject(new Error('Meta sign-in could not load. Try again.'))
    }
    script.onload = () => {
      const sdk = (window as Window & { FB?: SDK }).FB
      if (!sdk) { fail(); return }
      window.clearTimeout(timer)
      resolve(sdk)
    }
    script.onerror = fail
    document.head.append(script)
  })
  return sdkLoad
}

export function WhatsAppConnection({ token, onNotice }: { token: string; onNotice: (message: string) => void }) {
  const cache = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [popup, setPopup] = useState(false)
  const [error, setError] = useState('')
  const [setup, setSetup] = useState<'app' | 'https'>()
  const cleanup = useRef<() => void>(() => undefined)
  const key = ['whatsapp-connection', token]
  const state = useQuery({ queryKey: key, queryFn: () => request<Connection>(endpoint, token), enabled: Boolean(token) })
  const details = state.data
  const linked = details?.connection
  const secure = window.location.protocol === 'https:'
  const meta = useQuery({ queryKey: ['meta-sdk', details?.appId, details?.version], enabled: secure && Boolean(details?.configured && details.appId && details.version),
    staleTime: Infinity, retry: false, queryFn: async () => {
      if (!details?.appId || !details.version) throw new Error('Meta sign-in requires an approved app configuration.')
      const sdk = await loadMeta()
      sdk.init({ appId: details.appId, version: details.version })
      return sdk
    } })
  useEffect(() => () => cleanup.current(), [])

  function launch() {
    if (!meta.data || !details?.configId || busy) return
    setBusy(true)
    setPopup(true)
    setError('')
    let state = ''
    let code = ''
    let assets: Assets | undefined
    let finished = false
    const abort = new AbortController()
    const release = () => {
      finished = true
      abort.abort()
      window.removeEventListener('message', receive)
      window.clearTimeout(timer)
    }
    cleanup.current = release
    const fail = (reason: string) => { if (finished) return; release(); setPopup(false); setBusy(false); setError(reason) }
    const timer = window.setTimeout(() => fail('Meta did not return a completed phone connection. Start again and select Finish in the pop-up.'), 480000)
    const submit = () => {
      if (finished || !state || !code || !assets) return
      release()
      setPopup(false)
      void request<Connection>(`${endpoint}/complete`, token, { method: 'POST', body: JSON.stringify({ ...assets, code, state }) })
        .then(value => { cache.setQueryData(key, value); void cache.invalidateQueries({ queryKey: ['provider-settings', token] }); onNotice(value.connection?.registered ? 'WhatsApp Business connected.' : 'WhatsApp number linked. Register it to finish setup.') })
        .catch(cause => setError(message(cause))).finally(() => setBusy(false))
    }
    function receive(event: MessageEvent) {
      if (!metaOrigins.has(event.origin)) return
      let result: MetaResult
      try { result = typeof event.data === 'string' ? JSON.parse(event.data) : event.data } catch { return }
      if (result?.type !== 'WA_EMBEDDED_SIGNUP') return
      if (result.event === 'CANCEL') { fail('WhatsApp setup was cancelled. You can start again.'); return }
      if (result.event === 'ERROR') { fail('Meta could not finish setup. Check that your Meta login can manage the business and that the phone uses WhatsApp Business.'); return }
      if (result.event === 'FINISH_ONLY_WABA') { fail('Meta returned an account without a phone number. Try again and choose your WhatsApp Business number.'); return }
      if (result.event !== 'FINISH' && result.event !== 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') return
      const data = result.data
      const accountIds = Array.isArray(data?.messaging_account_ids) ? data.messaging_account_ids.filter(isAssetId) : []
      if (!accountIds.length && isAssetId(data?.waba_id)) accountIds.push(data.waba_id)
      const phoneId = isAssetId(data?.phone_number_id) ? data.phone_number_id : undefined
      const businessApp = data?.is_on_biz_app === true || result.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'
      if (!accountIds.length || (!phoneId && !businessApp)) { fail('Meta did not share the phone and messaging account. Try again and select a WhatsApp Business number.'); return }
      assets = { messagingAccountIds: accountIds, phoneId, businessApp }
      submit()
    }
    window.addEventListener('message', receive)
    try {
      const extras: SignupExtras = details.signupVersion === 'v4' ? { version: 'v4', setup: {}, featureType: 'whatsapp_business_app_onboarding' } : { version: 'v5' }
      meta.data.login(value => {
        if (finished) return
        code = value?.authResponse?.code || ''
        if (!code) { fail('Meta sign-in did not finish. Allow pop-ups and choose Finish in Meta.'); return }
        submit()
      }, { config_id: details.configId, response_type: 'code', override_default_response_type: true, extras })
      if (!finished) void request<{ state: string }>(`${endpoint}/connect`, token, { method: 'POST', signal: abort.signal })
        .then(attempt => { state = attempt.state; submit() })
        .catch(cause => fail(message(cause)))
    } catch (cause) { fail(message(cause)) }
  }

  async function update(action: 'register' | 'subscribe', body?: { pin: FormDataEntryValue | null }) {
    setBusy(true)
    setError('')
    try {
      const result = await request<Connection>(`${endpoint}/${action}`, token, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) })
      cache.setQueryData(key, result)
      await cache.invalidateQueries({ queryKey: ['provider-settings', token] })
    } catch (cause) { setError(message(cause)) }
    finally { setBusy(false) }
  }

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const pin = new FormData(form).get('pin')
    form.reset()
    void update('register', { pin })
  }

  return <div className="connection-option">
    {linked && <div className="connection-current"><b>{linked.label}</b><Status value={linked.registered ? 'Connected' : 'Registration needed'} />{linked.inbound && <Status value="Replies enabled" />}{linked.businessApp && <Status value="WhatsApp Business app linked" />}</div>}
    {!linked && <p>Use a <a href={businessAppUrl} target="_blank" rel="noreferrer">WhatsApp Business</a> number. Meta will guide you through selecting or setting up a business account.</p>}
    {!linked && details && <Status value={!details.configured ? 'One-time setup' : secure ? 'Ready to connect' : 'HTTPS required'} />}
    {token && state.isPending && <p role="status">Checking WhatsApp setup…</p>}
    {state.isError && <p className="inline-error" role="alert">{state.error.message} <button type="button" className="text-button" onClick={() => void state.refetch()}>Retry</button></p>}
    {details && <button type="button" className="button primary" disabled={busy || details.configured && secure && meta.isPending} onClick={() => {
      if (!details.configured) setSetup('app')
      else if (!secure) setSetup('https')
      else if (!meta.data) void meta.refetch()
      else launch()
    }}>{linked ? 'Reconnect WhatsApp' : 'Connect WhatsApp'}</button>}
    {details?.configured && <button type="button" className="text-button" disabled={busy} onClick={() => setSetup('app')}>Manage WhatsApp app</button>}
    {details?.configured && secure && meta.isPending && <p role="status">Loading Meta sign-in…</p>}
    {meta.isError && <p className="inline-error" role="alert">{meta.error.message} <button type="button" className="text-button" onClick={() => void meta.refetch()}>Retry</button></p>}
    {busy && <p role="status">{popup ? 'Waiting for Meta sign-in…' : 'Updating the WhatsApp connection…'} {popup && <button type="button" className="text-button" onClick={() => { cleanup.current(); setPopup(false); setBusy(false) }}>Stop waiting</button>}</p>}
    {linked && !linked.registered && <form className="whatsapp-form" onSubmit={register}><label>Business number PIN<input name="pin" type="password" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoComplete="off" /></label><button className="button secondary" disabled={busy}>Register phone number</button></form>}
    {linked?.registered && !linked.inbound && details?.repliesPending && <p role="status">WhatsApp is connected for sending. Meta could not enable replies yet.</p>}
    {linked?.registered && !linked.inbound && (details?.canSubscribe ? <button type="button" className="button secondary" disabled={busy} onClick={() => void update('subscribe')}>Enable WhatsApp replies</button> : <p>Sending is ready. A public HTTPS API address is needed to receive replies.</p>)}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {setup && <ProviderAppSetup provider="whatsapp" token={token} secureOnly={setup === 'https'} onClose={() => setSetup(undefined)} onSaved={() => {
      setSetup(undefined)
      onNotice(secure ? 'App saved. Select Connect WhatsApp to open Meta.' : 'App saved. Open your CRM over HTTPS to continue in Meta.')
    }} />}
  </div>
}
