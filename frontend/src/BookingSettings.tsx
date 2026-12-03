import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Clipboard, Plus, Trash2 } from 'lucide-react'
import { request } from './api'
import {
  bookingModes, bookingPagePath, bookingQuestionKinds, bookingWeek, hasBookingChoices, newBookingProfile, newBookingType,
  type BookingDay, type BookingPage, type BookingProfile, type BookingQuestion, type BookingType, type QuestionKind,
} from './booking'
import { Empty, Status } from './ui'
import type { User } from './workspace'

const endpoint = '/api/booking-pages'
const problem = (error: unknown) => error instanceof Error ? error.message : 'Could not complete the request'

export function BookingSettings({ token, user, people, onNotice, onGoogle }: {
  token: string; user: User; people: User[]; onNotice: (message: string) => void; onGoogle?: () => void
}) {
  const client = useQueryClient()
  const key = ['booking-pages', token]
  const pages = useQuery({ queryKey: key, queryFn: ({ signal }) => request<BookingPage[]>(endpoint, token, { signal }), enabled: Boolean(token) })
  const [sample, setSample] = useState<BookingPage[]>([])
  const [editor, setEditor] = useState<{ draft: BookingProfile; original?: BookingPage }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const items = token ? pages.data ?? [] : sample
  const open = (original?: BookingPage) => {
    setError('')
    setEditor({ original, draft: original ?? newBookingProfile(user.id) })
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!editor || busy) return
    setBusy(true); setError('')
    const { original, draft } = editor
    try {
      const record = token ? await request<BookingPage>(original ? endpoint + '/' + encodeURIComponent(original.id) : endpoint, token, {
        method: original ? 'PUT' : 'POST', body: JSON.stringify(original ? { revision: original.revision, profile: draft } : draft),
      }) : { ...draft, id: original?.id ?? crypto.randomUUID(), revision: new Date().toISOString() }
      const upsert = (all: BookingPage[]) => [...all.filter(item => item.id !== record.id), record].sort((a, b) => a.name.localeCompare(b.name))
      if (token) client.setQueryData<BookingPage[]>(key, current => upsert(current ?? []))
      else setSample(current => upsert(current))
      setEditor(undefined)
      onNotice(token ? 'Booking page saved' : 'Saved in the demo')
    } catch (cause) { setError(problem(cause)) }
    finally { setBusy(false) }
  }
  const copy = async (item: BookingPage) => {
    setError('')
    try { await navigator.clipboard.writeText(new URL(bookingPagePath(item), location.origin).href); onNotice('Booking link copied') }
    catch { setError('The clipboard is unavailable. Open the booking page to copy its address.') }
  }
  if (editor) return <BookingEditor draft={editor.draft} existing={Boolean(editor.original)} user={user} people={people} busy={busy} error={error}
    update={draft => setEditor(current => current ? { ...current, draft } : current)} onSave={save} onClose={() => setEditor(undefined)} />
  return <section className="glass-card booking-settings">
    <header className="section-tools booking-section-heading">
      <div><h2>Booking pages</h2><p>Share a schedule for one counsellor or a team.</p></div>
      <div className="calendar-actions">
        {onGoogle && <button type="button" className="button secondary" onClick={onGoogle}>Google Calendar</button>}
        <button type="button" className="button primary" onClick={() => open()}><Plus size={16} /> New booking page</button>
      </div>
    </header>
    {!token && <p className="booking-note">Sign in to publish a booking page and accept public appointments.</p>}
    {error && <p role="alert" className="inline-error booking-note">{error}</p>}
    {pages.isError && <p role="alert" className="inline-error booking-note">{problem(pages.error)} <button type="button" className="text-button" onClick={() => void pages.refetch()}>Retry</button></p>}
    {token && pages.isPending ? <p role="status" className="booking-note">Loading booking pages…</p> : items.length ? <ul className="booking-page-list">
      {items.map(item => <li key={item.id}>
        <div><b>{item.name}</b><small>{item.hostIds.length > 1 ? `${item.hostIds.length} hosts` : 'Individual schedule'} · {item.timeZone}</small></div>
        <div className="calendar-actions">
          <Status value={item.enabled ? (token ? 'Published' : 'Demo only') : 'Draft'} />
          {token && item.enabled && <><a className="button secondary" href={bookingPagePath(item)} target="_blank" rel="noreferrer">Open page</a>
            <button type="button" className="button secondary" onClick={() => void copy(item)}><Clipboard size={15} /> Copy link</button></>}
          <button type="button" className="button secondary" onClick={() => open(item)}>Edit</button>
        </div>
      </li>)}
    </ul> : !pages.isError && <Empty title="No booking pages yet" icon={<CalendarDays size={22} />} />}
  </section>
}

function BookingEditor({ draft, existing, user, people, busy, error, update, onSave, onClose }: {
  draft: BookingProfile; existing: boolean; user: User; people: User[]; busy: boolean; error: string
  update: (value: BookingProfile) => void; onSave: (event: FormEvent) => void; onClose: () => void
}) {
  const set = (value: Partial<BookingProfile>) => update({ ...draft, ...value })
  const staff = [user, ...people.filter(person => person.id !== user.id && ['ADMIN', 'MANAGER', 'CALLER'].includes(person.role))]
  const timeZones = [...new Set([draft.timeZone, 'UTC', 'Asia/Kolkata', ...(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [])])].sort()
  const changeType = (index: number, item: BookingType) => set({ types: draft.types.map((type, i) => i === index ? item : type) })
  return <form className="glass-card booking-settings" onSubmit={onSave}>
    <header className="section-tools booking-section-heading"><h2>{existing ? 'Edit booking page' : 'New booking page'}</h2>
      <button type="button" className="button secondary" onClick={onClose} disabled={busy}>Back to pages</button></header>
    <fieldset className="booking-editor" disabled={busy}>
      <section className="booking-editor-section">
        <h3>Link and hosts</h3>
        <div className="field-grid">
          <label>Page name<input required maxLength={100} value={draft.name} onChange={event => set({ name: event.target.value })} /></label>
          <label>Link address<input required maxLength={60} pattern="[a-z0-9]+(?:-[a-z0-9]+)*" value={draft.slug} onChange={event => set({ slug: event.target.value.toLowerCase() })} /></label>
          <label>Time zone<select value={draft.timeZone} onChange={event => set({ timeZone: event.target.value })}>{timeZones.map(zone => <option key={zone}>{zone}</option>)}</select></label>
          <label className="check-field"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} /> Publish booking page</label>
        </div>
        {user.role === 'ADMIN' && <fieldset className="booking-hosts"><legend>Hosts</legend>
          {staff.map(host => <label key={host.id} className="check-field">
            <input type="checkbox" checked={draft.hostIds.includes(host.id)} disabled={draft.hostIds.length >= 12 && !draft.hostIds.includes(host.id)}
              onChange={event => set({ hostIds: event.target.checked ? [...draft.hostIds, host.id] : draft.hostIds.filter(id => id !== host.id) })} />
            {host.name}
          </label>)}
        </fieldset>}
      </section>
      <section className="booking-editor-section">
        <h3>Weekly hours</h3>
        <div className="booking-days">{draft.days.map((hours, index) => <WeeklyHours key={bookingWeek[index]} label={bookingWeek[index]} hours={hours}
          update={item => set({ days: draft.days.map((day, i) => i === index ? item : day) })} />)}</div>
      </section>
      <section className="booking-editor-section">
        <h3>Booking rules</h3>
        <div className="field-grid">
          <label>Minimum notice (hours)<input type="number" required min={0} max={168} value={draft.noticeHours} onChange={event => set({ noticeHours: event.target.valueAsNumber })} /></label>
          <label>Booking window (days)<input type="number" required min={1} max={120} value={draft.windowDays} onChange={event => set({ windowDays: event.target.valueAsNumber })} /></label>
          <label className="check-field"><input type="checkbox" checked={draft.remindDay} onChange={event => set({ remindDay: event.target.checked })} /> Remind guests one day before</label>
          <label className="check-field"><input type="checkbox" checked={draft.remindHour} onChange={event => set({ remindHour: event.target.checked })} /> Remind guests one hour before</label>
          <label className="check-field"><input type="checkbox" checked={draft.syncGoogle} onChange={event => set({ syncGoogle: event.target.checked })} /> Sync bookings to Google Calendar</label>
          <label className="check-field"><input type="checkbox" checked={draft.respectGoogleBusy} onChange={event => set({ respectGoogleBusy: event.target.checked })} /> Block slots when the workspace Google Calendar is busy</label>
          {(draft.remindDay || draft.remindHour) && <>
            <label className="check-field"><input type="checkbox" checked={draft.remindEmail} onChange={event => set({ remindEmail: event.target.checked })} /> Send reminders by email</label>
            {(!user.accessRestrictions?.includes('communications') || user.role === 'ADMIN') && <>
              <label>WhatsApp reminder template<input value={draft.whatsappTemplate} maxLength={100} pattern="[a-z0-9_]+" onChange={event => set({ whatsappTemplate: event.target.value })} /></label>
              {draft.whatsappTemplate && <label>Template language<input required value={draft.whatsappLanguage} maxLength={6} pattern="[a-z]{2,3}(_[A-Z]{2})?" onChange={event => set({ whatsappLanguage: event.target.value })} /></label>}
            </>}
          </>}
        </div>
        {(draft.remindDay || draft.remindHour) && <p>Reminders use the workspace connections. WhatsApp uses an approved template with no variables and requires guest consent.</p>}
        {draft.syncGoogle && <p>Online bookings request a Meet link through the connected workspace calendar.</p>}
        {draft.respectGoogleBusy && <p>Allow availability access when connecting Google Calendar in Settings.</p>}
      </section>
      <section className="booking-editor-section">
        <div className="booking-section-heading"><h3>Appointment types</h3>
          <button type="button" className="button secondary" disabled={draft.types.length >= 12} onClick={() => set({ types: [...draft.types, newBookingType()] })}><Plus size={15} /> Add type</button></div>
        {draft.types.map((type, index) => <TypeEditor key={type.id} type={type} update={item => changeType(index, item)}
          remove={() => set({ types: draft.types.filter(item => item.id !== type.id) })} />)}
      </section>
      {error && <p role="alert" className="inline-error">{error}</p>}
      <footer className="calendar-actions">
        <button type="submit" className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save booking page'}</button>
        <button type="button" className="button secondary" onClick={onClose}>Cancel</button>
      </footer>
    </fieldset>
  </form>
}

function WeeklyHours({ label, hours, update }: { label: string; hours: BookingDay; update: (value: BookingDay) => void }) {
  return <div className="booking-day">
    <label className="check-field"><input type="checkbox" checked={hours.enabled} onChange={event => update({ ...hours, enabled: event.target.checked })} /> {label}</label>
    {hours.enabled && <div className="booking-time-fields">
      <label>From<input aria-label={`${label} from`} required type="time" value={hours.start} onChange={event => update({ ...hours, start: event.target.value })} /></label>
      <label>Until<input aria-label={`${label} until`} required type="time" value={hours.end} onChange={event => update({ ...hours, end: event.target.value })} /></label>
      <button className="button secondary" type="button" disabled={hours.breaks.length >= 5} onClick={() => update({ ...hours, breaks: [...hours.breaks, { start: '12:00', end: '13:00' }] })}>Add break</button>
    </div>}
    {hours.enabled && hours.breaks.map((gap, index) => <div className="booking-time-fields booking-break" key={index}>
      <label>Break from<input type="time" aria-label={`${label} break ${index + 1} from`} required value={gap.start} onChange={event => update({ ...hours, breaks: hours.breaks.map((item, i) => i === index ? { ...gap, start: event.target.value } : item) })} /></label>
      <label>Break until<input type="time" aria-label={`${label} break ${index + 1} until`} required value={gap.end} onChange={event => update({ ...hours, breaks: hours.breaks.map((item, i) => i === index ? { ...gap, end: event.target.value } : item) })} /></label>
      <button className="button secondary" type="button" onClick={() => update({ ...hours, breaks: hours.breaks.filter((_, i) => i !== index) })} aria-label={`Remove ${label} break ${index + 1}`}><Trash2 size={15} /></button>
    </div>)}
  </div>
}

function TypeEditor({ type, update, remove }: { type: BookingType; update: (value: BookingType) => void; remove: () => void }) {
  const set = (value: Partial<BookingType>) => update({ ...type, ...value })
  const [prefill, setPrefill] = useState<QuestionKind>('text')
  return <details className="booking-type" open>
    <summary>{type.name || 'Appointment type'} <small>{type.duration || '–'} min</small></summary>
    <div className="booking-type-content">
      <div className="field-grid">
        <label>Appointment name<input required value={type.name} maxLength={80} onChange={event => set({ name: event.target.value })} /></label>
        <label>Duration (minutes)<input required type="number" min={5} max={240} value={type.duration} onChange={event => set({ duration: event.target.valueAsNumber })} /></label>
        <label>Buffer after appointment (minutes)<input required type="number" min={0} max={120} value={type.buffer} onChange={event => set({ buffer: event.target.valueAsNumber })} /></label>
        <label>Calendar colour<input type="color" value={type.colour} onChange={event => set({ colour: event.target.value })} /></label>
        {type.modes.includes('In person') && <>
          <label>In-person location<select value={type.locationRule} onChange={event => set({ locationRule: event.target.value as BookingType['locationRule'] })}>
            <option value="office">Our office</option><option value="guest">Guest’s address</option><option value="choice">Guest can choose</option>
          </select></label>
          {type.locationRule !== 'guest' && <label>Office address<input maxLength={240} value={type.location} onChange={event => set({ location: event.target.value })} /></label>}
        </>}
        {type.modes.includes('Online') && <label className="full-field">Online meeting link<input type="url" maxLength={400} value={type.onlineLink} onChange={event => set({ onlineLink: event.target.value })} /></label>}
        <label className="check-field"><input type="checkbox" checked={type.enabled} onChange={event => set({ enabled: event.target.checked })} /> Accept bookings</label>
      </div>
      <fieldset className="booking-hosts"><legend>Meeting options</legend>{bookingModes.map(mode => <label className="check-field" key={mode}><input type="checkbox" checked={type.modes.includes(mode)}
        onChange={event => set({ modes: event.target.checked ? [...type.modes, mode] : type.modes.filter(value => value !== mode) })} /> {mode}</label>)}</fieldset>
      <fieldset className="booking-questions"><legend>Booking questions</legend>
        {type.questions.map(question => <QuestionEditor key={question.id} question={question}
          update={item => set({ questions: type.questions.map(current => current.id === item.id ? item : current) })}
          remove={() => set({ questions: type.questions.filter(item => item.id !== question.id) })} />)}
        <div className="booking-time-fields"><label>Question type<select value={prefill} onChange={event => setPrefill(event.target.value as QuestionKind)}>{bookingQuestionKinds.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <button type="button" className="button secondary" disabled={type.questions.length >= 15} onClick={() => set({ questions: [...type.questions,
            { id: crypto.randomUUID(), label: '', kind: prefill, required: false, options: [] },
          ] })}>Add question</button></div>
      </fieldset>
      <button type="button" className="text-button" onClick={remove}>Remove appointment type</button>
    </div>
  </details>
}

function QuestionEditor({ question, update, remove }: { question: BookingQuestion; update: (value: BookingQuestion) => void; remove: () => void }) {
  const [options, setOptions] = useState(question.options.join('\n'))
  return <div className="field-grid booking-question">
    <label>Question<input required value={question.label} maxLength={100} onChange={event => update({ ...question, label: event.target.value })} /></label>
    <label>Answer type<select value={question.kind} onChange={event => update({ ...question, kind: event.target.value as QuestionKind })}>{bookingQuestionKinds.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    {hasBookingChoices(question.kind) && <label className="full-field">Choices, one per line<textarea required rows={3} value={options} onChange={event => {
      setOptions(event.target.value)
      update({ ...question, options: event.target.value.split(/\r?\n/).map(value => value.trim()).filter(Boolean) })
    }} /></label>}
    <label className="check-field"><input type="checkbox" checked={question.required} onChange={event => update({ ...question, required: event.target.checked })} /> Required</label>
    <button type="button" className="text-button" onClick={remove}>Remove question</button>
  </div>
}
