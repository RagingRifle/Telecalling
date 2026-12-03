import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Brand, Empty, Status } from './ui'
import { labelDate } from './workspace'

export type Invitation = { url: string; expires: string; email: string; status: string }
const submit = (body: object) => ({ method: 'POST', body: JSON.stringify(body) })
const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'The invitation could not be created'

type Template = { subject: string; body: string }
const templatePath = '/api/partners/invitation-template'

export function PartnerInvitationTemplate({ token }: { token: string }) {
  const [draft, setDraft] = useState<Template>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const cache = useQueryClient()
  const key = ['partner-invitation-template', token]
  const query = useQuery({ queryKey: key, queryFn: () => request<Template>(templatePath, token), enabled: Boolean(token) })
  const current = draft || query.data
  if (!token) return <Empty title="Partner invitation email" description="Sign in as an administrator to edit the template." />
  if (!current) return <p role={query.isError ? 'alert' : 'status'}>{query.error?.message || 'Loading the invitation template…'}</p>
  return <form className="glass-card settings-card" onSubmit={async event => {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      cache.setQueryData(key, await request<Template>(templatePath, token, { method: 'PUT', body: JSON.stringify(current) }))
      setDraft(undefined); setNotice('Invitation template saved.')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }}>
    <h2>Partner invitation email</h2>
    <label>Subject<input value={current.subject} maxLength={200} required onChange={event => setDraft({ ...current, subject: event.target.value })} /></label>
    <label>Message<textarea value={current.body} maxLength={4000} rows={7} required onChange={event => setDraft({ ...current, body: event.target.value })} /></label>
    <p>Use <code>{'{{partner}}'}</code> and <code>{'{{workspace}}'}</code> to personalise the message. Include <code>{'{{invitationLink}}'}</code> in the message.</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <button type="submit" className="button primary" disabled={!draft || busy}>{busy ? 'Saving…' : 'Save template'}</button>
  </form>
}

type Commission = { id: string; amount: number; paid: number; currency: string; date: string; status: string }

export function PartnerCommissions({ token }: { token: string }) {
  const query = useQuery({
    queryKey: ['partner-commissions', token], queryFn: () => request<Commission[]>('/api/partner/commissions', token), enabled: Boolean(token),
  })
  if (query.isError) return <p className="inline-error" role="alert">{query.error.message}</p>
  if (!query.data?.length) return <Empty title={query.isPending ? 'Loading commissions…' : 'No commissions recorded'} />
  const money = (amount: number, currency: string) => `${currency} ${amount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return <section className="glass-card report-panel">
    <header className="report-heading"><h2>My commissions</h2></header>
    <div className="table-scroll"><table>
      <thead><tr><th>Date</th><th>Commission</th><th>Paid</th><th>Status</th></tr></thead>
      <tbody>{query.data.map(row => <tr key={row.id}><td>{labelDate(row.date)}</td><td>{money(row.amount, row.currency)}</td><td>{money(row.paid, row.currency)}</td><td><Status value={row.status} /></td></tr>)}</tbody>
    </table></div>
  </section>
}

export function InvitationLink({ invitation }: { invitation: Invitation }) {
  const [copied, setCopied] = useState(false)
  return <div className="partner-invitation-result">
    <p role="status">{invitation.status} for {invitation.email}. The link expires in 72 hours.</p>
    <label>Activation link<input value={invitation.url} readOnly onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" className="button secondary" onClick={() => void navigator.clipboard?.writeText(invitation.url).then(() => setCopied(true)).catch(() => undefined)}>{copied ? 'Copied' : 'Copy link'}</button>
  </div>
}

export function PartnerInviteAction({ id, email, token, disabled }: { id: string; email: string; token: string; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const [invitation, setInvitation] = useState<Invitation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function create(delivery: 'link' | 'email') {
    setBusy(true)
    setError('')
    try { setInvitation(await request<Invitation>(`/api/partners/${encodeURIComponent(id)}/invitation`, token, submit({ delivery }))) }
    catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  return <div className="dialog-body booking-review-details">
    <h3>Portal invitation</h3>
    {!email ? <p>Save a contact email to invite this partner.</p> : invitation ? <InvitationLink invitation={invitation} /> : open ? <>
      <p>Invite <strong>{email}</strong> to set up a portal account.</p>
      <div className="partner-invitation-buttons">
        <button type="button" className="button primary" disabled={disabled || busy} onClick={() => void create('email')}>Send email invitation</button>
        <button type="button" className="button secondary" disabled={disabled || busy} onClick={() => void create('link')}>Create invitation link</button>
      </div>
    </> : <button type="button" className="button secondary" disabled={disabled} onClick={() => setOpen(true)}>Invite partner</button>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </div>
}

export function SubpartnerInvitations({ token }: { token: string }) {
  type Permissions = { parents: { id: string; title: string }[]; subpartners: { id: string; name: string; status: string }[] }
  const access = useQuery({ queryKey: ['subpartners', token], queryFn: () => request<Permissions>('/api/partners/subpartners', token) })
  const [invitation, setInvitation] = useState<Invitation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const button = (event.nativeEvent as SubmitEvent).submitter
    const delivery = button instanceof HTMLButtonElement ? button.value : 'link'
    setBusy(true)
    setError('')
    try {
      const parent = encodeURIComponent(String(fields.get('parent')))
      setInvitation(await request<Invitation>(`/api/partners/${parent}/subpartners/invitation`, token, submit({ name: fields.get('name'), email: fields.get('email'), delivery })))
      form.reset()
      await access.refetch()
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  if (access.isError) return <p className="inline-error" role="alert">{access.error.message}</p>
  if (!access.data?.parents.length) return null
  return <section className="glass-card partner-invitation-panel">
    <h2>Sub-partners</h2>
    {access.data.subpartners.length > 0 && <ul>{access.data.subpartners.map(person => <li key={person.id}><span>{person.name}</span><Status value={person.status} /></li>)}</ul>}
    <form onSubmit={invite}>
      <div className="field-grid">
        <label>Parent partner<select name="parent" required>{access.data.parents.map(parent => <option value={parent.id} key={parent.id}>{parent.title}</option>)}</select></label>
        <label>Name<input name="name" minLength={2} maxLength={120} required /></label>
        <label>Email<input name="email" type="email" maxLength={254} required /></label>
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="partner-invitation-buttons"><button type="submit" className="button primary" disabled={busy} value="email">Email invitation</button>
        <button type="submit" className="button secondary" disabled={busy} value="link">Create invitation link</button></div>
    </form>
    {invitation && <InvitationLink key={invitation.url} invitation={invitation} />}
  </section>
}

export function ActivateAccount({ partner }: { partner: boolean }) {
  const [[id, token]] = useState(() => window.location.hash.slice(1).split('.'))
  const valid = /^[a-z0-9]+$/i.test(id || '') && /^[A-Za-z0-9_-]{43}$/.test(token || '')
  const endpoint = `/public/${partner ? 'partner' : 'staff'}-invites/${encodeURIComponent(id || '')}`
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const invitation = useQuery({ queryKey: ['account-invite', endpoint, token], queryFn: () => request<{ name: string; email: string; workspace: string }>(`${endpoint}/details`, '', submit({ token })), enabled: valid && !accepted, retry: false, refetchOnWindowFocus: false, gcTime: 0 })
  async function activate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    if (fields.get('password') !== fields.get('confirm')) { setError('Enter the same password in both fields'); return }
    setBusy(true)
    setError('')
    try {
      await request(`${endpoint}/accept`, '', submit({ token, password: fields.get('password') }))
      window.history.replaceState(null, '', partner ? '/activate-partner' : '/activate-account')
      setAccepted(true)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  return <main className="public-booking">
    <div className="glass-card partner-invitation-panel">
      <Brand />
      <h1>Activate your {partner ? 'partner ' : ''}account</h1>
      {accepted ? <><p>Your account is ready.</p><a className="button primary" href="/">Sign in</a></> : !valid || invitation.isError ? <p role="alert">{invitation.error?.message || 'Open the invitation link from your workspace.'}</p> : !invitation.data ? <p role="status">Checking invitation…</p> : <>
        <p>{invitation.data.workspace} invited {invitation.data.name} to {partner ? 'the partner portal' : 'the workspace'}.</p>
        <form onSubmit={activate} className="partner-activation-form">
          <label>Email<input type="email" value={invitation.data.email} readOnly /></label>
          <label>Password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={256} required /></label>
          <label>Confirm password<input name="confirm" type="password" autoComplete="new-password" minLength={12} maxLength={256} required /></label>
          {error && <p role="alert" className="inline-error">{error}</p>}
          <button className="button primary" disabled={busy}>{busy ? 'Activating…' : 'Activate account'}</button>
        </form>
      </>}
    </div>
  </main>
}
