import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock3 } from 'lucide-react'
import { request } from './api'
import { Dialog, Empty, Status } from './ui'
import { labelDate, type Entry } from './workspace'

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
type Workday = 'Off day' | 'Full day' | 'Half day'
type Policy = { days: { type: Workday; start: string; end: string; overnight: boolean }[]; grace: number; correctionLimit: number; correctionWindow: number; requireLocation: boolean; requirePhoto: boolean; inherited: boolean; version: string | null }
type Today = { status: string; checkIn?: string; checkOut?: string; workday: Workday; expectedStart: string; expectedEnd: string; minutesLate: number; requireLocation: boolean; requirePhoto: boolean; overnight?: boolean; date?: string }
type Correction = { id: string; title: string; data: { status: string; date: string; checkIn: string; checkOut: string; nextDay?: boolean; reason: string; note?: string } }
type Evidence = { location?: { latitude: number; longitude: number; accuracy: number }; picture?: { type: string; base64: string } }
const timeFormat = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })
const formatTime = (value: string) => timeFormat.format(new Date(value))
const asError = (cause: unknown) => cause instanceof Error ? cause.message : 'The attendance request failed'
const position = () => new Promise<GeolocationPosition>((resolve, reject) => {
  if (!navigator.geolocation) { reject(new Error('Location is unavailable in this browser')); return }
  navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error('Allow access to your location to check in')), { maximumAge: 0, timeout: 12_000 })
})

export function AttendanceToday({ token }: { token: string }) {
  const [photo, setPhoto] = useState<File>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [corrections, setCorrections] = useState(false)
  const attendance = useQuery({ queryKey: ['attendance', token], queryFn: () => request<Today>('/api/hr/attendance/me', token) })
  const data = attendance.data
  const status = data?.status || 'Not checked in'
  const action = status === 'Checked in' ? 'out' : 'in'
  const off = action === 'in' && data?.workday === 'Off day'
  async function clock() {
    setBusy(true)
    setError('')
    try {
      let body: FormData | undefined
      if (action === 'in' && (data?.requireLocation || data?.requirePhoto)) {
        body = new FormData()
        if (data.requirePhoto) {
          if (!photo) throw new Error('Attach a check-in photo')
          if (photo.size > 1_500_000) throw new Error('Choose a picture smaller than 1.5 MB')
          body.set('photo', photo)
        }
        if (data.requireLocation) {
          const { latitude, longitude, accuracy } = (await position()).coords
          body.set('location', JSON.stringify({ latitude, longitude, accuracy }))
        }
      }
      await request(`/api/hr/attendance/me/${action}`, token, { method: 'POST', body })
      await attendance.refetch()
      setPhoto(undefined)
    } catch (cause) { setError(asError(cause)) }
    finally { setBusy(false) }
  }
  return <>
    <section className="glass-card settings-card attendance-card">
      <span className="section-icon lemon"><Clock3 size={21} /></span><h2>Today’s attendance</h2>
      <Status value={status} />
      {data?.workday && <p>{data.workday}{data.workday !== 'Off day' && <> · {formatTime(data.expectedStart)} to {formatTime(data.expectedEnd)}{data.overnight ? ' next day' : ''}</>}</p>}
      {data?.overnight && data.date && <p>Shift date {labelDate(data.date)}</p>}
      {data?.checkIn && <p>Checked in at {formatTime(data.checkIn)}{data.minutesLate > 0 && <> · {data.minutesLate} minutes beyond the grace period</>}</p>}
      {data?.checkOut && <p>Checked out at {formatTime(data.checkOut)}</p>}
      {action === 'in' && status === 'Not checked in' && !off && <>
        {data?.requireLocation && <p>Your browser will ask for your location when you check in.</p>}
        {data?.requirePhoto && <label>Check-in photo<input type="file" accept="image/jpeg,image/png" capture="user" disabled={busy} onChange={event => setPhoto(event.target.files?.[0])} /></label>}
      </>}
      {(error || attendance.isError) && <p className="inline-error" role="alert">{error || attendance.error?.message}</p>}
      <div className="partner-invitation-buttons">
        <button type="button" className="button primary" disabled={busy || attendance.isError || attendance.isLoading || status === 'Checked out' || off} onClick={() => void clock()}>{status === 'Checked out' ? 'Attendance recorded' : off ? 'Off day' : action === 'out' ? 'Check out' : 'Check in'}</button>
        <button type="button" className="button secondary" onClick={() => setCorrections(value => !value)} aria-expanded={corrections}>Attendance corrections</button>
      </div>
    </section>
    {corrections && <AttendanceCorrections token={token} />}
  </>
}

export function AttendancePolicySettings({ token, entries }: { token: string; entries: Entry[] }) {
  const cache = useQueryClient()
  const [branch, setBranch] = useState('')
  const key = ['attendance-policy', token, branch]
  const endpoint = '/api/hr/attendance-policy' + (branch ? '?' + new URLSearchParams({ branch }) : '')
  const profile = useQuery({ queryKey: key, queryFn: () => request<Policy>(endpoint, token), enabled: Boolean(token) })
  const branches = entries.filter(row => row.type === 'org-branch' && row.data.status === 'Active').sort((a, b) => a.title.localeCompare(b.title))
  const [draft, setDraft] = useState<Policy>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const config = draft || profile.data
  if (!config) return <p role={profile.isError ? 'alert' : 'status'}>{!token ? 'Sign in to configure attendance.' : profile.isError ? profile.error.message : 'Loading the work week…'}</p>
  const setDay = (index: number, change: Partial<Policy['days'][number]>) => setDraft({ ...config, days: config.days.map((day, row) => row === index ? { ...day, ...change, ...(change.type === 'Off day' ? { start: day.start || '09:00', end: day.end || '18:00' } : {}) } : day) })
  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await request<Policy>(endpoint, token, { method: 'PUT', body: JSON.stringify(config) })
      cache.setQueryData(key, result)
      await cache.invalidateQueries({ queryKey: ['attendance', token] })
      setDraft(undefined)
      setNotice('Work-week settings saved.')
    } catch (cause) { setError(asError(cause)) }
    finally { setBusy(false) }
  }
  return <form className="glass-card report-filter-panel" onSubmit={save}>
    <div className="report-heading"><h2>Work week and attendance</h2><button className="button primary" disabled={!draft || busy}>Save settings</button></div>
    {branches.length > 0 && <div className="report-controls"><label>Policy for<select value={branch} disabled={busy} onChange={event => { setBranch(event.target.value); setDraft(undefined); setNotice(''); setError('') }}>
      <option value="">Workspace default</option>{branches.map(row => <option key={row.id} value={row.title}>{row.title}</option>)}
    </select></label></div>}
    {config.inherited && <p>This branch uses the workspace default. Saving changes creates a branch policy.</p>}
    <p>Check-in times follow Asia/Kolkata.</p>
    <div className="attendance-days">
      {config.days.map((day, index) => <fieldset key={weekdays[index]}>
        <legend>{weekdays[index]}</legend>
        <label>Day type<select value={day.type} onChange={event => setDay(index, { type: event.target.value as Workday })}><option>Full day</option><option>Half day</option><option>Off day</option></select></label>
        {day.type !== 'Off day' && <>
          <label>Starts<input type="time" value={day.start} onChange={event => setDay(index, { start: event.target.value })} required /></label>
          <label>Ends<input type="time" value={day.end} onChange={event => setDay(index, { end: event.target.value })} required /></label>
          <label className="check-field"><input type="checkbox" checked={day.overnight} onChange={event => setDay(index, { overnight: event.target.checked })} /> Ends the next day</label>
        </>}
      </fieldset>)}
    </div>
    <div className="report-controls">
      <label>Grace period (minutes)<input type="number" min={0} max={120} value={config.grace} onChange={event => setDraft({ ...config, grace: Number(event.target.value) })} required /></label>
      <label>Corrections per month<input type="number" min={0} max={31} value={config.correctionLimit} onChange={event => setDraft({ ...config, correctionLimit: Number(event.target.value) })} required /></label>
      <label>Correction window (days)<input type="number" min={1} max={60} value={config.correctionWindow} onChange={event => setDraft({ ...config, correctionWindow: Number(event.target.value) })} required /></label>
    </div>
    <label className="check-field"><input type="checkbox" checked={config.requireLocation} onChange={event => setDraft({ ...config, requireLocation: event.target.checked })} /> Require location for check-in</label>
    <label className="check-field"><input type="checkbox" checked={config.requirePhoto} onChange={event => setDraft({ ...config, requirePhoto: event.target.checked })} /> Require a photo for check-in</label>
    {error && <p role="alert" className="inline-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </form>
}

export function AttendanceCorrections({ token }: { token: string }) {
  const query = useQuery({ queryKey: ['attendance-corrections', token], queryFn: () => request<{ own: Correction[]; review: Correction[] }>('/api/hr/attendance-corrections', token), enabled: Boolean(token) })
  const cache = useQueryClient()
  const [selected, setSelected] = useState<Correction | 'new'>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  function open(value: Correction | 'new') { setSelected(value); setError(''); setNote('') }
  async function save(event?: FormEvent<HTMLFormElement>, status?: 'Approved' | 'Returned') {
    event?.preventDefault()
    const fields = event && Object.fromEntries(new FormData(event.currentTarget))
    if (!selected) return
    setError('')
    setBusy(true)
    try {
      const suffix = selected === 'new' ? '' : `/${encodeURIComponent(selected.id)}`
      await request(`/api/hr/attendance-corrections${suffix}`, token, { method: selected === 'new' ? 'POST' : 'PATCH', body: JSON.stringify(selected === 'new' ? { ...fields, nextDay: fields?.nextDay === 'on' } : { status, note }) })
      await Promise.all([query.refetch(), cache.invalidateQueries({ queryKey: ['records', token] }), cache.invalidateQueries({ queryKey: ['attendance', token] })])
      setSelected(undefined)
    } catch (cause) { setError(asError(cause)) }
    finally { setBusy(false) }
  }
  return <section className="glass-card report-panel">
    <div className="report-heading"><h2>Attendance corrections</h2><button type="button" className="button primary" disabled={!token} onClick={() => open('new')}>Request correction</button></div>
    {query.isError && <p role="alert" className="inline-error register-footnote">{query.error.message}</p>}
    {!query.data?.own.length && !query.data?.review.length && <Empty title={query.isFetching ? 'Loading corrections' : 'No attendance corrections'} />}
    {(['own', 'review'] as const).map(kind => Boolean(query.data?.[kind].length) && <section className="correction-list" key={kind}>
      <h3>{kind === 'own' ? 'My requests' : 'Awaiting your review'}</h3>
      <div className="table-scroll"><table><thead><tr><th>Date</th><th>Employee</th><th>Hours</th><th>Reason</th><th>Status</th></tr></thead><tbody>
        {query.data?.[kind].map(item => <tr key={item.id}><td>{labelDate(item.data.date)}</td><td>{item.title}</td><td>{item.data.checkIn} to {item.data.checkOut}{item.data.nextDay ? ' next day' : ''}</td><td>{item.data.reason}{item.data.note && <p>{item.data.note}</p>}</td>
          <td>{kind === 'review' ? <button type="button" className="text-button" onClick={() => open(item)}>Review</button> : <Status value={item.data.status} />}</td></tr>)}
      </tbody></table></div>
    </section>)}
    {selected && <Dialog title={selected === 'new' ? 'Request attendance correction' : `Review ${selected.title}`} onClose={() => { if (!busy) setSelected(undefined) }}>
      <form onSubmit={event => selected === 'new' ? void save(event) : event.preventDefault()}>
        <div className="dialog-body field-grid">
          {selected === 'new' ? <><label>Shift date<input name="date" type="date" required /></label><label>Check-in time<input name="checkIn" type="time" required /></label><label>Check-out time<input name="checkOut" type="time" required /></label><label className="check-field"><input type="checkbox" name="nextDay" /> Checked out the next day</label><label className="full-field">Reason<textarea name="reason" minLength={5} maxLength={500} required /></label></>
            : <><p className="full-field">{labelDate(selected.data.date)} · {selected.data.checkIn} to {selected.data.checkOut}{selected.data.nextDay ? ' next day' : ''}<br />{selected.data.reason}</p><label className="full-field">Review note<textarea value={note} onChange={event => setNote(event.target.value)} maxLength={500} /></label></>}
          {error && <p className="inline-error full-field" role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer"><button type="button" className="button secondary" disabled={busy} onClick={() => setSelected(undefined)}>Cancel</button>
          {selected === 'new' ? <button className="button primary" disabled={busy}>Submit request</button> : <><button type="button" className="button secondary" disabled={busy} onClick={() => void save(undefined, 'Returned')}>Return request</button><button type="button" className="button primary" disabled={busy} onClick={() => void save(undefined, 'Approved')}>Approve correction</button></>}</footer>
      </form>
    </Dialog>}
  </section>
}

export function AttendanceEvidence({ entry, token }: { entry: Entry; token: string }) {
  const [open, setOpen] = useState(false)
  const evidence = useQuery({ queryKey: ['attendance-evidence', token, entry.id], queryFn: () => request<Evidence>(`/api/hr/attendance-evidence/${encodeURIComponent(entry.id)}`, token), enabled: Boolean(token) && open, staleTime: 0, gcTime: 0, retry: false })
  if (!token || !(entry.data.photoRecorded || entry.data.locationRecorded)) return null
  return <div className="dialog-body booking-review-details">
    <button type="button" className="button secondary" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Hide check-in evidence' : 'View check-in evidence'}</button>
    {open && (evidence.isError ? <p role="alert" className="inline-error">{evidence.error.message}</p> : !evidence.data ? <p>Loading evidence…</p> : <>
      {evidence.data.location && <p>Location {evidence.data.location.latitude.toFixed(5)}, {evidence.data.location.longitude.toFixed(5)} · accuracy {Math.round(evidence.data.location.accuracy)} m</p>}
      {evidence.data.picture && <img className="attendance-photo" alt="Staff check-in evidence" src={`data:${evidence.data.picture.type};base64,${evidence.data.picture.base64}`} />}
    </>)}
  </div>
}
