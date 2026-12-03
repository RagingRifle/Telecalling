import { useEffect, useState } from 'react'
import { Alert, Text, View } from 'react-native'
import { json } from './api'
import { addDays, asString, dateText, dayKey, days, editableHr, errorText, owned, rangeText, recordId, status, timeText, types, weekStart, type Entry } from './model'
import { PeriodControl } from './Screens'
import { Button, Chips, Empty, ErrorText, Glass, Muted, Row, Title, choices, styles } from './ui'
import { useRemote, useWorkspace } from './workspace'

const correctionsPath = '/api/hr/attendance-corrections'
const submitWeekPath = '/api/hr/self/timesheets/submit-week'
const hoursFor = (rows: Entry[]) => rows.reduce((sum, row) => sum + (Number(row.data.hours) || 0), 0)
const hourLabel = (hours: number) => Number(hours.toFixed(2)).toString()
const readableDay = (day: string) => dateText(day, { weekday: 'short', day: 'numeric', month: 'short' })
const leaveKinds = ['Annual', 'Sick', 'Unpaid', 'Other']
const approvedFor = (leave: Entry[], day: string) => leave.some(row => status(row) === 'Approved' && asString(row.data.start) <= day && asString(row.data.end) >= day)

export function useLeaveRequest() {
  const w = useWorkspace()
  return () => w.edit({
    title: 'Request leave', button: 'Send request', values: { start: dayKey(), end: dayKey(), kind: 'Annual' },
    fields: [
      { key: 'kind', label: 'Leave type', type: 'choice', choices: leaveKinds, required: true },
      { key: 'start', label: 'First day (YYYY-MM-DD)', required: true },
      { key: 'end', label: 'Last day (YYYY-MM-DD)', required: true },
      { key: 'notes', label: 'Notes', type: 'multiline' },
    ],
    submit: async data => {
      const start = asString(data.start)
      const end = asString(data.end)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) throw new Error('Enter a valid date range in YYYY-MM-DD format.')
      await w.save({ type: 'leave', title: asString(data.kind) + ' leave', data: { ...data, employeeId: w.user.id, status: 'Requested' } }, true)
    },
  })
}

export function useCorrection(onSaved?: () => void) {
  const w = useWorkspace()
  return (date = dayKey()) => w.edit({
    title: 'Request attendance correction', button: 'Send request', values: { date, nextDay: false },
    fields: [
      { key: 'date', label: 'Attendance date (YYYY-MM-DD)', required: true },
      { key: 'checkIn', label: 'Check-in (HH:mm)', required: true },
      { key: 'checkOut', label: 'Check-out (HH:mm)', required: true },
      { key: 'nextDay', label: 'Checked out the next day', type: 'toggle' },
      { key: 'reason', label: 'Reason', type: 'multiline', required: true },
    ],
    submit: async data => {
      if (w.demo) await w.save({ type: 'attendance-correction', title: w.user.name, data: { ...data, status: 'Pending', employeeId: w.user.id } })
      else await w.call(correctionsPath, json('POST', data))
      onSaved?.()
    },
  })
}

function TeamCalendarLink() {
  const { go } = useWorkspace()
  return <Glass><Row title="Team calendar" subtitle="Approved leave dates" icon="people-outline" onPress={() => go('Team calendar')} /></Glass>
}

export function AttendanceScreen() {
  const w = useWorkspace()
  const correct = useCorrection()
  const [period, setPeriod] = useState('Week')
  const [focus, setFocus] = useState(dayKey())
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [instant, setInstant] = useState(Date.now)
  const today = dayKey()
  const attendance = w.attendance
  useEffect(() => {
    if (attendance?.status !== 'Checked in') return
    setInstant(Date.now())
    const timer = setInterval(() => setInstant(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [attendance?.status])
  const clocked = attendance?.checkIn ? Math.max(0, Math.floor(((attendance.checkOut ? Date.parse(attendance.checkOut) : instant) - Date.parse(attendance.checkIn)) / 1000)) : 0
  const elapsed = [Math.floor(clocked / 3600), Math.floor(clocked / 60) % 60, clocked % 60].map(value => String(value).padStart(2, '0')).join(':')
  const month = (offset: number) => dayKey(new Date(Date.UTC(Number(focus.slice(0, 4)), Number(focus.slice(5, 7)) - 1 + offset, 1, 12)))
  const first = period === 'Week' ? weekStart(focus) : month(0)
  const last = period === 'Week' ? addDays(first, 6) : addDays(month(1), -1)
  const count = period === 'Week' ? 7 : Number(last.slice(-2))
  const rows = types(w.entries, 'hr-attendance').filter(row => owned(row, w.user))
  const move = (direction: number) => setFocus(period === 'Week' ? addDays(focus, direction * 7) : month(direction))
  return <>
    <Glass tone="mint" style={styles.panel} blur>
      <Muted>{attendance?.date && attendance.date !== today ? 'Shift date · ' + dateText(attendance.date) : 'Today'}</Muted>
      <Text style={styles.metric}>{elapsed}</Text><Muted>Hours worked · {attendance?.status || 'Loading attendance'}</Muted>
      <View style={styles.line} />
      <Row title="Checked in" right={timeText(attendance?.checkIn)} />
      {attendance?.checkOut && <Row title="Checked out" right={timeText(attendance.checkOut)} />}
      <Row title="Shift" right={attendance?.workday === 'Off day' ? 'Off day' : timeText(attendance?.expectedStart) + ' – ' + timeText(attendance?.expectedEnd)} />
      {attendance?.status === 'Not checked in' && attendance.workday !== 'Off day' && (attendance.requireLocation || attendance.requirePhoto) && <Muted>Check-in requires {[attendance.requireLocation && 'your location', attendance.requirePhoto && 'a photo'].filter(Boolean).join(' and ')}.</Muted>}
      <ErrorText>{error || w.attendanceError || w.hrError}</ErrorText>
      <Button label={attendance?.status === 'Checked in' ? 'Check out' : attendance?.status === 'Checked out' ? 'Attendance recorded' : attendance?.workday === 'Off day' ? 'Off day' : 'Check in'} busy={busy} disabled={!attendance || attendance.status === 'Checked out' || attendance.workday === 'Off day'} onPress={() => {
        setBusy(true); setError('')
        void w.clock().catch(cause => setError(errorText(cause))).finally(() => setBusy(false))
      }} icon="finger-print-outline" />
    </Glass>
    <Title small>History</Title>
    <Chips options={choices(['Week', 'Month'])} value={period} onChange={setPeriod} />
    <PeriodControl label={rangeText(first, last)} previous={() => move(-1)} next={() => move(1)} />
    <Glass>{days(first, count).filter(day => day <= today).reverse().map(day => {
      const entry = rows.find(row => (asString(row.data.date) || dayKey(asString(row.data.checkIn))) === day)
      const shiftStatus = entry ? status(entry) : day === attendance?.date ? attendance.status : w.workdays[days(weekStart(day), 7).indexOf(day)] === 'Off day' ? 'Off day' : 'No check-in'
      return <View key={day}><Row title={readableDay(day)} subtitle={shiftStatus + (entry?.data.checkIn ? ' · ' + timeText(asString(entry.data.checkIn)) : '')} onPress={() => correct(day)} /><View style={styles.line} /></View>
    })}{first > today && <Empty icon="calendar-outline" title="No attendance for this period" />}</Glass>
  </>
}

export function Leave() {
  const w = useWorkspace()
  const add = useLeaveRequest()
  const year = dayKey().slice(0, 4)
  const rows = types(w.entries, 'leave').filter(row => owned(row, w.user))
  const thisYear = rows.filter(row => asString(row.data.start) <= year + '-12-31' && asString(row.data.end) >= year + '-01-01')
  const daysApproved = (kind: string) => {
    const approved = thisYear.filter(row => row.data.kind === kind && status(row) === 'Approved')
    return days(year + '-01-01', 366).filter(day => day.startsWith(year) && approvedFor(approved, day)).length
  }
  return <>
    <ErrorText>{w.hrError}</ErrorText>
    <Glass style={styles.panel} tone="lemon" blur><Title small>Leave taken in {year}</Title><Muted>Approved calendar days by leave type</Muted>
      {leaveKinds.map(kind => <Row key={kind} title={kind + ' leave'} right={String(daysApproved(kind)) + ' days'} />)}
    </Glass>
    <Button label="Request leave" icon="add" onPress={add} />
    <Title small>Your requests</Title>
    <Glass>{rows.length ? rows.map(row => <Row key={row.id} title={row.title} subtitle={rangeText(asString(row.data.start), asString(row.data.end))} right={status(row)} onPress={() => w.detail(row)} />)
      : <Empty icon="sunny-outline" title="No leave requested yet" />}</Glass>
    <TeamCalendarLink />
  </>
}

export function Timesheets() {
  const w = useWorkspace()
  const [start, setStart] = useState(() => weekStart(dayKey()))
  const [expanded, setExpanded] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const today = dayKey()
  const dates = days(start, 7)
  const current = types(w.entries, 'timesheet').filter(row => owned(row, w.user) && dates.includes(asString(row.data.start)))
  const leave = types(w.entries, 'leave').filter(row => owned(row, w.user))
  const ownRows = (date: string) => current.filter(row => row.data.start === date)
  const required = dates.filter((date, index) => w.workdays[index] !== 'Off day' && !approvedFor(leave, date))
  const missing = required.filter(date => !hoursFor(ownRows(date))).length
  const hasDraft = current.some(row => !['Approved', 'Submitted'].includes(status(row)))
  const state = !current.length || hasDraft ? 'Draft' : current.every(row => status(row) === 'Approved') ? 'Approved' : 'Submitted'
  const edit = (date: string, entry?: Entry) => w.edit({
    title: entry ? 'Edit hours' : 'Log hours', values: { hours: entry?.data.hours, notes: entry?.data.notes },
    fields: [{ key: 'hours', label: 'Hours for ' + readableDay(date), type: 'number', required: true }, { key: 'notes', label: 'Notes', type: 'multiline' }],
    submit: async data => {
      if (typeof data.hours !== 'number' || data.hours <= 0 || data.hours + hoursFor(ownRows(date).filter(row => row.id !== entry?.id)) > 24) throw new Error('Enter hours greater than zero. The daily total must be at most 24 hours.')
      await w.save({ id: entry?.id, type: 'timesheet', title: 'Daily hours', data: { ...data, start: date, employeeId: w.user.id, status: 'Draft' } }, true)
    },
  })
  async function submit() {
    setBusy(true); setError('')
    try {
      if (w.demo) await Promise.all(current.map(row => w.save({ ...row, data: { ...row.data, status: 'Submitted' } })))
      else { await w.call(submitWeekPath, json('POST', { start })); await w.reload() }
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  return <>
    <PeriodControl label={rangeText(start, dates[6])} subtitle={start === weekStart(today) ? 'This week' : undefined} previous={() => { setStart(addDays(start, -7)); setExpanded('') }} next={() => { setStart(addDays(start, 7)); setExpanded('') }} />
    <Glass style={styles.panel} tone="blue" blur>
      <View style={styles.horizontal}><View style={styles.grow}><Text style={styles.metric}>{hourLabel(hoursFor(current))}</Text><Muted>Hours logged</Muted></View><View style={styles.grow}><Text style={styles.metric}>{required.length - missing}/{required.length}</Text><Muted>Working days logged</Muted></View></View>
      <Row title="Status" right={state} />
      {!!missing && <Muted>{missing} working {missing === 1 ? 'day still needs' : 'days still need'} hours before submission.</Muted>}
    </Glass>
    <Title small>Days</Title>
    <Glass>{dates.map((date, i) => {
      const rows = ownRows(date)
      const locked = rows.some(row => ['Submitted', 'Approved'].includes(status(row)))
      return <View key={date}>{i > 0 && <View style={styles.line} />}
        <Row title={readableDay(date) + (date === today ? ' · Today' : '')} subtitle={approvedFor(leave, date) ? 'Approved leave' : w.workdays[i] === 'Off day' ? 'Off day' : undefined} right={rows.length ? hourLabel(hoursFor(rows)) + ' h' : '–'} onPress={() => setExpanded(expanded === date ? '' : date)} />
        {expanded === date && <View style={styles.panel}>
          {rows.map(row => <Row key={row.id} title={hourLabel(Number(row.data.hours) || 0) + ' h'} subtitle={asString(row.data.notes) || status(row)} onPress={() => locked ? w.detail(row) : edit(date, row)} />)}
          {!locked && date <= today && hoursFor(rows) < 24 && <Button label="Add entry" icon="add" secondary onPress={() => edit(date)} />}
          {date > today && <Muted>Hours can be entered on or after this date.</Muted>}
        </View>}
      </View>
    })}</Glass>
    <ErrorText>{error || w.hrError}</ErrorText>
    <Button label="Submit week" busy={busy} disabled={!hasDraft || !!missing || !!w.hrError} onPress={() => Alert.alert('Submit this week?', 'Your logged hours will be sent for review.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Submit', onPress: () => void submit() }])} />
  </>
}

export function Requests({ token, approvals = false }: { token: string; approvals?: boolean }) {
  const w = useWorkspace()
  const [tab, setTab] = useState('Waiting')
  const [filter, setFilter] = useState('All types')
  const [version, setVersion] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const corrections = useRemote<{ own: Entry[]; review: Entry[]; decided?: Entry[] }>(token, correctionsPath, version)
  const correct = useCorrection(() => setVersion(value => value + 1))
  const requestRows = types(w.entries, 'leave', 'timesheet').filter(row => status(row) !== 'Draft' && (approvals ? !owned(row, w.user) && editableHr(w.user) : owned(row, w.user)))
  const correctionRows = w.demo ? types(w.entries, 'attendance-correction').filter(row => approvals ? !owned(row, w.user) : owned(row, w.user))
    : approvals ? [...corrections.data?.review || [], ...corrections.data?.decided || []] : corrections.data?.own || []
  const tasks = approvals ? types(w.entries, 'tasks-workflows').filter(row => row.data.approverId === w.user.id && ['Approval needed', 'Completed'].includes(status(row))) : []
  const waiting = (row: Entry) => ['Pending', 'Requested', 'Submitted', 'Approval needed'].includes(status(row))
  const name = (row: Entry) => row.type === 'leave' ? 'Leave' : row.type === 'timesheet' ? 'Timesheet' : row.type === 'tasks-workflows' ? 'Task' : 'Attendance correction'
  const rows = [...requestRows, ...correctionRows, ...tasks].filter(row => (!approvals || waiting(row) === (tab === 'Waiting')) && (filter === 'All types' || name(row) === filter)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const decide = (row: Entry, approve: boolean) => {
    const next = approve ? 'Approved' : row.type === 'leave' ? 'Declined' : row.type === 'timesheet' ? 'Draft' : 'Returned'
    const title = approve ? 'Approve request?' : 'Return request?'
    Alert.alert(title, row.title, [{ text: 'Cancel', style: 'cancel' }, { text: approve ? 'Approve' : 'Return', onPress: () => {
      setBusy(true); setError('')
      void (async () => {
        if (w.demo) await w.save({ ...row, data: { status: next } })
        else if (row.type === 'attendance-correction') await w.call(correctionsPath + '/' + encodeURIComponent(row.id), json('PATCH', { status: next }))
        else if (row.type === 'tasks-workflows') await w.call(recordId(row.id) + '/review', json('POST', { decision: approve ? 'approve' : 'return' }))
        else await w.save({ ...row, data: { status: next } })
        await w.reload()
        setVersion(value => value + 1)
      })().catch(cause => setError(errorText(cause))).finally(() => setBusy(false))
    } }])
  }
  return <>
    {approvals && <Chips options={choices(['Waiting', 'Decided'])} value={tab} onChange={setTab} />}
    <Chips scroll options={choices(['All types', 'Leave', 'Timesheet', 'Attendance correction', ...(approvals ? ['Task'] : [])])} value={filter} onChange={setFilter} />
    <ErrorText>{error || corrections.error || w.hrError}</ErrorText>
    {rows.length ? rows.map(row => <Glass style={styles.panel} key={row.id}>
      <Row icon="clipboard-outline" title={row.title} subtitle={name(row) + ' · ' + (asString(row.data.start) || asString(row.data.date) || dateText(row.createdAt))} right={status(row)} onPress={() => w.detail(row)} />
      {approvals && waiting(row) && <View style={styles.horizontal}>
        <View style={styles.grow}><Button label="Return" secondary disabled={busy} onPress={() => decide(row, false)} /></View>
        <View style={styles.grow}><Button label="Approve" disabled={busy} onPress={() => decide(row, true)} /></View>
      </View>}
    </Glass>) : <Glass><Empty icon={approvals ? 'checkmark-done-outline' : 'clipboard-outline'} title={token && corrections.loading ? 'Loading requests…' : approvals ? tab === 'Waiting' ? 'Nothing waiting' : 'No decisions yet' : 'No requests yet'} detail="Leave, attendance corrections and submitted hours appear here." /></Glass>}
    {!approvals && <Button label="Request attendance correction" icon="add" secondary onPress={() => correct()} />}
    <TeamCalendarLink />
  </>
}

export function TeamCalendar() {
  const { entries, user, detail } = useWorkspace()
  const [focus, setFocus] = useState(dayKey)
  const first = weekStart(focus)
  const last = addDays(first, 6)
  const leave = types(entries, 'leave').filter(row => status(row) === 'Approved' && asString(row.data.start) <= last && asString(row.data.end) >= first)
  return <><PeriodControl label={rangeText(first, last)} previous={() => setFocus(addDays(focus, -7))} next={() => setFocus(addDays(focus, 7))} />
    {!editableHr(user) && <Muted>Your approved leave dates</Muted>}
    <Glass>{leave.length ? leave.map(row => <Row key={row.id} title={row.title} subtitle={rangeText(asString(row.data.start), asString(row.data.end))} icon="calendar-outline" onPress={() => detail(row)} />)
      : <Empty icon="calendar-outline" title="No approved leave this week" />}</Glass></>
}
