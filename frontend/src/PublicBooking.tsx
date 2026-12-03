import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, CheckCircle2 } from 'lucide-react'
import { ApiError, request } from './api'
import type { BookingConfirmation, BookingLocation, BookingMode, BookingQuestion, PublicBookingPage } from './booking'
import { Brand, Empty } from './ui'

type Answer = string | string[]
type BookingDraft = {
  requestId: string; date: string; start: string; typeId: string; mode: BookingMode
  name: string; email: string; phone: string; answers: Record<string, Answer>
  locationChoice: BookingLocation; address: string; whatsappConsent: boolean
}
const localTime = (timeZone: string) => new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
const localDateTime = (timeZone: string) => new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })

type ManageBooking = BookingConfirmation & { canCancel: boolean; dates?: PublicBookingPage['dates'] }

export function PublicBookingManagement({ id }: { id: string }) {
  const endpoint = `/public/booking-management/${encodeURIComponent(id)}`
  const [key] = useState(() => window.location.hash.slice(1))
  const headers = { Authorization: 'Booking ' + key }
  const cache = useQueryClient()
  const queryKey = ['booking-management', id, key]
  const booking = useQuery({ queryKey, queryFn: ({ signal }) => request<ManageBooking>(endpoint, '', { signal, headers }), retry: false })
  const [action, setAction] = useState<'cancel' | 'reschedule'>()
  const [date, setDate] = useState('')
  const [start, setStart] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const slots = useQuery({
    queryKey: ['booking-management-slots', id, key, date], enabled: action === 'reschedule' && Boolean(date),
    queryFn: ({ signal }) => request<string[]>(endpoint + '/slots?' + new URLSearchParams({ date }), '', { signal, headers }), retry: false,
  })
  const current = booking.data
  const choose = (next: typeof action) => { setError(''); setNotice(''); setAction(next); setStart(''); setDate(current?.dates?.start || '') }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!action || busy) return
    setBusy(true); setError('')
    try {
      const updated = await request<ManageBooking>(endpoint, '', { method: 'POST', headers, body: JSON.stringify({ action, date, start }) })
      cache.setQueryData(queryKey, updated)
      void cache.invalidateQueries({ queryKey: ['booking-management-slots', id] })
      setAction(undefined)
      setNotice(action === 'cancel' ? 'Appointment cancelled.' : 'Appointment rescheduled.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the booking')
      if (action === 'reschedule') void slots.refetch()
    } finally { setBusy(false) }
  }
  return <main className="public-page public-booking">
    <section className="glass-card public-booking-card">
      <header className="public-booking-header"><Brand /><h1>Manage your appointment</h1></header>
      {booking.isPending && <p role="status">Loading appointment…</p>}
      {booking.isError && <Empty title="Booking unavailable" description={booking.error.message} />}
      {current && <section className="booking-confirmation">
        <h2>{current.name}</h2><p>{current.status} · {localDateTime(current.timeZone).format(new Date(current.start))}</p>
        <p>{[current.mode, current.host, current.location].filter(Boolean).join(' · ')}</p>
        {current.meetingUrl && current.status === 'Scheduled' && <p><a href={current.meetingUrl} rel="noreferrer">Join meeting</a></p>}
        {notice && <p role="status">{notice}</p>}
        {!action && <div className="calendar-actions">
          {current.dates && <button type="button" className="button primary" onClick={() => choose('reschedule')}>Reschedule</button>}
          {current.canCancel && <button type="button" className="button secondary" onClick={() => choose('cancel')}>Cancel appointment</button>}
          {current.status === 'Scheduled' && <button type="button" className="button secondary" onClick={() => downloadEvent(current)}>Add to calendar</button>}
        </div>}
        {action && <form onSubmit={save}>
          {action === 'cancel' && <p>Cancel this appointment and release its time slot?</p>}
          {action === 'reschedule' && current.dates && <div className="field-grid">
            <label>New date<input type="date" min={current.dates.start} max={current.dates.end} required value={date} onChange={event => { setDate(event.target.value); setStart('') }} /></label>
            <label>New time<select required value={start} disabled={!slots.data?.length} onChange={event => setStart(event.target.value)}>
              <option value="">Select a time</option>{slots.data?.map(item => <option key={item} value={item}>{localTime(current.timeZone).format(new Date(item))}</option>)}
            </select></label>
            {slots.isFetching && <p role="status">Checking times…</p>}
            {slots.data?.length === 0 && <p>No times available on this date.</p>}
            {slots.isError && <p role="alert">{slots.error.message}</p>}
          </div>}
          {error && <p className="inline-error" role="alert">{error}</p>}
          <div className="calendar-actions">
            <button className="button primary" disabled={busy || action === 'reschedule' && !slots.data?.includes(start)}>{busy ? 'Saving…' : action === 'cancel' ? 'Confirm cancellation' : 'Confirm new time'}</button>
            <button type="button" className="button secondary" onClick={() => choose(undefined)} disabled={busy}>Back</button>
          </div>
        </form>}
      </section>}
    </section>
  </main>
}

export function PublicBooking({ id, slug }: { id: string; slug: string }) {
  const endpoint = `/public/bookings/${encodeURIComponent(id)}/${encodeURIComponent(slug)}`
  const page = useQuery({ queryKey: ['public-booking', id, slug], queryFn: ({ signal }) => request<PublicBookingPage>(endpoint, '', { signal }), retry: false })
  return <main className="public-page public-booking">
    <section className="glass-card public-booking-card" style={page.data?.accent ? { borderTop: `4px solid ${page.data.accent}` } : undefined}>
      <header className="public-booking-header"><Brand /><span className="section-icon lemon"><CalendarDays size={20} /></span>
        <h1>{page.data?.name || 'Book an appointment'}</h1>{page.data?.company && <p>{page.data.company}</p>}</header>
      {page.isPending && <p className="booking-note" role="status">Loading booking page…</p>}
      {page.isError && <Empty title="Booking page unavailable" description={page.error.message} />}
      {page.data && <BookingForm page={page.data} endpoint={endpoint} />}
      {page.data && (page.data.supportEmail || page.data.supportPhone) && <footer className="public-booking-support"><span>Booking support</span>{page.data.supportEmail && <a href={`mailto:${page.data.supportEmail}`}>{page.data.supportEmail}</a>}{page.data.supportPhone && <span>{page.data.supportPhone}</span>}</footer>}
    </section>
  </main>
}

function BookingForm({ page, endpoint }: { page: PublicBookingPage; endpoint: string }) {
  const [typeId, setType] = useState(page.types[0]?.id || '')
  const [date, setDate] = useState(page.dates.start)
  const [start, setStart] = useState('')
  const [mode, setMode] = useState<BookingMode>(page.types[0]?.modes[0] ?? 'In person')
  const [answers, setAnswers] = useState<Record<string, Answer>>({})
  const [location, setLocation] = useState<BookingLocation>('office')
  const [address, setAddress] = useState('')
  const [whatsappConsent, setWhatsappConsent] = useState(false)
  const [contact, setContact] = useState({ name: '', email: '', phone: '' })
  const [review, setReview] = useState<BookingDraft>()
  const [confirmation, setConfirmation] = useState<BookingConfirmation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const type = page.types.find(item => item.id === typeId)
  const locationChoice = type?.locationRule === 'choice' ? location : type?.locationRule ?? 'office'
  const times = useQuery({
    queryKey: ['public-booking-slots', endpoint, date, typeId], enabled: Boolean(typeId && date && !confirmation),
    queryFn: ({ signal }) => request<string[]>(endpoint + '/slots?' + new URLSearchParams({ date, typeId }), '', { signal }), retry: false,
  })
  const formattedTime = localTime(page.timeZone)
  const formattedDate = localDateTime(page.timeZone)
  const prepare = (event: FormEvent) => {
    event.preventDefault()
    setError('')
    if (!times.data?.includes(start)) { setError('Choose an available time'); return }
    const missing = type?.questions.find(question => question.required && !answers[question.id]?.length)
    if (missing) { setError(`Answer “${missing.label}”`); return }
    setReview({ typeId, date, start, mode, answers, ...contact, locationChoice,
      address: mode === 'In person' && locationChoice === 'guest' ? address : '', whatsappConsent, requestId: crypto.randomUUID() })
  }
  const confirm = async () => {
    if (!review || busy) return
    setBusy(true); setError('')
    try {
      const result = await request<BookingConfirmation>(endpoint, '', { method: 'POST', body: JSON.stringify(review) })
      setConfirmation(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to book this appointment')
      if (cause instanceof ApiError && cause.status === 409) {
        setReview(undefined); setStart(''); void times.refetch()
      }
    } finally { setBusy(false) }
  }
  if (confirmation) return <section className="booking-confirmation">
    <CheckCircle2 size={29} aria-hidden="true" /><h2>{confirmation.status === 'Cancelled' ? 'Appointment cancelled' : 'Appointment booked'}</h2>
    <p>{confirmation.name} · {formattedDate.format(new Date(confirmation.start))}</p>
    <p>{confirmation.mode}{confirmation.location ? ` · ${confirmation.location}` : ''}{confirmation.host ? ` · ${confirmation.host}` : ''}</p>
    {confirmation.meetingUrl && <p><a href={confirmation.meetingUrl} target="_blank" rel="noreferrer">Join meeting</a></p>}
    <small>Booking reference {confirmation.reference}</small>
    {confirmation.manageKey && <a className="button secondary" href={`/booking-manage/${encodeURIComponent(confirmation.reference)}#${confirmation.manageKey}`}>Manage appointment</a>}
    {confirmation.status !== 'Cancelled' && <button type="button" className="button secondary" onClick={() => downloadEvent(confirmation)}>Add to calendar</button>}
  </section>
  if (!type) return <Empty title="No appointment types are currently available" />
  if (review) return <section className="booking-confirmation">
    <h2>Review your appointment</h2>
    <dl><dt>Appointment</dt><dd>{type.name} · {type.duration} min</dd><dt>Starts</dt><dd>{formattedDate.format(new Date(review.start))}</dd>
      <dt>Meeting method</dt><dd>{review.mode}</dd><dt>Name</dt><dd>{review.name}</dd><dt>Email</dt><dd>{review.email}</dd>
      {review.address && <><dt>Meeting address</dt><dd>{review.address}</dd></>}
      {review.phone && <><dt>Phone</dt><dd>{review.phone}</dd></>}
      {type.questions.filter(question => review.answers[question.id]?.length).map(question => {
        const answer = review.answers[question.id]
        return <div key={question.id}><dt>{question.label}</dt><dd>{Array.isArray(answer) ? answer.join(', ') : answer}</dd></div>
      })}
    </dl>
    {error && <p role="alert" className="inline-error">{error}</p>}
    <div className="calendar-actions">
      <button type="button" className="button primary" onClick={() => void confirm()} disabled={busy}>{busy ? 'Booking…' : 'Confirm appointment'}</button>
      <button type="button" className="button secondary" onClick={() => { setReview(undefined); setError('') }} disabled={busy}>Edit details</button>
    </div>
  </section>
  return <form className="public-booking-form" onSubmit={prepare}>
    <div className="field-grid">
      <label>Appointment type<select value={typeId} onChange={event => {
        const selected = page.types.find(item => item.id === event.target.value)
        if (selected) { setType(selected.id); setMode(selected.modes[0]); setStart(''); setAnswers({}) }
      }}>{page.types.map(item => <option key={item.id} value={item.id}>{item.name} · {item.duration} min</option>)}</select></label>
      <label>Meeting method<select value={mode} onChange={event => setMode(event.target.value as BookingMode)}>{type.modes.map(value => <option key={value}>{value}</option>)}</select></label>
      {mode === 'In person' && type.locationRule === 'choice' && <label>Meeting location<select value={location} onChange={event => setLocation(event.target.value as BookingLocation)}>
        <option value="office">Their office</option><option value="guest">My address</option>
      </select></label>}
      {mode === 'In person' && locationChoice === 'guest' && <label className="full-field">Meeting address<input required maxLength={240} value={address} onChange={event => setAddress(event.target.value)} /></label>}
      <label>Date<input type="date" required min={page.dates.start} max={page.dates.end} value={date} onChange={event => { setDate(event.target.value); setStart('') }} /></label>
      <label>Time<select value={start} required onChange={event => setStart(event.target.value)} disabled={!times.data?.length}>
        <option value="">Select a time</option>{times.data?.map(time => <option key={time} value={time}>{formattedTime.format(new Date(time))}</option>)}
      </select></label>
      <p className="full-field booking-time-zone">Shown in {page.timeZone}. {times.isFetching ? 'Checking availability…' : date && times.data?.length === 0 ? 'No times available on this date. Choose another day.' : ''}</p>
      {times.isError && <p role="alert" className="inline-error full-field">{times.error.message} <button type="button" className="text-button" onClick={() => void times.refetch()}>Retry</button></p>}
      <label>Full name<input autoComplete="name" required maxLength={120} value={contact.name} onChange={event => setContact({ ...contact, name: event.target.value })} /></label>
      <label>Email<input autoComplete="email" type="email" required maxLength={254} value={contact.email} onChange={event => setContact({ ...contact, email: event.target.value })} /></label>
      <label>Phone {mode !== 'Phone call' && !whatsappConsent && '(optional)'}<input autoComplete="tel" type="tel" maxLength={28} required={mode === 'Phone call' || whatsappConsent}
        placeholder={whatsappConsent ? 'Include the country code' : undefined} value={contact.phone} onChange={event => setContact({ ...contact, phone: event.target.value })} /></label>
      {page.whatsappReminders && <label className="check-field"><input type="checkbox" checked={whatsappConsent} onChange={event => setWhatsappConsent(event.target.checked)} /> Send me WhatsApp reminders</label>}
      {type.questions.map(question => <QuestionField key={question.id} question={question} value={answers[question.id]}
        update={answer => setAnswers(current => ({ ...current, [question.id]: answer }))} />)}
    </div>
    {error && <p role="alert" className="inline-error">{error}</p>}
    <button type="submit" className="button primary" disabled={!start}>Review booking</button>
  </form>
}

function QuestionField({ question, value, update }: { question: BookingQuestion; value?: Answer; update: (answer: Answer) => void }) {
  const label = question.label + (question.required ? ' (required)' : '')
  const string = typeof value === 'string' ? value : ''
  if (question.kind === 'multiple' || question.kind === 'single') {
    const multiple = question.kind === 'multiple'
    const selected = Array.isArray(value) ? value : []
    return <fieldset className="booking-choices"><legend>{label}</legend>{question.options.map(option => <label key={option} className="check-field">
      <input name={question.id} type={multiple ? 'checkbox' : 'radio'} required={!multiple && question.required}
        checked={multiple ? selected.includes(option) : string === option}
        onChange={event => update(multiple ? event.target.checked ? [...selected, option] : selected.filter(item => item !== option) : option)} /> {option}
    </label>)}</fieldset>
  }
  return <label className={question.kind === 'long' ? 'full-field' : ''}>{label}
    {question.kind === 'dropdown' ? <select value={string} required={question.required} onChange={event => update(event.target.value)}>
      <option value="">Choose an option</option>{question.options.map(option => <option key={option}>{option}</option>)}</select>
      : question.kind === 'long' ? <textarea value={string} required={question.required} maxLength={2000} rows={3} onChange={event => update(event.target.value)} />
        : <input value={string} required={question.required} maxLength={question.kind === 'phone' ? 28 : 254}
          type={question.kind === 'phone' ? 'tel' : ['number', 'date', 'email'].includes(question.kind) ? question.kind : 'text'}
          step={question.kind === 'number' ? 'any' : undefined} onChange={event => update(event.target.value)} />}
  </label>
}

function downloadEvent(event: BookingConfirmation) {
  const escape = (value: string) => value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[,;]/g, '\\$&')
  const stamp = (value: string) => new Date(value).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const calendar = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CRM//Appointments//EN', 'BEGIN:VEVENT',
    'UID:' + escape(event.reference), 'DTSTAMP:' + stamp(new Date().toISOString()), 'DTSTART:' + stamp(event.start),
    'DTEND:' + stamp(event.end), 'SUMMARY:' + escape(event.name),
    'LOCATION:' + escape(event.meetingUrl || event.location || event.mode), 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')
  const url = URL.createObjectURL(new Blob([calendar], { type: 'text/calendar;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url; anchor.download = 'appointment.ics'; anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
}
