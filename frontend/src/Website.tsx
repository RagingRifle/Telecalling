import { useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Brand, Empty } from './ui'
import type { User } from './workspace'

type Configuration = { key: string; leadForm: boolean; chat: boolean; ownerId?: string }
type PublicOptions = { company: string; leadForm: boolean; chat: boolean }
type Message = { id: string; direction: 'inbound' | 'outbound'; message: string; createdAt: string }
const send = (body: object, method = 'POST') => ({ method, body: JSON.stringify(body) })
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed'

export function WebsiteSettings({ token, people, onNotice }: { token: string; people: User[]; onNotice: (message: string) => void }) {
  const cache = useQueryClient()
  const settings = useQuery({ queryKey: ['website', token], queryFn: () => request<Configuration>('/api/website', token), enabled: !!token })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const config = settings.data
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setSaving(true); setError('')
    try {
      const saved = await request<Configuration>('/api/website', token, send({ chat: form.has('chat'), leadForm: form.has('leadForm'), ownerId: form.get('owner') || undefined }, 'PUT'))
      cache.setQueryData(['website', token], saved)
      onNotice('Website settings saved')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setSaving(false) }
  }
  if (!token) return <section className="glass-card"><Empty title="Website intake" description="Sign in to connect a website to the workspace." /></section>
  if (settings.error || !config) return <section className="glass-card"><Empty title={settings.error ? settings.error.message : 'Loading website settings…'} /></section>
  const url = `${window.location.origin}/website/${config.key}`
  return <section className="glass-card register">
    <div className="section-tools"><h2>Website intake</h2></div>
    <form onSubmit={event => void submit(event)} key={JSON.stringify(config)} className="dialog-body field-grid">
      <label className="check-field"><input type="checkbox" name="leadForm" defaultChecked={config.leadForm} />Public enquiry form</label>
      <label className="check-field"><input type="checkbox" name="chat" defaultChecked={config.chat} />Website live chat</label>
      <label>Assign new enquiries and conversations to<select name="owner" defaultValue={config.ownerId || ''}><option value="">Workspace admin</option>{people.filter(person => ['ADMIN', 'MANAGER', 'CALLER'].includes(person.role)).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      <div className="full-field"><button className="button primary" disabled={saving}>Save website settings</button></div>
      {error && <p className="inline-error full-field" role="alert">{error}</p>}
    </form>
    {config.key && (config.leadForm || config.chat) && <div className="dialog-body field-grid">
      {config.leadForm && <label className="full-field">Enquiry form URL<input readOnly value={`${url}?view=enquiry`} onFocus={event => event.currentTarget.select()} /></label>}
      {config.chat && <>
        <label className="full-field">Live chat URL<input readOnly value={`${url}?view=chat`} onFocus={event => event.currentTarget.select()} /></label>
        <label className="full-field">Embed chat on your website<textarea rows={2} readOnly value={`<iframe title="Admissions chat" src="${url}?view=chat" width="400" height="550" style="max-width:100%;border:0" loading="lazy"></iframe>`} onFocus={event => event.currentTarget.select()} /></label>
      </>}
    </div>}
  </section>
}

export function PublicWebsite({ site }: { site: string }) {
  const path = `/public/website/${encodeURIComponent(site)}`
  const settings = useQuery({ queryKey: ['public-website', site], queryFn: () => request<PublicOptions>(path) })
  const [access, setAccess] = useState(() => sessionStorage.getItem(`crm-chat:${site}`) || '')
  const [leadId, setLeadId] = useState(() => crypto.randomUUID())
  const [mode, setMode] = useState(new URLSearchParams(location.search).get('view') || '')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const current = mode === 'chat' && settings.data?.chat || mode === 'enquiry' && settings.data?.leadForm ? mode : settings.data?.leadForm ? 'enquiry' : 'chat'
  const chat = useQuery({
    queryKey: ['website-chat', site, access],
    queryFn: () => request<Message[]>(`${path}/chat/history`, '', send({ access })),
    enabled: !!access && settings.data?.chat === true && current === 'chat', retry: false, refetchInterval: 5000,
  })
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const element = event.currentTarget
    const form = new FormData(element)
    setBusy(true); setNotice(''); setError('')
    try {
      if (current === 'enquiry') {
        await request(`${path}/lead`, '', send({ id: leadId, name: form.get('name'), email: form.get('email') || undefined, phone: form.get('phone') || undefined, country: form.get('country') || undefined, course: form.get('course') || undefined, consent: form.has('consent') }))
        setLeadId(crypto.randomUUID())
        setNotice('Enquiry received. The admissions team will contact you.')
      } else if (access) {
        await request(`${path}/chat/messages`, '', send({ access, message: form.get('message') }))
        await chat.refetch()
      } else {
        const result = await request<{ access: string }>(`${path}/chat/start`, '', send({ name: form.get('name'), message: form.get('message') }))
        sessionStorage.setItem(`crm-chat:${site}`, result.access)
        setAccess(result.access)
      }
      element.reset()
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  const config = settings.data
  return <main className="public-page website-page"><section className="glass-card">
    <Brand /><h1>{config?.company || 'Admissions'}</h1>
    {!config ? <p role="status">{settings.error?.message || 'Loading…'}</p> : !config.leadForm && !config.chat ? <p>This service is currently unavailable.</p> : <>
      {config.leadForm && config.chat && <nav className="tabs" aria-label="Contact admissions">
        <button className={current === 'enquiry' ? 'selected' : ''} onClick={() => { setMode('enquiry'); setError(''); setNotice('') }}>Enquiry</button>
        <button className={current === 'chat' ? 'selected' : ''} onClick={() => { setMode('chat'); setError(''); setNotice('') }}>Live chat</button>
      </nav>}
      {current === 'chat' && access && <div className="website-chat-history" role="log" aria-label="Conversation" tabIndex={0}>
        {(chat.data || []).map(item => <article key={item.id} className={item.direction === 'inbound' ? 'bubble outbound' : 'bubble inbound'}>
          <b>{item.direction === 'inbound' ? 'You' : 'Admissions team'}</b><p>{item.message}</p>
        </article>)}
        {chat.error && <p role="alert" className="inline-error">{chat.error.message}</p>}
      </div>}
      {chat.error && current === 'chat' ? <button className="button secondary" onClick={() => { setAccess(''); setError(''); sessionStorage.removeItem(`crm-chat:${site}`) }}>Start a new conversation</button> : <form key={current} onSubmit={event => void submit(event)}>
        {(current === 'enquiry' || !access) && <label>Name<input name="name" autoComplete="name" maxLength={150} required /></label>}
        {current === 'enquiry' ? <>
          <p className="quiet">Provide an email address or phone number so we can reply.</p>
          <label>Email<input name="email" type="email" maxLength={254} autoComplete="email" /></label>
          <label>Phone with country code<input name="phone" type="tel" pattern="\+[1-9][0-9]{7,14}" autoComplete="tel" placeholder="+919876543210" /></label>
          <label>Preferred country<input name="country" maxLength={100} /></label>
          <label>Course interest<input name="course" maxLength={200} /></label>
          <label className="check-field"><input type="checkbox" name="consent" />I agree to be contacted by phone</label>
        </> : <label>Message<textarea name="message" rows={3} maxLength={3000} required /></label>}
        <button className="button primary" disabled={busy}>{current === 'enquiry' ? 'Submit enquiry' : access ? 'Send message' : 'Start chat'}</button>
      </form>}
    </>}
    {notice && <p role="status" className="notice">{notice}</p>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </section></main>
}
