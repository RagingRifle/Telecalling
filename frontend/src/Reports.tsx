import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChartNoAxesCombined, Download, ListFilter, SearchX } from 'lucide-react'
import Papa from 'papaparse'
import { request } from './api'
import type { SaveInput } from './api'
import { receivedPaymentCents } from './invoice'
import { Dialog, Empty, Status } from './ui'
import { asString, labelDate, type Entry, type User } from './workspace'

const defaults = { range: '30', branch: '', owner: '', country: '', university: '', course: '', department: '', group: 'Counsellor' }
const dimensions = ['Counsellor', 'Branch', 'Country', 'University', 'Course', 'Source', 'Partner', 'Department'] as const
const number = (amount: number) => amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const percent = (part: number, total: number) => total ? `${Math.round(part / total * 100)}%` : '—'
const status = (record: Entry) => asString(record.data.status ?? record.data.stage)
type VaultFile = { studentId: string; applicationId?: string; category: string; status: string; expiresAt?: string }
type Filters = typeof defaults

function downloadReport(rows: Record<string, string | number>[], file: string) {
  const url = URL.createObjectURL(new Blob([Papa.unparse(rows, { escapeFormulae: true })], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.download = file
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ReportTable({ title, rows, columns }: { title: string; rows: Record<string, string | number>[]; columns: string[] }) {
  const heading = useId()
  const numeric = new Set(columns.filter(column => rows.some(row => typeof row[column] === 'number')))
  return <section className="glass-card report-panel" aria-labelledby={heading}>
    <header className="report-heading">
      <span className="section-icon mint"><ChartNoAxesCombined size={18} aria-hidden="true" /></span>
      <div><h2 id={heading}>{title}</h2><p>{number(rows.length)} {rows.length === 1 ? 'result' : 'results'}</p></div>
      {rows.length > 0 && <button className="button secondary" aria-label={`Export ${title} as CSV`} onClick={() => downloadReport(rows, title.toLowerCase().replaceAll(' ', '-') + '.csv')}><Download size={15} aria-hidden="true" /> Export CSV</button>}
    </header>
    {rows.length ? <div className="table-scroll" tabIndex={0} role="region" aria-labelledby={heading}><table>
      <thead><tr>{columns.map(column => <th key={column} scope="col" className={numeric.has(column) ? 'report-number' : undefined}>{column}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{columns.map(column => {
        const value = row[column]
        return <td key={column} className={numeric.has(column) ? 'report-number' : undefined}>{column === 'Status' && typeof value === 'string' ? <Status value={value} /> : typeof value === 'number' ? number(value) : value}</td>
      })}</tr>)}</tbody>
    </table></div> : <Empty title="No records match the filters" icon={<SearchX size={20} aria-hidden="true" />} />}
  </section>
}

export function Reports({ entries, people, user, token, onSave }: { entries: Entry[]; people: User[]; user: User; token: string; onSave: (input: SaveInput) => Promise<Entry> }) {
  const [filters, setFilters] = useState(defaults)
  const [view, setView] = useState('')
  const [saveOpen, setSaveOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const now = Date.now()
  const scope = new Map(entries.map(entry => [entry.id, entry]))
  const directory = new Map(people.map(person => [person.id, person]))
  const documentsAvailable = !user.accessRestrictions?.some(area => ['documents', 'students'].includes(area)) && user.role !== 'HR'
  const docs = useQuery({ queryKey: ['vault', token], queryFn: () => request<VaultFile[]>('/api/documents', token), enabled: !!token && documentsAvailable })
  const views = entries.filter(entry => entry.type === 'report-dashboard' && !entry.data.reportKind && (entry.ownerId || entry.data.ownerId) === user.id)
  const cash = ['payment', 'sales-finance', 'expense', 'commission']
  const canViewMoney = ['ADMIN', 'MANAGER'].includes(user.role) && !user.accessRestrictions?.includes('finance')
  const canViewHR = ['ADMIN', 'HR'].includes(user.role) && !user.accessRestrictions?.includes('hr')
  const related = (row: Entry) => {
    const invoice = scope.get(asString(row.data.invoiceId))
    const application = row.type === 'applications' ? row : scope.get(asString(row.data.applicationId))
    const student = row.type === 'student' ? row : scope.get(asString(row.data.studentId || application?.data.studentId || invoice?.data.studentId))
    const staffId = asString(row.data.employeeId || row.ownerId || row.data.ownerId || application?.ownerId || student?.ownerId || '')
    const staff = directory.get(staffId)
    const university = asString(row.data.universityId || application?.data.universityId || student?.data.universityId)
    const course = asString(row.data.courseId || application?.data.courseId || row.data.course || student?.data.course)
    const country = asString(row.data.destination || application?.data.destination || student?.data.destination || scope.get(university)?.data.destination)
    return { staffId, branch: row.branch || staff?.branch || student?.branch || '', department: asString(row.data.department) || staff?.department || '', university, course, country, partner: asString(row.data.partnerId || invoice?.data.partnerId), source: asString(row.data.source) }
  }
  const records = entries.map(row => ({ row, factors: related(row) }))
  const relevant = records.filter(({ row, factors }) => {
    const date = cash.includes(row.type) ? asString(row.data.paymentDate) || row.createdAt : row.createdAt
    return (!filters.range || now - new Date(date).valueOf() <= Number(filters.range) * 86_400_000)
      && (!filters.branch || filters.branch === factors.branch) && (!filters.owner || filters.owner === factors.staffId)
      && (!filters.country || filters.country === factors.country) && (!filters.university || filters.university === factors.university)
      && (!filters.course || filters.course === factors.course) && (!filters.department || filters.department === factors.department)
  })
  const groups = new Map<string, Record<string, number>>()
  const financials = new Map<string, { invoiced: number; receipts: number; outstanding: number; expenses: number; paid: number; pending: number; recovery: number }>()
  const employees = new Map<string, { reviews: number; score: number; scored: number; hours: number; attendance: number; leave: number }>()
  const missing: Record<string, string>[] = []
  const pending: Record<string, string>[] = []
  const partnerCommission = new Map<string, { partner: string; currency: string; pending: number; paid: number; recovery: number }>()
  let leadCount = 0, converted = 0, studentCount = 0, applicationCount = 0, admissions = 0, visasDecided = 0, visasApproved = 0, pendingApplications = 0
  for (const { row, factors } of relevant) {
    const state = status(row)
    if (row.type === 'leads') { leadCount++; if (state === 'Converted') converted++ }
    if (row.type === 'student') studentCount++
    if (row.type === 'applications') {
      applicationCount++
      if (state === 'Admitted') admissions++
      if (!['Admitted', 'Cancelled'].includes(state)) {
        pendingApplications++
        const date = asString(row.data.due)
        pending.push({ Application: row.title, Student: scope.get(asString(row.data.studentId))?.title || 'Student', University: scope.get(factors.university)?.title || '—', Deadline: date ? labelDate(date) : '—', Status: state || 'Draft' })
      }
    }
    if (row.type === 'visa-tracker' && (['Approved', 'Rejected', 'Expired'].includes(state))) { visasDecided++; if (state !== 'Rejected') visasApproved++ }

    const labels: Record<string, string | undefined> = { Counsellor: directory.get(factors.staffId)?.name || asString(row.data.owner), Branch: factors.branch, Country: factors.country, University: scope.get(factors.university)?.title, Course: scope.get(factors.course)?.title || factors.course, Source: factors.source, Partner: scope.get(factors.partner)?.title, Department: factors.department }
    const name = labels[filters.group]
    const labelsByType: Record<string, string> = { leads: 'Leads', student: 'Students', applications: 'Applications', 'visa-tracker': 'Visa cases', 'partner-assignment': 'Assignments', performance: 'Reviews' }
    const count = labelsByType[row.type]
    if (count) {
      const label = name || 'Unassigned'
      const value = groups.get(label) || {}
      value[count] = (value[count] || 0) + 1
      const milestone = row.type === 'leads' && state === 'Converted' ? 'Converted' : row.type === 'applications' && state === 'Admitted' ? 'Admissions' : row.type === 'visa-tracker' && ['Approved', 'Expired'].includes(state) ? 'Visas approved' : row.type === 'partner-assignment' && state === 'Accepted' ? 'Partner acceptances' : ''
      if (milestone) value[milestone] = (value[milestone] || 0) + 1
      groups.set(label, value)
    }
    if (canViewMoney && cash.includes(row.type)) {
      const currency = asString(row.data.currency) || 'INR'
      const result = financials.get(currency) || { invoiced: 0, receipts: 0, outstanding: 0, expenses: 0, paid: 0, pending: 0, recovery: 0 }
      const amount = Math.round(Number(row.data.amount || 0) * 100)
      if (row.type === 'sales-finance' && !['Draft', 'Void'].includes(state)) {
        result.invoiced += amount
        result.outstanding += Math.max(0, amount - Math.round(Number(row.data.received || 0) * 100))
      }
      if (row.type === 'payment') result.receipts += receivedPaymentCents(row) / 100
      if (row.type === 'expense' && state === 'Paid') result.expenses += amount
      if (row.type === 'commission' && ['Pending', 'Approved'].includes(state)) result.pending += amount
      if (row.type === 'commission' && ['Paid', 'Recovery due'].includes(state)) result.paid += amount
      if (row.type === 'commission' && state === 'Recovery due') result.recovery += amount
      if (row.type === 'commission' && factors.partner) {
        const key = `${factors.partner}:${currency}`
        const totals = partnerCommission.get(key) || { partner: scope.get(factors.partner)?.title || 'Partner', currency, pending: 0, paid: 0, recovery: 0 }
        if (['Pending', 'Approved'].includes(state)) totals.pending += amount
        if (['Paid', 'Recovery due'].includes(state)) totals.paid += amount
        if (state === 'Recovery due') totals.recovery += amount
        partnerCommission.set(key, totals)
      }
      financials.set(currency, result)
    }
    if (canViewHR && ['performance', 'timesheet', 'hr-attendance', 'leave'].includes(row.type)) {
      const label = [directory.get(factors.staffId)?.name || 'Unassigned', factors.department || 'No department'].join(' / ')
      const employee = employees.get(label) || { reviews: 0, score: 0, scored: 0, hours: 0, attendance: 0, leave: 0 }
      if (row.type === 'performance' && state === 'Reviewed') {
        employee.reviews++
        if (typeof row.data.score === 'number') { employee.score += row.data.score; employee.scored++ }
      }
      if (row.type === 'timesheet' && state === 'Approved') employee.hours += Number(row.data.hours || 0)
      if (row.type === 'hr-attendance' && state !== 'Absent') employee.attendance++
      if (row.type === 'leave' && state === 'Approved') employee.leave++
      employees.set(label, employee)
    }
    if (docs.data && ['applications', 'visa-tracker'].includes(row.type) && !['Admitted', 'Cancelled', 'Approved', 'Rejected', 'Expired'].includes(state)) {
      const scopeId = row.type === 'applications' ? row.id : row.data.applicationId
      const requirements = [...new Set(asString(row.data.checklist).split(/\r?\n/).map(value => value.replace(/^[-*]\s+/, '').trim()).filter(Boolean))]
      for (const category of requirements) {
        const found = docs.data.filter(doc => doc.studentId === row.data.studentId && (!doc.applicationId || doc.applicationId === scopeId) && doc.category.toLowerCase() === category.toLowerCase())
        if (found.some(doc => doc.status === 'Verified' && (!doc.expiresAt || new Date(doc.expiresAt).getTime() > now))) continue
        missing.push({ Case: row.title, Student: scope.get(asString(row.data.studentId))?.title || 'Student', Category: category, Status: !found.length ? 'Missing' : found.every(doc => doc.expiresAt && new Date(doc.expiresAt).getTime() <= now) ? 'Expired' : 'Needs verification' })
      }
    }
  }
  const update = (key: keyof Filters, value: string) => { setFilters(current => ({ ...current, [key]: value })); setView('') }
  const setSaved = (id: string) => {
    const record = views.find(row => row.id === id)
    setView(id)
    setFilters(record ? { ...Object.fromEntries(Object.keys(defaults).map(key => [key, asString(record.data[key])])), owner: asString(record.data.ownerFilter) } as Filters : defaults)
  }
  const option = (key: keyof Filters, label: string, values: string[], titles?: Map<string, string>) =>
    <label>{label}<select value={filters[key]} onChange={event => update(key, event.target.value)}>
      {key !== 'group' && <option value="">All</option>}
      {[...new Set(values.filter(Boolean))].map(value => <option key={value} value={value}>{titles?.get(value) || value}</option>)}
    </select></label>
  const activityColumns = ['Leads', 'Converted', 'Students', 'Applications', 'Admissions', 'Visa cases', 'Visas approved', 'Assignments', 'Partner acceptances', 'Reviews'].filter(column => [...groups.values()].some(group => group[column]))
  const totals = [
    ['Leads', leadCount], ['Lead conversion', percent(converted, leadCount)], ['Students', studentCount],
    ['Applications pending', pendingApplications], ['Admission conversion', percent(admissions, applicationCount)],
    ['Visa success', percent(visasApproved, visasDecided)], ...(docs.data ? [['Document items pending', missing.length]] : []),
  ]
  return <div className="reports-layout">
    <section className="glass-card report-filter-panel" aria-labelledby="report-filters">
      <div className="report-heading"><span className="section-icon lemon"><ListFilter size={18} aria-hidden="true" /></span><h2 id="report-filters">Report filters</h2>
        <button className="button secondary" onClick={() => { setError(''); setSaveOpen(true) }}>Save dashboard</button>
      </div>
      <div className="report-controls">
      <label>Saved dashboard<select value={view} onChange={event => setSaved(event.target.value)}><option value="">Choose a view</option>{views.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
      {option('range', 'Date range', ['30', '90', '365'], new Map([['30', 'Last 30 days'], ['90', 'Last 90 days'], ['365', 'Last year']]))}
      {option('branch', 'Branch', records.map(item => item.factors.branch))}
      {option('owner', 'Team member', people.map(person => person.id), new Map(people.map(person => [person.id, person.name])))}
      {option('country', 'Country', records.map(item => item.factors.country))}
      {option('university', 'University', entries.filter(row => row.type === 'universities').map(row => row.id), new Map(entries.map(row => [row.id, row.title])))}
      {option('course', 'Course', records.map(item => item.factors.course), new Map(entries.map(row => [row.id, row.title])))}
      {canViewHR && option('department', 'Department', records.map(item => item.factors.department))}
      {option('group', 'Group by', [...dimensions])}
      </div>
    </section>
    <dl className="report-metrics">{totals.map(([label, value]) => <div className="glass-card report-metric" key={label}><dt>{label}</dt><dd>{typeof value === 'number' ? number(value) : value}</dd></div>)}</dl>
    <ReportTable title={`Activity by ${filters.group.toLowerCase()}`} columns={[filters.group, ...activityColumns]} rows={[...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, counts]) => ({ [filters.group]: name, ...Object.fromEntries(activityColumns.map(key => [key, counts[key] || 0])) }))} />
    {user.role !== 'HR' && !user.accessRestrictions?.includes('applications') && <ReportTable title="Applications pending" columns={['Application', 'Student', 'University', 'Deadline', 'Status']} rows={pending} />}
    {docs.error && <p className="inline-error" role="alert">{docs.error.message}</p>}
    {docs.data && <ReportTable title="Documents pending" columns={['Case', 'Student', 'Category', 'Status']} rows={missing} />}
    {canViewMoney && <ReportTable title="Finance summary" columns={['Currency', 'Invoiced', 'Outstanding', 'Net receipts', 'Expenses paid', 'Commission pending', 'Commission paid', 'Commission recovery', 'Cash profit or loss']} rows={[...financials].sort().map(([Currency, data]) => ({ Currency, Invoiced: data.invoiced / 100, Outstanding: data.outstanding / 100, 'Net receipts': data.receipts / 100, 'Expenses paid': data.expenses / 100, 'Commission pending': data.pending / 100, 'Commission paid': data.paid / 100, 'Commission recovery': data.recovery / 100, 'Cash profit or loss': (data.receipts - data.expenses - data.paid) / 100 }))} />}
    {canViewMoney && !user.accessRestrictions?.includes('partners') && <ReportTable title="Partner commissions" columns={['Partner', 'Currency', 'Pending', 'Paid', 'Recovery due']} rows={[...partnerCommission.values()].map(data => ({ Partner: data.partner, Currency: data.currency, Pending: data.pending / 100, Paid: data.paid / 100, 'Recovery due': data.recovery / 100 }))} />}
    {canViewHR && <ReportTable title="Employee and department performance" columns={['Employee / Department', 'Reviews', 'Average score', 'Approved hours', 'Attendance entries', 'Leave approved']} rows={[...employees].sort().map(([label, data]) => ({ 'Employee / Department': label, Reviews: data.reviews, 'Average score': data.scored ? data.score / data.scored : '—', 'Approved hours': data.hours, 'Attendance entries': data.attendance, 'Leave approved': data.leave }))} />}
    {saveOpen && <Dialog title="Save dashboard" onClose={() => setSaveOpen(false)}><form onSubmit={event => {
      event.preventDefault()
      setSaving(true); setError('')
      const title = String(new FormData(event.currentTarget).get('title') || '').trim()
      void onSave({ id: view || undefined, title, type: 'report-dashboard', data: { ...filters, ownerFilter: filters.owner, ownerId: user.id } }).then(result => { setView(result.id); setSaveOpen(false) }).catch(cause => setError(cause instanceof Error ? cause.message : 'Could not save dashboard')).finally(() => setSaving(false))
    }}><div className="dialog-body"><label>Name<input name="title" defaultValue={views.find(row => row.id === view)?.title} required maxLength={200} /></label>{error && <p className="inline-error" role="alert">{error}</p>}</div><footer className="dialog-footer"><button className="button primary" disabled={saving}>Save</button></footer></form></Dialog>}
  </div>
}
