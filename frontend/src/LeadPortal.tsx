import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { download, readFile } from './Documents'
import { automationLeadStages } from './sales-pipelines'
import { Brand, Empty, Status } from './ui'
import { asString, labelDate, type Entry } from './workspace'

type Stage = { name: string; label: string; visible: boolean }
type Settings = { enabled: boolean; welcome: string; duration: number; stages: Stage[]; documents: string[]; emailMessage: string; acceptUploads: boolean; whatsappTemplate: string; whatsappLanguage: string }
type Submission = { category: string; status: string }
type StaffSubmission = Submission & { id: string; name: string; versions: { id: string }[] }
type LinkStatus = { enabled: boolean; canEmail: boolean; canWhatsApp: boolean; expiresAt?: string; sentAt?: string; documents: string[]; uploadsEnabled: boolean; submissions: StaffSubmission[] }
type LinkResult = { link: string; sent: boolean; expiresAt: string }
type PortalView = { company?: string; accent?: string; name: string; welcome: string; steps: { label: string; status: string }[]; documents: string[]; uploadsEnabled: boolean; submissions: Submission[] }
const path = '/api/settings/lead-portal'
const lines = (value: string) => [...new Set(value.split(/\r?\n/).map(line => line.trim()).filter(Boolean))]
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'The portal request could not be completed.'

export function LeadPortalSettings({ token, entries }: { token: string; entries: Entry[] }) {
  const cache = useQueryClient()
  const key = ['lead-portal-settings', token]
  const query = useQuery({ queryKey: key, queryFn: () => request<Settings>(path, token), enabled: Boolean(token) })
  const [draft, setDraft] = useState<Settings>()
  const [requests, setRequests] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const current = draft || query.data
  if (!token) return <Empty title="Customer portal" description="Sign in as an administrator to configure the customer portal." />
  if (!current) return <p role={query.isError ? 'alert' : 'status'}>{query.error?.message || 'Loading portal settings…'}</p>
  const stageNames = [...new Set([...automationLeadStages(entries), 'Converted', ...current.stages.map(row => row.name)])]
  const stages = stageNames.map(name => current.stages.find(row => row.name === name) || { name, label: name, visible: false })
  const set = (next: Partial<Settings>) => setDraft({ ...current, ...next })
  const setStage = (next: Stage) => set({ stages: stages.map(row => row.name === next.name ? next : row) })
  return <form className="glass-card settings-card" onSubmit={async event => {
    event.preventDefault(); setBusy(true); setError(''); setMessage('')
    try {
      const result = await request<Settings>(path, token, { method: 'PUT', body: JSON.stringify({ ...current, stages, documents: lines(requests ?? current.documents.join('\n')) }) })
      cache.setQueryData(key, result); setDraft(undefined); setRequests(undefined)
      void cache.invalidateQueries({ queryKey: ['lead-portal-link', token] })
      setMessage('Portal settings saved.')
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }}>
    <h2>Customer portal</h2>
    <div className="field-grid">
      <label className="check-field"><input type="checkbox" checked={current.enabled} onChange={event => {
        const enabled = event.target.checked
        if (!enabled && query.data?.enabled && !window.confirm('Turn off the portal and revoke the workspace’s active portal links when you save?')) return
        set({ enabled })
      }} /> Enable customer portal</label>
      <label>Link expires after<select value={current.duration} onChange={event => set({ duration: Number(event.target.value) })}>
        {[7, 14, 30, 60, 90].map(days => <option key={days} value={days}>{days} days</option>)}
      </select></label>
      <label className="full-field">Welcome message<textarea maxLength={2000} rows={3} value={current.welcome} onChange={event => set({ welcome: event.target.value })} /></label>
    </div>
    <fieldset className="booking-hosts">
      <legend>Progress steps</legend>
      {stages.map(row => <div className="field-grid" key={row.name}>
        <label className="check-field"><input type="checkbox" checked={row.visible} onChange={event => setStage({ ...row, visible: event.target.checked })} /> Show {row.name}</label>
        <label>Customer label for {row.name}<input required maxLength={120} value={row.label} onChange={event => setStage({ ...row, label: event.target.value })} /></label>
      </div>)}
    </fieldset>
    <label>Usual document requests (one per line)<textarea value={requests ?? current.documents.join('\n')} rows={3} onChange={event => setRequests(event.target.value)} /></label>
    <label className="check-field"><input type="checkbox" checked={current.acceptUploads} onChange={event => set({ acceptUploads: event.target.checked })} /> Allow recipients to upload requested files</label>
    <label>Message for portal link emails<textarea required maxLength={2000} rows={3} value={current.emailMessage} onChange={event => set({ emailMessage: event.target.value })} /></label>
    <fieldset className="booking-hosts">
      <legend>WhatsApp delivery</legend>
      <p>Use an approved template with one positional variable in its message body for the private link.</p>
      <div className="field-grid">
        <label>Template name<input value={current.whatsappTemplate} maxLength={100} pattern="[a-z0-9_]*" placeholder="admissions_portal_link" onChange={event => set({ whatsappTemplate: event.target.value })} /></label>
        <label>Template language<input value={current.whatsappLanguage} maxLength={6} pattern="[a-z]{2,3}(_[A-Z]{2})?" required onChange={event => set({ whatsappLanguage: event.target.value })} /></label>
      </div>
    </fieldset>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <button className="button primary" disabled={busy || (!draft && requests === undefined)}>{busy ? 'Saving…' : 'Save portal settings'}</button>
  </form>
}

export function LeadPortalLink({ lead, token }: { lead: Entry; token: string }) {
  const endpoint = `/api/records/${encodeURIComponent(lead.id)}/portal`
  const cache = useQueryClient()
  const key = ['lead-portal-link', token, lead.id]
  const [open, setOpen] = useState(false)
  const [issued, setIssued] = useState<LinkResult>()
  const [documents, setDocuments] = useState<string>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const query = useQuery({ queryKey: key, queryFn: () => request<LinkStatus>(endpoint, token), enabled: open && Boolean(token) })
  const status = query.data
  const archived = lead.data.archived === true
  const active = status?.expiresAt && Date.parse(status.expiresAt) > query.dataUpdatedAt
  const phone = asString(lead.data.phone).replace(/[\s().-]/g, '')
  const whatsApp = issued && /^\+[1-9]\d{7,14}$/.test(phone) ? `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent('Your private admissions portal ' + issued.link)}` : ''
  const maySendWhatsApp = status?.canWhatsApp && /^\+[1-9]\d{7,14}$/.test(phone) && lead.data.whatsappOptIn === true
  const update = async (method: 'link' | 'email' | 'whatsapp' | 'revoke') => {
    if (active && !window.confirm(method === 'revoke' ? 'Revoke this portal link?' : 'Create a replacement and revoke the current link?')) return
    setBusy(true); setError(''); setMessage('')
    try {
      if (method === 'revoke') {
        await request(endpoint, token, { method: 'DELETE' })
        setIssued(undefined); setDocuments(undefined); setMessage('Portal link revoked.')
      } else {
        const result = await request<LinkResult>(endpoint, token, { method: 'POST', body: JSON.stringify({ email: method === 'email', whatsapp: method === 'whatsapp', documents: lines(documents ?? status?.documents.join('\n') ?? '') }) })
        setIssued(result)
        if (method === 'email' || method === 'whatsapp') {
          const channel = method === 'email' ? 'Email' : 'WhatsApp'
          setMessage(result.sent ? `${channel} accepted the portal link.` : `${channel} delivery could not be confirmed. You can copy the new link.`)
        }
      }
      await cache.invalidateQueries({ queryKey: key })
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  async function review(doc: StaffSubmission, action: 'Download' | 'Verified' | 'Rejected') {
    setBusy(true); setError(''); setMessage('')
    const path = `/api/documents/${encodeURIComponent(doc.id)}`
    try {
      if (action === 'Download') {
        const version = doc.versions[0]
        if (version) download(await readFile(`${path}/versions/${encodeURIComponent(version.id)}?download=1`, token), doc.name)
      } else {
        await request(path, token, { method: 'PATCH', body: JSON.stringify({ status: action }) })
        await Promise.all([cache.invalidateQueries({ queryKey: key }), cache.invalidateQueries({ queryKey: ['vault', token] })])
        setMessage(action === 'Verified' ? 'Document verified.' : 'Document rejected. The customer can upload a replacement.')
      }
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  return <details className="lead-form-section" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Customer portal</summary>
    <div className="lead-note-form">
      {query.isPending && <p role="status">Loading portal status…</p>}
      {query.isError && <p className="inline-error" role="alert">{query.error.message}</p>}
      {status && !status.enabled && <p>An administrator can enable the portal in Settings.</p>}
      {status?.enabled && !archived && <>
        <p>{active ? `${status.sentAt ? 'Sent' : 'Link active'} · Expires ${labelDate(status.expiresAt || '')}` : 'No active link'}</p>
        <label>Requested documents (one per line)<textarea rows={3} value={documents ?? status.documents.join('\n')} onChange={event => setDocuments(event.target.value)} /></label>
        {status.uploadsEnabled && <p>New links let customers upload these requested files.</p>}
        <div className="calendar-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={() => void update('link')}>{active ? 'Replace link' : 'Create link'}</button>
          {status.canEmail && lead.data.email && <button type="button" className="button secondary" disabled={busy} onClick={() => void update('email')}>Email link</button>}
          {status.canWhatsApp && <button type="button" className="button secondary" disabled={busy || !maySendWhatsApp} onClick={() => void update('whatsapp')}>Send WhatsApp link</button>}
          {active && <button type="button" className="button secondary" disabled={busy} onClick={() => void update('revoke')}>Revoke link</button>}
        </div>
        {status.canWhatsApp && !maySendWhatsApp && <p>Save a number with country code and record WhatsApp consent to send a template.</p>}
        {issued && <div className="calendar-actions">
          <button type="button" className="button secondary" onClick={() => void navigator.clipboard.writeText(issued.link).then(() => setMessage('Link copied.')).catch(() => setError('Select and copy the link below.'))}>Copy link</button>
          <a className="button secondary" href={issued.link} rel="noreferrer" target="_blank">Open portal</a>
          {status.canEmail && whatsApp && <a className="button secondary" href={whatsApp} rel="noreferrer" target="_blank">Share in WhatsApp</a>}
          <input aria-label="Private portal link" readOnly value={issued.link} onFocus={event => event.currentTarget.select()} />
        </div>}
      </>}
      {!!status?.submissions.length && <div className="table-scroll">
        <table><caption>Submitted documents</caption><thead><tr><th>Request</th><th>File</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{status.submissions.map(doc => <tr key={doc.id}>
            <td>{doc.category}</td><td>{doc.name}</td><td><Status value={doc.status} /></td>
            <td><div className="calendar-actions">
              {doc.versions.length > 0 && <button type="button" className="text-button" disabled={busy} aria-label={`Download ${doc.name}`} onClick={() => void review(doc, 'Download')}>Download</button>}
              {doc.status !== 'Verified' && <button type="button" className="text-button" disabled={busy} aria-label={`Verify ${doc.name}`} onClick={() => void review(doc, 'Verified')}>Verify</button>}
              {doc.status !== 'Rejected' && <button type="button" className="text-button" disabled={busy} aria-label={`Reject ${doc.name}`} onClick={() => void review(doc, 'Rejected')}>Reject</button>}
            </div></td>
          </tr>)}</tbody></table>
      </div>}
      {message && <p role="status">{message}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
    </div>
  </details>
}

export function PublicLeadPortal() {
  const [proof] = useState(() => /^#([A-Za-z0-9-]{1,80})\.([A-Za-z0-9_-]{43})$/.exec(window.location.hash))
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  const endpoint = `/public/lead-portal/${encodeURIComponent(proof?.[1] || '')}`
  const view = useQuery({
    queryKey: ['public-lead-portal', proof?.[1], proof?.[2]],
    queryFn: ({ signal }) => request<PortalView>(endpoint, '', { method: 'POST', signal, body: JSON.stringify({ token: proof?.[2] }) }),
    enabled: Boolean(proof), retry: false,
  })
  const portal = view.data
  async function upload(category: string, file?: File) {
    if (!proof || !file || pending) return
    setError(''); setPending(category)
    try {
      const body = new FormData()
      body.set('token', proof[2]); body.set('category', category); body.set('file', file)
      await request(endpoint + '/upload', '', { method: 'POST', body })
      await view.refetch()
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setPending('') }
  }
  return <main className="public-page public-booking">
    <section className="glass-card public-booking-card" style={portal?.accent ? { borderTop: `4px solid ${portal.accent}` } : undefined}>
      <header className="public-booking-header"><Brand /><h1>{portal?.company || 'Customer portal'}</h1></header>
      {!proof || view.isError ? <Empty title="Portal link unavailable" description="Ask your counsellor for a current link." /> : null}
      {proof && view.isPending && <p role="status">Loading your portal…</p>}
      {portal && <section className="booking-confirmation">
        <h2>Welcome, {portal.name}</h2>
        {portal.welcome && <p>{portal.welcome}</p>}
        {portal.steps.length > 0 && <><h3>Your progress</h3><ol className="lead-view-list">{portal.steps.map((step, index) => <li key={index}><span>{step.label}</span><Status value={step.status} /></li>)}</ol></>}
        {portal.documents.length > 0 && <>
          <h3>Requested documents</h3>
          {portal.uploadsEnabled && <p>Upload PDF, PNG, JPEG or WebP files, up to 15 MB each.</p>}
          <ul className="lead-view-list portal-document-requests">{portal.documents.map(category => {
            const status = portal.submissions.find(row => row.category === category)?.status
            return <li key={category}>
              <div className="portal-document-heading"><b>{category}</b> {status && <Status value={status} />}</div>
              {portal.uploadsEnabled && (!status || status === 'Rejected') && <form className="portal-upload-form" onSubmit={event => {
                event.preventDefault()
                const file = new FormData(event.currentTarget).get('file')
                if (file instanceof File) void upload(category, file)
              }}>
                <label>{status === 'Rejected' ? 'Choose a replacement' : 'Choose a file'}<input type="file" name="file" required accept="application/pdf,image/png,image/jpeg,image/webp" disabled={Boolean(pending)} /></label>
                <button type="submit" className="button secondary" disabled={Boolean(pending)}>{pending === category ? 'Uploading…' : 'Upload'}</button>
              </form>}
            </li>
          })}</ul>
          {error && <p className="inline-error" role="alert">{error}</p>}
        </>}
      </section>}
    </section>
  </main>
}
