import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { Dialog, Empty, SearchField, Status } from './ui'
import { asString, type Entry } from './workspace'

type Step = { subject: string; message: string; delayMinutes: number }
type Sequence = { id: string; name: string; status: 'Draft' | 'Active' | 'Paused'; steps: Step[]; version: string }
type Enrollment = { id: string; name: string; sent: number; total: number; status: string; due?: string }
const endpoint = '/api/email-sequences'
const blankStep = () => ({ subject: '', message: '', delayMinutes: 0 })

export function EmailSequences({ token, entries, onSettings }: { token: string; entries: Entry[]; onSettings?: () => void }) {
  const cache = useQueryClient()
  const key = ['email-sequences', token]
  const plans = useQuery({ queryKey: key, queryFn: () => request<Sequence[]>(endpoint, token), enabled: Boolean(token) })
  const [selected, setSelected] = useState('')
  const plan = plans.data?.find(row => row.id === selected) ?? plans.data?.[0]
  const enrollmentPath = plan ? endpoint + '/' + encodeURIComponent(plan.id) + '/enrollments' : ''
  const enrollmentKey = ['email-sequence-enrollments', token, plan?.id]
  const enrolled = useQuery({ queryKey: enrollmentKey, queryFn: () => request<Enrollment[]>(enrollmentPath, token), enabled: Boolean(plan && token), refetchInterval: 20_000 })
  const [draft, setDraft] = useState<Sequence>()
  const [enrolling, setEnrolling] = useState(false)
  const [recipients, setRecipients] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const change = (next: Partial<Sequence>) => setDraft(current => current && { ...current, ...next })
  const setStep = (index: number, next: Partial<Step>) => change({ steps: draft?.steps.map((step, i) => i === index ? { ...step, ...next } : step) })
  const edit = (row?: Sequence) => {
    setError(''); setNotice('')
    setDraft(row || { id: '', version: '', name: '', status: 'Draft', steps: [blankStep()] })
  }
  const perform = async (action: () => Promise<void>) => {
    setError(''); setNotice(''); setBusy(true)
    try { await action() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the sequence') }
    finally { setBusy(false) }
  }
  const save = async () => {
    if (!draft) return
    await perform(async () => {
      const { id, ...values } = draft
      const row = await request<Sequence>(id ? endpoint + '/' + encodeURIComponent(id) : endpoint, token, { method: id ? 'PUT' : 'POST', body: JSON.stringify(values) })
      setSelected(row.id); setDraft(undefined); void cache.invalidateQueries({ queryKey: key }); setNotice('Sequence saved.')
    })
  }
  const add = async () => {
    await perform(async () => {
      const result = await request<{ enrolled: number; requested: number }>(enrollmentPath, token, { method: 'POST', body: JSON.stringify({ recordIds: recipients }) })
      setEnrolling(false)
      setNotice(`${result.enrolled} enrolled${result.enrolled === result.requested ? '.' : `, ${result.requested - result.enrolled} already enrolled or sharing an enrolled address.`}`)
      void enrolled.refetch()
    })
  }
  const eligible = entries.filter(row => ['leads', 'student'].includes(row.type) && row.data.emailOptIn === true && row.data.email && row.data.archived !== true
    && !['Lost', 'Archived', 'Converted'].includes(asString(row.data.status || row.data.stage)))
  const matching = eligible.filter(row => [row.title, row.data.email].some(value => asString(value).toLowerCase().includes(search.trim().toLowerCase())))
  if (!token) return <Empty title="Email sequences" description="Sign in to create a timed series of emails for opted-in recipients." />
  return <section className="glass-card settings-card">
    <div className="report-heading"><h2>Email sequences</h2>
      <button type="button" className="button primary" onClick={() => edit()}>New sequence</button></div>
    {onSettings && <button type="button" className="text-button" onClick={onSettings}>Email connection settings</button>}
    {plans.isPending && <p role="status">Loading sequences…</p>}
    {plans.isError && <p className="inline-error" role="alert">{plans.error.message}</p>}
    {plans.data?.length === 0 && <Empty title="No sequences yet" description="Create a sequence to send scheduled emails to opted-in leads or students." />}
    {plan && <>
      <div className="calendar-actions">
        <label>Sequence<select value={plan.id} onChange={event => { setSelected(event.target.value); setNotice(''); setError('') }}>
          {plans.data?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        <Status value={plan.status} />
        <button type="button" className="button secondary" onClick={() => edit(plan)}>Edit sequence</button>
        <button type="button" className="button primary" disabled={plan.status !== 'Active'} onClick={() => { setError(''); setNotice(''); setRecipients([]); setSearch(''); setEnrolling(true) }}>Enroll recipients</button>
      </div>
      <h3>Enrollments</h3>
      {enrolled.isError && <p className="inline-error" role="alert">{enrolled.error.message}</p>}
      {enrolled.data?.length === 0 && <p>No recipients enrolled yet.</p>}
      {!!enrolled.data?.length && <div className="table-scroll"><table>
        <thead><tr><th>Recipient</th><th>Sent</th><th>Status</th><th>Next email</th><th>Actions</th></tr></thead>
        <tbody>{enrolled.data.map(row => <tr key={row.id}>
          <td>{row.name}</td><td>{row.sent} of {row.total}</td><td><Status value={row.status} /></td><td>{row.due ? new Date(row.due).toLocaleString() : '—'}</td>
          <td>{row.status === 'Queued' && <button type="button" className="text-button" disabled={busy} onClick={() => void perform(async () => {
            await request(enrollmentPath + '/' + encodeURIComponent(row.id) + '/cancel', token, { method: 'POST' })
            void enrolled.refetch()
          })}>Cancel enrollment</button>}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
    {!draft && !enrolling && error && <p className="inline-error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {draft && <Dialog title={draft.id ? 'Edit email sequence' : 'New email sequence'} onClose={() => { if (!busy) setDraft(undefined) }}>
      <form onSubmit={event => { event.preventDefault(); void save() }}>
        <div className="dialog-body form-grid">
          <label>Name<input required maxLength={120} value={draft.name} onChange={event => change({ name: event.target.value })} /></label>
          <label>Status<select value={draft.status} onChange={event => change({ status: event.target.value as Sequence['status'] })}><option>Draft</option><option>Active</option><option>Paused</option></select></label>
          {draft.id && <p className="full-field">Changes to email content apply to new enrollments. Pausing holds queued emails for current recipients.</p>}
          {draft.steps.map((step, index) => <fieldset key={index} className="full-field booking-hosts">
            <legend>Email {index + 1}</legend>
            <label>Wait {index ? 'after the previous email' : 'after enrollment'} (minutes)<input type="number" min={0} max={43200} required value={step.delayMinutes} onChange={event => setStep(index, { delayMinutes: Number(event.target.value) })} /></label>
            <label>Subject<input required maxLength={200} value={step.subject} onChange={event => setStep(index, { subject: event.target.value })} /></label>
            <label>Message<textarea required maxLength={6000} rows={3} value={step.message} onChange={event => setStep(index, { message: event.target.value })} /></label>
            {draft.steps.length > 1 && <button type="button" className="text-button" onClick={() => change({ steps: draft.steps.filter((_, position) => position !== index) })}>Remove email</button>}
          </fieldset>)}
          {draft.steps.length < 10 && <button type="button" className="button secondary" onClick={() => change({ steps: [...draft.steps, blankStep()] })}>Add email</button>}
          {error && <p className="inline-error full-field" role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer"><button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save sequence'}</button></footer>
      </form>
    </Dialog>}
    {enrolling && <Dialog title={`Enroll in ${plan?.name || 'sequence'}`} description="Selected recipients start receiving emails on the sequence schedule. The CRM checks email opt-in before each send." onClose={() => { if (!busy) setEnrolling(false) }}>
      <form onSubmit={event => { event.preventDefault(); void add() }}>
        <div className="dialog-body">
          <SearchField value={search} onChange={setSearch} placeholder="Search opted-in recipients" />
          {matching.length === 0 && <p>No matching opted-in leads or students.</p>}
          <fieldset className="booking-hosts"><legend>{recipients.length} selected</legend>
            {matching.slice(0, 100).map(row => <label className="check-field" key={row.id}>
              <input type="checkbox" checked={recipients.includes(row.id)} disabled={recipients.length >= 50 && !recipients.includes(row.id)}
                onChange={event => setRecipients(event.target.checked ? [...recipients, row.id] : recipients.filter(id => id !== row.id))} />{row.title} · {row.data.email}
            </label>)}
          </fieldset>
          {matching.length > 100 && <p>Search to find more recipients.</p>}
          {error && <p className="inline-error" role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer"><button className="button primary" disabled={busy || recipients.length === 0}>{busy ? 'Enrolling…' : 'Confirm enrollment'}</button></footer>
      </form>
    </Dialog>}
  </section>
}
