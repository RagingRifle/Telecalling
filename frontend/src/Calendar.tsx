import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, ChevronLeft, ChevronRight, ExternalLink, Plus, Video } from 'lucide-react'
import { request } from './api'
import { Empty, Status } from './ui'
import { ProviderAppSetup } from './ProviderAppSetup'
import { asString, type Entry, type User } from './workspace'

const endpoint = '/api/google-calendar'
type Connection = { configured: boolean; connected: boolean; saved: boolean; calendar: string; supportsMeet: boolean; supportsFreeBusy: boolean; redirectUri?: string }
const describe = (cause: unknown) => cause instanceof Error ? cause.message : 'Google Calendar could not complete the request.'
const monthName = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' })
const dayName = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', weekday: 'short' })
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit' })
const localDateKey = (date: Date) => [date.getFullYear(), date.getMonth(), date.getDate()].join('-')
const sameMonth = (left: Date, right: Date) => left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth()
const monthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1)

export function GoogleCalendarSettings({ token, onNotice }: { token: string; onNotice: (message: string) => void }) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [setup, setSetup] = useState(false)
  const [availability, setAvailability] = useState<boolean>()
  const state = useQuery({ queryKey: ['google-calendar', token], enabled: Boolean(token), queryFn: () => request<Connection>(endpoint + '/status', token) })
  const connection = state.data
  const connect = async () => {
    setBusy(true); setError('')
    try {
      const { url } = await request<{ url: string }>(endpoint + '/connect', token, { method: 'POST', body: JSON.stringify({ checkAvailability: availability ?? connection?.supportsFreeBusy ?? false }) })
      window.location.assign(url)
    } catch (cause) { setError(describe(cause)); setBusy(false) }
  }
  const disconnect = async () => {
    setBusy(true); setError('')
    try {
      await request(endpoint + '/connection', token, { method: 'DELETE' })
      await client.invalidateQueries({ queryKey: ['google-calendar', token] })
      onNotice('Google Calendar disconnected')
    } catch (cause) { setError(describe(cause)) }
    finally { setBusy(false) }
  }
  return <section className="glass-card settings-card google-calendar-settings">
    <div className="integration-heading"><span className="section-icon mint"><CalendarDays size={21} aria-hidden="true" /></span>
      <div><h2>Google Calendar and Meet</h2><p>Use a shared Google calendar for CRM appointments and generate Meet links when scheduling online meetings.</p></div>
      {(!token || connection) && <Status value={!token ? 'Demo workspace' : connection?.connected ? 'Connected' : connection?.configured ? 'Ready to connect' : 'One-time setup'} />}
    </div>
    {connection?.connected && <p><b>{connection.calendar}</b> is the workspace calendar.{!connection.supportsMeet && ' Choose a Meet-enabled Google account to generate meeting links.'}</p>}
    {token && state.isPending && <p role="status">Loading the calendar connection…</p>}
    {token && state.isError && <p className="inline-error" role="alert">{state.error.message} <button type="button" className="text-button" onClick={() => void state.refetch()}>Retry</button></p>}
    {!token && <p>Explore the appointment calendar and schedule sample meetings in the demo workspace.</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {connection && <label className="check-field"><input type="checkbox" checked={availability ?? connection.supportsFreeBusy} onChange={event => setAvailability(event.target.checked)} disabled={busy} /> Allow booking pages to check calendar availability</label>}
    {token && connection && <div className="calendar-actions">
      <button type="button" className="button primary" disabled={busy} onClick={() => connection.configured ? void connect() : setSetup(true)}>{connection.connected ? 'Reconnect Google Calendar' : 'Connect Google Calendar'}</button>
      {connection.configured && <button type="button" className="text-button" disabled={busy} onClick={() => setSetup(true)}>Manage Google app</button>}
      {connection.saved && <button type="button" className="button secondary" disabled={busy} onClick={() => void disconnect()}>Disconnect</button>}
    </div>}
    {setup && <ProviderAppSetup provider="google" token={token} onClose={() => setSetup(false)} onSaved={() => { setSetup(false); void connect() }} />}
  </section>
}

export function GoogleCalendarCallback({ token }: { token: string }) {
  const [parameters] = useState(() => new URLSearchParams(window.location.search))
  const [error, setError] = useState('')
  const started = useRef(false)
  const returnUrl = '/?integration=calendar#settings'
  useEffect(() => {
    if (started.current) return
    started.current = true
    history.replaceState(null, '', window.location.pathname)
    const code = parameters.get('code')
    const state = parameters.get('state')
    if (!token || !code || !state) return
    void request(endpoint + '/complete', token, { method: 'POST', body: JSON.stringify({ code, state }) })
      .then(() => window.location.replace(returnUrl))
      .catch(cause => setError(describe(cause)))
  }, [parameters, returnUrl, token])
  const problem = error || (parameters.get('error') ? 'Google authorization was declined.' : !token ? 'Sign in as a workspace admin to connect Google Calendar.'
    : !parameters.get('code') || !parameters.get('state') ? 'Start the Google Calendar connection from Integrations.' : '')
  return <main className="public-page"><section className="glass-card settings-card google-calendar-return">
    <span className="section-icon mint"><CalendarDays size={22} aria-hidden="true" /></span>
    <h1>Google Calendar</h1>
    {problem ? <><p role="alert">{problem}</p><a className="button secondary" href={returnUrl}>Return to Integrations</a></> : <p role="status">Connecting your Google calendar…</p>}
  </section></main>
}

type CalendarView = 'Month' | 'Week' | 'Day'
const dayStart = (value: Date, offset = 0) => new Date(value.getFullYear(), value.getMonth(), value.getDate() + offset)
const weekStart = (value: Date) => dayStart(value, -((value.getDay() + 6) % 7))

export function AppointmentCalendar({ entries, people, user, onOpen, onAdd, onSettings, onGoogle }: {
  entries: Entry[]; people: User[]; user: User; onOpen: (record: Entry) => void
  onAdd?: (start?: Date) => void; onSettings: () => void; onGoogle?: () => void
}) {
  const now = new Date()
  const today = localDateKey(now)
  const [anchor, setAnchor] = useState(() => dayStart(new Date()))
  const [view, setView] = useState<CalendarView>('Month')
  const [owner, setOwner] = useState('')
  const [answer, setAnswer] = useState('')
  const month = monthStart(anchor)
  const records = new Map<string, { record: Entry; date: Date }[]>()
  for (const record of entries) {
    if (record.type !== 'appointments') continue
    if (owner && (record.ownerId || record.data.ownerId) !== owner) continue
    if (answer.trim() && (!Array.isArray(record.data.bookingAnswers) || !record.data.bookingAnswers.some(value => value.toLowerCase().includes(answer.trim().toLowerCase())))) continue
    const date = new Date(asString(record.data.due))
    if (!Number.isFinite(date.valueOf())) continue
    const key = localDateKey(date)
    const day = records.get(key) || []
    day.push({ record, date })
    records.set(key, day)
  }
  const firstDay = (month.getDay() + 6) % 7
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate()
  const from = view === 'Month' ? weekStart(month) : view === 'Week' ? weekStart(anchor) : anchor
  const length = view === 'Month' ? Math.ceil((firstDay + daysInMonth) / 7) * 7 : view === 'Week' ? 7 : 1
  const cells = Array.from({ length }, (_, index) => {
    const date = dayStart(from, index)
    const day = [...(records.get(localDateKey(date)) || [])].sort((a, b) => a.date.valueOf() - b.date.valueOf())
    return { date, day }
  })
  const agenda = cells.filter(({ date, day }) => (view !== 'Month' || sameMonth(date, month)) && day.length)
  const title = view === 'Month' ? monthName.format(month) : view === 'Week' ? `${dayName.format(from)} – ${dayName.format(dayStart(from, 6))}` : dayName.format(anchor)
  const navigate = (offset: number) => setAnchor(value => view === 'Month' ? new Date(value.getFullYear(), value.getMonth() + offset, 1) : dayStart(value, offset * (view === 'Week' ? 7 : 1)))
  const event = ({ record, date }: { record: Entry; date: Date }) => <button key={record.id} type="button" className="calendar-event" data-cancelled={record.data.status === 'Cancelled'}
    style={typeof record.data.bookingColour === 'string' ? { borderInlineStartColor: record.data.bookingColour } : undefined} onClick={() => onOpen(record)}>
    {record.data.googleMeet === true && record.data.status !== 'Cancelled' && <Video size={13} aria-hidden="true" />}<time dateTime={date.toISOString()}>{clock.format(date)}</time><span>{record.title}</span>
  </button>
  return <section className="glass-card appointment-calendar">
    <header className="calendar-toolbar">
      <div className="calendar-month">
        <div className="calendar-actions"><button type="button" className="icon-button" aria-label={`Previous ${view.toLowerCase()}`} onClick={() => navigate(-1)}><ChevronLeft size={18} /></button>
          <button type="button" className="icon-button" aria-label={`Next ${view.toLowerCase()}`} onClick={() => navigate(1)}><ChevronRight size={18} /></button></div>
        <h2 aria-live="polite">{title}</h2>
      </div>
      <div className="calendar-actions">
        <button type="button" className="button secondary" onClick={() => setAnchor(dayStart(new Date()))}>Today</button>
        <button type="button" className="button secondary" onClick={onSettings}><CalendarDays size={16} /> Booking pages</button>
        {onGoogle && <button type="button" className="button secondary" onClick={onGoogle}>Google Calendar connection</button>}
        {onAdd && <button type="button" className="button primary" onClick={() => onAdd(view === 'Day' ? new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 9) : undefined)}><Plus size={16} /> Add appointment</button>}
      </div>
    </header>
    <div className="calendar-actions calendar-filter-bar">
      <div className="calendar-actions" role="group" aria-label="Calendar view">{(['Day', 'Week', 'Month'] as const).map(option => <button key={option}
        type="button" className={`button ${option === view ? 'primary' : 'secondary'}`} aria-pressed={option === view} onClick={() => setView(option)}>{option}</button>)}</div>
      <label className="calendar-filter">Assignee<select value={owner} onChange={event => setOwner(event.target.value)}>
        <option value="">Everyone</option><option value={user.id}>Mine</option>{people.filter(person => person.id !== user.id && person.role !== 'PARTNER' && person.role !== 'HR').map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <label className="calendar-filter">Booking answers<input type="search" value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Filter answers" /></label>
    </div>
    <div className="calendar-grid" data-calendar-view={view.toLowerCase()} aria-label={title + ' appointment calendar'}>
      {view !== 'Day' && ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(day => <span className="calendar-weekday" key={day}>{day}</span>)}
      {cells.map(({ date, day }) => <div className="calendar-day" key={localDateKey(date)} data-current={view !== 'Month' || sameMonth(date, month)}>
        <button className="text-button" type="button" aria-label={`Open ${dayName.format(date)}`} onClick={() => { setAnchor(date); setView('Day') }}>
          <time dateTime={date.toLocaleDateString('sv-SE')} aria-current={localDateKey(date) === today ? 'date' : undefined}>{view === 'Day' ? dayName.format(date) : date.getDate()}</time>
        </button>
        {day.map(event)}
      </div>)}
    </div>
    <div className="calendar-agenda">
      {agenda.length ? agenda.map(({ date, day }) => <section key={localDateKey(date)}><h3>{dayName.format(date)}</h3>{day.map(event)}</section>)
        : <Empty title={`No appointments this ${view.toLowerCase()}`} icon={<CalendarDays size={22} />} />}
    </div>
  </section>
}

function providerLink(value: string, host: string) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && (url.hostname === host || host === 'calendar.google.com' && url.hostname === 'www.google.com' && url.pathname.startsWith('/calendar/')) ? url.href : ''
  } catch { return '' }
}

export function AppointmentGoogleDetails({ record, token, onRetry, busy }: { record: Entry; token: string; onRetry: () => void; busy: boolean }) {
  const status = asString(record.data.googleCalendarStatus)
  const calendar = providerLink(asString(record.data.googleCalendarUrl), 'calendar.google.com')
  const meet = providerLink(asString(record.data.googleMeetUrl), 'meet.google.com')
  const retry = status === 'Sync needed' || status === 'Meet link pending' || status === 'Syncing'
  const active = record.data.status !== 'Cancelled'
  if (!status) return null
  return <div className="dialog-body appointment-google-details">
    <div className="calendar-actions"><Status value={status} />
      {active && meet && <a className="button primary" href={meet} target="_blank" rel="noreferrer"><Video size={16} /> Join Google Meet</a>}
      {active && calendar && <a className="button secondary" href={calendar} target="_blank" rel="noreferrer"><ExternalLink size={15} /> Open in Google Calendar</a>}
      {token && retry && <button type="button" className="button secondary" disabled={busy} onClick={onRetry}>{status === 'Meet link pending' ? 'Refresh Meet link' : 'Retry Google sync'}</button>}
    </div>
    {record.data.googleCalendarError && <p className="inline-error" role="alert">{record.data.googleCalendarError}</p>}
  </div>
}
