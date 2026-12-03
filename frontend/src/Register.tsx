import { useMemo, useState } from 'react'
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'
import Papa from 'papaparse'
import { z } from 'zod'
import { ArrowDown, ArrowDownUp, ArrowUp, Columns3, Download, FileUp, List, Plus, Settings2, Star, Users } from 'lucide-react'
import { request } from './api'
import { printInvoice, refundedPaymentAmount } from './invoice'
import { AppointmentGoogleDetails } from './Calendar'
import type { SaveInput } from './api'
import { defaultLeadView, DuplicateLeads, fromSavedLeadView, leadPageSizes, LeadViewTools, matchesLeadFollowUp, withNextFollowUp } from './LeadViews'
import type { LeadView } from './LeadViews'
import { boardKey, taskBoardFor, taskBoards, taskStage } from './taskBoards'
import { BillingLines, billingTotals, readBillingLines } from './BillingLines'
import { PartnerInviteAction } from './PartnerInvitations'
import { AttendanceEvidence } from './AttendanceWorkspace'
import { bookingPagePath, type BookingPage } from './booking'
import { LeadCustomFields, readCustomLeadValues } from './LeadCustomFields'
import { LeadPortalLink } from './LeadPortal'
import { Avatar, Dialog, Empty, Pagination, SearchField, Status } from './ui'
import { asString, customerPhases, labelDate, registerByType } from './workspace'
import { automationLeadStages, pipelineOf, pipelines, pipelineStages, pipelineType } from './sales-pipelines'
import type { Data, Entry, Register, User } from './workspace'

const features = tableFeatures({})
const column = createColumnHelper<typeof features, Entry>()
const statusOf = (entry: Entry) => asString(entry.data.status ?? entry.data.stage)
const typesWithAvatars = ['student', 'leads']
const prominent: Record<string, string[]> = { leads: ['source', 'destination', 'ownerId', 'score'], student: ['email', 'destination', 'course', 'ownerId'], applications: ['studentId', 'universityId', 'intake', 'due'], 'tasks-workflows': ['priority', 'ownerId', 'due'], 'sales-finance': ['studentId', 'amount', 'currency', 'outstanding', 'due'], 'scheduled-report': ['email', 'recurrence', 'due', 'delivery'], broadcast: ['channel', 'audience', 'due', 'delivery'], appointments: ['due', 'endsAt', 'location', 'ownerId'], contact: ['email', 'phone', 'companyId', 'ownerId'], company: ['website', 'email', 'phone', 'ownerId'], opportunity: ['contactId', 'companyId', 'pipelineId', 'amount', 'customerPhase', 'nextReview', 'ownerId'], 'sales-pipeline': ['holds', 'stageNames', 'recordCount', 'defaultForNew'] }
const appointmentTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
const computedLabels: Record<string, string> = { outstanding: 'Outstanding', refundedAmount: 'Refunded amount', delivery: 'Last delivery', createdAt: 'Created on', updatedAt: 'Last updated', pipelineId: 'Pipeline', stageNames: 'Stages', recordCount: 'Records' }

function fieldValue(entry: Entry, key: string, rows: Entry[], people: User[]) {
  if (key === 'createdAt' || key === 'updatedAt') return labelDate(entry[key])
  if (key === 'refundedAmount') return String(refundedPaymentAmount(entry))
  const value = asString(entry.data[key]);
  if (key === 'pipelineId') return rows.find(row => row.id === value)?.title || 'Main pipeline'
  if (entry.type === 'sales-pipeline') {
    if (key === 'stageNames') return pipelineStages(rows, entry.data.holds === 'Leads' ? 'leads' : 'opportunity', entry.id).join(', ')
    if (key === 'recordCount') return String(rows.filter(row => row.data.pipelineId === entry.id).length)
    if (key === 'defaultForNew') return entry.data.defaultForNew === true ? 'Yes' : ''
  }
  if (entry.type === 'opportunity' && key === 'amount' && typeof entry.data.amount === 'number') return new Intl.NumberFormat('en-IN', { style: 'currency', currency: asString(entry.data.currency) || 'INR' }).format(entry.data.amount)
  if (key === 'outstanding' && entry.data.amount !== undefined && !['Draft', 'Void'].includes(statusOf(entry))) return value || asString(entry.data.amount)
  if (['ownerId', 'employeeId', 'approverId', 'partnerUserId'].includes(key)) return people.find(person => person.id === value)?.name || asString(entry.data.owner ?? entry.data.counsellor) || 'Unassigned'
  if (key.endsWith('Id')) return rows.find(row => row.id === value)?.title || '—'
  if (entry.type === 'appointments' && ['due', 'endsAt'].includes(key) && Number.isFinite(new Date(value).valueOf())) return appointmentTime.format(new Date(value))
  if (['due', 'expires', 'appointment'].includes(key) && value) return labelDate(value)
  return value || '—'
}

export function RegisterView({ register, entries, people, onAdd, onOpen, onSave, token, canWrite = true, onLeadSources, initialView, actions, limitTo }: { register: Register; entries: Entry[]; people: User[]; onAdd: (pipelineId?: string) => void; onOpen: (row: Entry) => void; onSave: (input: SaveInput) => Promise<Entry>; token: string; canWrite?: boolean; onLeadSources?: () => void; initialView?: Partial<LeadView>; actions?: React.ReactNode; limitTo?: Set<string> }) {
  const cache = useQueryClient()
  const isLead = register.type === 'leads'
  const tags = isLead ? entries.filter(row => row.type === 'lead-tag') : []
  const isOpportunity = register.type === 'opportunity'
  const isPayment = register.type === 'payment'
  const [view, setView] = useState(() => ({ ...defaultLeadView, ...initialView }))
  const { search, stage, source, assignee, priority, followUp, sortColumn, descending, board, pageSize, scope, pipeline, tag } = view
  const [customerPhase, setCustomerPhase] = useState('')
  const [viewId, setViewId] = useState('')
  const [page, setPage] = useState(0)
  const [dragging, setDragging] = useState('')
  const [csvOpen, setCsvOpen] = useState(false)
  const [duplicates, setDuplicates] = useState(false)
  const [error, setError] = useState('')
  const [paymentMethod, setPaymentMethod] = useState('')
  const [paymentPeriod, setPaymentPeriod] = useState('')
  const [paymentFrom, setPaymentFrom] = useState('')
  const [paymentUntil, setPaymentUntil] = useState('')
  const records = useMemo(() => {
    const matching = entries.filter(entry => entry.type === register.type && (!limitTo || limitTo.has(entry.id)))
    return isLead ? withNextFollowUp(matching, entries) : matching
  }, [entries, isLead, register.type, limitTo])
  const type = register.type
  const pipelineChoices = pipelineType(type) ? pipelines(entries, type) : []
  const selectedPipeline = pipeline === 'main' ? '' : pipeline
  const boardStages = pipelineType(type) ? pipelineStages(entries, type, selectedPipeline) : register.states
  const options = pipelineType(type) && !pipeline && !board ? [...boardStages, ...pipelineChoices.flatMap(row => pipelineStages(entries, type, row.id))] : boardStages
  const stages = [...new Set([...options, ...records.filter(row => !pipeline && !board || pipelineOf(row) === selectedPipeline).map(statusOf).filter(Boolean)])]
  const canMove = !pipelineChoices.some(row => row.id === selectedPipeline && row.data.status === 'Archived')
  const leadSources = isLead ? [...new Set([
    ...(register.fields.find(field => field.key === 'source')?.options || []),
    ...records.map(entry => asString(entry.data.source)).filter(Boolean),
  ])].sort() : []
  const savedViews = isLead ? entries.filter(entry => entry.type === 'lead-view' && entry.data.archived !== true) : []
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const tomorrow = new Date(today)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const todayTime = today.getTime()
  const tomorrowTime = tomorrow.getTime()
  const dateKey = today.toLocaleDateString('sv-SE')
  const recent = new Date(today)
  recent.setDate(recent.getDate() - (paymentPeriod === 'week' ? 6 : 29))
  const earliestPayment = paymentPeriod === 'custom' ? paymentFrom : paymentPeriod === 'month' ? dateKey.slice(0, 7) + '-01' : paymentPeriod ? recent.toLocaleDateString('sv-SE') : ''
  const latestPayment = paymentPeriod === 'custom' ? paymentUntil : paymentPeriod ? dateKey : ''
  const changeView = (options: Partial<LeadView>) => {
    setView(current => ({ ...current, ...options }))
    setPage(0)
  }
  const applyView = (entry?: Entry) => {
    setView(entry ? fromSavedLeadView(entry, register) : defaultLeadView)
    setViewId(entry?.id || '')
    setPage(0)
  }
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const favourites = new Set(entries.filter(entry => entry.type === 'lead-favourite').map(entry => entry.data.leadId))
    const filtered = records.filter(entry => {
      if (isLead && (scope === 'archived' ? entry.data.archived !== true : entry.data.archived === true || scope === 'favourites' && !favourites.has(entry.id))) return false
      if ((pipeline || board) && pipelineOf(entry) !== selectedPipeline) return false
      if (tag && (!Array.isArray(entry.data.tagIds) || !entry.data.tagIds.includes(tag))) return false
      if (customerPhase && entry.data.customerPhase !== customerPhase) return false
      const owner = entry.ownerId || asString(entry.data.ownerId) || asString(entry.data.owner)
      const paymentDate = asString(entry.data.paymentDate) || entry.createdAt.slice(0, 10)
      return (!source || entry.data.source === source) && (!stage || statusOf(entry) === stage) &&
        (!isPayment || (!paymentMethod || entry.data.paymentMethod === paymentMethod) && (!earliestPayment || paymentDate >= earliestPayment) && (!latestPayment || paymentDate <= latestPayment)) &&
        (!assignee || (assignee === 'unassigned' ? !owner : owner === assignee)) &&
        (!priority || entry.data.priority === priority) && matchesLeadFollowUp(entry, followUp, todayTime, tomorrowTime) &&
        (!needle || [entry.title, ...Object.values(entry.data)].some(value => String(value ?? '').toLowerCase().includes(needle)))
    })
    if (!sortColumn) return filtered
    const sortValue = (entry: Entry) => {
      if (sortColumn === 'title') return entry.title
      if (sortColumn === 'status') return statusOf(entry)
      if (sortColumn === 'createdAt' || sortColumn === 'updatedAt') return entry[sortColumn]
      if (sortColumn === 'due' || sortColumn === 'birthDate') return asString(entry.data[sortColumn])
      return fieldValue(entry, sortColumn, entries, people)
    }
    return filtered.sort((a, b) => (descending ? -1 : 1) * sortValue(a).localeCompare(sortValue(b), undefined, { numeric: true }))
  }, [records, entries, people, search, sortColumn, descending, stage, source, assignee, priority, followUp, todayTime, tomorrowTime, isLead, scope, isPayment, paymentMethod, earliestPayment, latestPayment, pipeline, board, selectedPipeline, customerPhase, tag])
  const columnKeys = isLead ? view.columns : isPayment ? ['invoiceId', 'amount', 'refundedAmount', 'currency', 'paymentDate'] : prominent[register.type] || register.fields.filter(field => !['textarea', 'checkbox'].includes(field.kind || '')).slice(0, 4).map(field => field.key)
  const keyList = columnKeys.join(',')
  const columns = useMemo(() => column.columns([
    column.accessor('title', { header: 'Name', cell: ({ row }) => <button type="button" className="row-link" onClick={() => onOpen(row.original)}>{typesWithAvatars.includes(register.type) && <Avatar name={row.original.title} tint={row.index} />}<span><b>{row.original.title}</b>{register.type === 'leads' && row.original.data.email && <small>{row.original.data.email}</small>}</span></button> }),
    ...keyList.split(',').filter(Boolean).map(key => column.accessor(row => fieldValue(row, key, entries, people), { id: key, header: computedLabels[key] || register.fields.find(field => field.key === key)?.label || key })),
    column.accessor(statusOf, { id: 'status', header: 'Status', cell: ({ getValue }) => <Status value={getValue()} /> }),
  ]), [register, keyList, entries, people, onOpen])
  const pageCount = Math.ceil(rows.length / pageSize)
  const pageIndex = Math.min(page, Math.max(0, pageCount - 1))
  const paginationData = useMemo(() => rows.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize), [rows, pageIndex, pageSize])
  const table = useTable({ features, columns, data: paginationData, getRowId: row => row.id })
  const move = async (row: Entry, status: string) => {
    setError('')
    try { await onSave({ id: row.id, type: row.type, title: row.title, data: { status } }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not move lead') }
  }
  const exportRows = () => {
    const custom = isLead ? entries.filter(row => row.type === 'lead-field' && row.data.status === 'Active') : []
    const csv = Papa.unparse(rows.map(row => {
      const customValues = readCustomLeadValues(row.data.leadFieldValues)
      const standard = Object.fromEntries(register.fields.map(field => {
        const value = row.data[field.key]
        return [field.key, Array.isArray(value) ? value.join('\n') : String(value ?? '')]
      }))
      return { id: row.id, name: row.title, status: statusOf(row), ...(pipelineType(row.type) ? { pipeline: fieldValue(row, 'pipelineId', entries, people) } : {}), ...standard,
        ...(isPayment ? { refundedAmount: refundedPaymentAmount(row) } : {}), ...Object.fromEntries(custom.map(field => [`Custom: ${field.title}`, customValues[field.id] || ''])) }
    }), { escapeFormulae: true })
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a'); link.href = url; link.download = `${register.type}.csv`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <section className="glass-card register">
    <div className="register-tools">
      <SearchField value={search} onChange={value => changeView({ search: value })} placeholder={isLead ? 'Search leads' : `Search ${register.label.toLowerCase()}`} />
      <select className="compact" value={stage} aria-label="Filter by status" onChange={event => changeView({ stage: event.target.value })}>
        <option value="">All statuses</option>{stages.map(state => <option key={state}>{state}</option>)}
      </select>
      {pipelineType(type) && <select className="compact" value={pipeline || (board ? 'main' : '')} aria-label="Pipeline" onChange={event => changeView({ pipeline: event.target.value, stage: '' })}>
        {!board && <option value="">All pipelines</option>}<option value="main">Main pipeline</option>
        {pipelineChoices.map(row => <option key={row.id} value={row.id}>{row.title}{row.data.status === 'Archived' ? ' (archived)' : ''}</option>)}
      </select>}
      {isOpportunity && <select className="compact" value={customerPhase} aria-label="Customer phase" onChange={event => { setCustomerPhase(event.target.value); setPage(0) }}>
        <option value="">All customer phases</option>{customerPhases.map(phase => <option key={phase}>{phase}</option>)}
      </select>}
      {tags.length > 0 && <select className="compact" value={tag} aria-label="Lead tag" onChange={event => changeView({ tag: event.target.value })}>
        <option value="">All tags</option>{tags.map(row => <option key={row.id} value={row.id}>{row.title}{row.data.status === 'Archived' ? ' (archived)' : ''}</option>)}
      </select>}
      {isLead && <LeadViewTools options={view} register={register} people={people} stages={stages} sources={leadSources} saved={savedViews}
        activeView={viewId} onChange={changeView} onApply={applyView} onSave={onSave} />}
      {isLead && <button type="button" className="button secondary" onClick={() => setDuplicates(true)}>Possible duplicates</button>}
      {isPayment && <>
        <label>Method<select value={paymentMethod} onChange={event => { setPaymentMethod(event.target.value); setPage(0) }}>
          <option value="">All methods</option>{register.fields.find(field => field.key === 'paymentMethod')?.options?.map(method => <option key={method}>{method}</option>)}
        </select></label>
        <label>Period<select value={paymentPeriod} onChange={event => { setPaymentPeriod(event.target.value); setPage(0) }}>
          <option value="">Any date</option><option value="week">Last 7 days</option><option value="recent">Last 30 days</option><option value="month">This month</option><option value="custom">Custom range</option>
        </select></label>
        {paymentPeriod === 'custom' && <>
          <label>From<input type="date" value={paymentFrom} max={paymentUntil || undefined} onChange={event => { setPaymentFrom(event.target.value); setPage(0) }} /></label>
          <label>Until<input type="date" value={paymentUntil} min={paymentFrom || undefined} onChange={event => { setPaymentUntil(event.target.value); setPage(0) }} /></label>
        </>}
      </>}
      <div className="spacer" />
      {onLeadSources && <button className="button secondary" onClick={onLeadSources}><Settings2 size={16} /> Lead sources</button>}
      {pipelineType(type) && <div className="toggle-view">
        <button aria-label="List view" title="List view" aria-pressed={!board} onClick={() => changeView({ board: false })}><List size={17} /></button>
        <button aria-label="Pipeline view" title="Pipeline view" aria-pressed={board} onClick={() => changeView({ board: true, ...(pipeline ? {} : { stage: '' }) })}><Columns3 size={17} /></button>
      </div>}
      {(isLead || register.type === 'student') && canWrite && <button className="button secondary" onClick={() => setCsvOpen(true)}><FileUp size={16} /> Import</button>}
      <button className="button secondary" onClick={exportRows} disabled={!rows.length}><Download size={16} /> Export</button>
      {actions}
      {canWrite && <button className="button primary" onClick={() => onAdd(canMove && (pipeline || board) ? selectedPipeline : undefined)}><Plus size={17} /> Add {register.singular}</button>}
    </div>
    {isLead && <div className="lead-follow-up-shortcuts" role="group" aria-label="Lead views">
      {([['active', 'Active leads'], ['favourites', 'Favourites'], ['archived', 'Archived']] as const).map(([value, label]) => <button type="button" key={value} className="button secondary" aria-pressed={scope === value && !followUp} onClick={() => changeView({ scope: value, followUp: '', ...(value !== 'active' ? { board: false } : {}) })}>{label}</button>)}
      {([['scheduled', 'Scheduled follow-ups'], ['overdue', 'Overdue'], ['today', 'Due today'], ['upcoming', 'Upcoming']] as const)
        .map(([value, label]) => <button type="button" key={label} className="button secondary" aria-pressed={followUp === value}
          onClick={() => changeView({ scope: 'active', followUp: value, board: false, columns: [...new Set([...view.columns, 'due'])] })}>
          {label}
        </button>)}
    </div>}
    {error && <p className="inline-error">{error}</p>}
    {board ? <div className="pipeline">{stages.map(status => {
      const matches = rows.filter(row => (statusOf(row) || stages[0]) === status)
      const assignable = canMove && status !== 'Converted' && boardStages.includes(status)
      return <section className="pipeline-column" key={status}
        onDragOver={event => { if (canWrite && assignable) event.preventDefault() }}
        onDrop={event => {
          event.preventDefault()
          const row = rows.find(item => item.id === (event.dataTransfer.getData('text/plain') || dragging))
          if (canWrite && assignable && row && !['Converted', status].includes(statusOf(row))) void move(row, status)
          setDragging('')
        }}>
        <h3><Status value={status} /><span>{matches.length}</span></h3>
        {matches.map((row, index) => <article key={row.id} className="pipeline-card" draggable={canWrite && canMove && status !== 'Converted'}
          onDragStart={event => { event.dataTransfer.setData('text/plain', row.id); setDragging(row.id) }} onDragEnd={() => setDragging('')}>
          <button className="row-link" onClick={() => onOpen(row)}><Avatar name={row.title} tint={index} />{row.title}</button>
          <p>{isLead ? [row.data.destination, row.data.course].filter(Boolean).join(' · ') || 'No course interest' : fieldValue(row, 'amount', entries, people)}</p>
          {status !== 'Converted' && canWrite && canMove && <select className="compact" aria-label={`Move ${row.title}`} value={status} onChange={event => void move(row, event.target.value)}>
            {boardStages.filter(stage => stage !== 'Converted').map(stage => <option key={stage}>{stage}</option>)}
            {!boardStages.includes(status) && <option disabled>{status}</option>}
          </select>}
        </article>)}
      </section>
    })}</div> : rows.length ? <>
      <div className="table-scroll"><table>
        <thead>{table.getHeaderGroups().map(group => <tr key={group.id}>{group.headers.map(header => {
          const key = header.column.id
          const sortable = isLead || key === 'title'
          const sorted = sortColumn === key
          return <th key={header.id} scope="col" aria-sort={sorted ? (descending ? 'descending' : 'ascending') : undefined}>
            {sortable ? <button type="button" className="sort-button" onClick={() => changeView({ sortColumn: key, descending: sorted && !descending })}>
              <table.FlexRender header={header} />
              {sorted ? (descending ? <ArrowDown size={14} /> : <ArrowUp size={14} />) : <ArrowDownUp size={14} />}
            </button> : <table.FlexRender header={header} />}
          </th>
        })}</tr>)}</thead>
        <tbody>{table.getRowModel().rows.map(row => <tr key={row.id}>{row.getAllCells().map(cell => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody>
      </table></div>
      <div className="table-footer">
        <span>{rows.length} {rows.length === 1 ? 'record' : 'records'}</span>
        {isLead && <label className="rows-per-page">Rows per page<select className="compact" value={pageSize} onChange={event => changeView({ pageSize: Number(event.target.value) })}>{leadPageSizes.map(size => <option key={size}>{size}</option>)}</select></label>}
        <Pagination page={pageIndex} pages={pageCount} onChange={setPage} />
      </div>
    </> : <Empty icon={<Users size={22} />} title={search || stage || source || assignee || priority || followUp || paymentMethod || paymentPeriod ? 'No matching records' : `No ${register.label.toLowerCase().replace(/^all /, '')} yet`} description={search || stage || source || assignee || priority || followUp || paymentMethod || paymentPeriod ? 'Try another search or clear the filters.' : undefined} />}
    {csvOpen && <RecordImport definition={register} entries={entries} people={people} onClose={() => setCsvOpen(false)} onSave={onSave} />}
    {duplicates && <DuplicateLeads records={records} onOpen={onOpen} onClose={() => setDuplicates(false)} onMerge={token && canWrite ? async (primary, duplicate) => {
      const row = await request<Entry>(`/api/records/${encodeURIComponent(primary.id)}/merge`, token, { method: 'POST', body: JSON.stringify({ duplicateId: duplicate.id }) })
      await cache.invalidateQueries({ queryKey: ['records', token] })
      await cache.invalidateQueries({ queryKey: ['timeline', token, primary.id] })
      return row
    } : undefined} />}
    {register.type === 'automation-run' && token && <p className="register-footnote">Run history is recorded by the automation worker.</p>}
  </section>
}

const formSchema = z.object({ title: z.string().trim().min(1, 'Enter a name').max(200), values: z.record(z.string(), z.union([z.string(), z.boolean()])) })
type FormData = z.infer<typeof formSchema>
const leadSections = [
  { title: 'Personal details', keys: ['birthDate', 'gender'] },
  { title: 'Address', keys: ['address', 'addressLine2', 'city', 'state', 'postalCode'] },
  { title: 'Admissions and follow-up', keys: ['destination', 'course', 'priority', 'score', 'due', 'lostReason', 'notes'] },
  { title: 'Sales forecast', keys: ['forecastAmount', 'forecastCurrency', 'forecastDate'] },
  { title: 'Contact permissions', keys: ['callConsent', 'aiCallConsent', 'emailOptIn', 'whatsappOptIn'] },
]

export function RecordEditor({ entry, definition, entries, people, token, user, onRefresh, onClose, onSave, onConvert, onQueue, canWrite, onDocuments, onFollowUp, onAppointment, onOpportunity, defaults }: { entry?: Entry; definition: Register; entries: Entry[]; people: User[]; token: string; user: User; onRefresh: () => Promise<unknown>; onClose: () => void; onSave: (input: SaveInput) => Promise<Entry>; onConvert?: (id: string) => Promise<void>; onQueue?: (id: string) => Promise<void>; canWrite: boolean; onDocuments?: (studentId: string) => void; onFollowUp?: (lead: Entry) => void; onAppointment?: (contact: Entry) => void; onOpportunity?: (entry: Entry) => void; defaults?: Data }) {
  const [error, setError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [createdAnother, setCreatedAnother] = useState(false)
  const [history, setHistory] = useState(false)
  const [activity, setActivity] = useState<'all' | 'notes' | 'messages'>('all')
  const [comment, setComment] = useState('')
  const [bookingLinks, setBookingLinks] = useState<BookingPage[]>()
  const [copied, setCopied] = useState('')
  const [customLeadValues, setCustomLeadValues] = useState(() => readCustomLeadValues(entry?.data.leadFieldValues))
  const [appointmentReview, setAppointmentReview] = useState<SaveInput>()
  const [billingLines, setBillingLines] = useState(() => readBillingLines(entry?.data.billingLines))
  const [confirmBillingEmail, setConfirmBillingEmail] = useState(false)
  const [billingEmailSent, setBillingEmailSent] = useState(false)
  const billing = ['quote', 'sales-finance'].includes(definition.type)
  const settled = definition.type === 'sales-finance' && Number(entry?.data.received || 0) > 0
  const activePaymentLink = entry?.type === 'sales-finance' && entry.data.razorpayState === 'created'
  const isLead = definition.type === 'leads'
  const routing = definition.type === 'lead-routing'
  const [tagIds, setTagIds] = useState(() => Array.isArray(entry?.data.tagIds) ? entry.data.tagIds : [])
  const [routeMembers, setRouteMembers] = useState(() => Array.isArray(entry?.data.routeMembers) ? entry.data.routeMembers : [])
  const workspaceTags = isLead ? entries.filter(row => row.type === 'lead-tag' && (row.data.status === 'Active' || tagIds.includes(row.id))) : []
  const hasNotes = ['leads', 'contact', 'opportunity'].includes(definition.type)
  const salesType = pipelineType(definition.type) ? definition.type : undefined
  const pipelineChoices = salesType ? pipelines(entries, salesType) : []
  const originalPipelineId = entry ? pipelineOf(entry) : asString(defaults?.pipelineId ?? pipelineChoices.find(row => row.data.status === 'Active' && row.data.defaultForNew === true)?.id)
  const archivedLead = isLead && entry?.data.archived === true
  const favouriteLead = isLead && entries.some(row => row.type === 'lead-favourite' && row.data.leadId === entry?.id)
  const customLeadEdited = isLead && JSON.stringify(customLeadValues) !== JSON.stringify(readCustomLeadValues(entry?.data.leadFieldValues))
  const studentId = entry?.type === 'student' ? entry.id
    : (entry?.type === 'applications' || (entry?.type === 'leads' && statusOf(entry) === 'Converted')) ? asString(entry.data.studentId) : ''
  const hasStudent = studentId && entries.some(record => record.type === 'student' && record.id === studentId)
  const task = definition.type === 'tasks-workflows'
  const initialBoard = task ? taskBoardFor(entries, entry?.data.boardId ?? defaults?.boardId) : undefined
  const canReview = task && !!token && entry?.data.status === 'Approval needed' && entry.data.approverId === user.id
  const broadcast = definition.type === 'broadcast'
  const canQueueBroadcast = broadcast && !!token && canWrite && entry?.data.status === 'Ready for review'
  const canEdit = canWrite && !entry?.data.verifiedProvider && !initialBoard?.archived && (!broadcast || !entry || ['Draft', 'Ready for review'].includes(statusOf(entry))) && (!task || !entry || !['CALLER', 'HR'].includes(user.role) || (entry.ownerId || entry.data.ownerId) === user.id)
  const canGeneratePaymentLink = entry?.type === 'sales-finance' && canEdit && Boolean(token) && (activePaymentLink || (entry.data.currency === 'INR' && Number(entry.data.outstanding || 0) >= 1 && ['Issued', 'Partially paid'].includes(statusOf(entry))))
  const billingContact = billing && entry ? entries.find(record => record.id === (entry.data.studentId || entry.data.leadId)) : undefined
  const billingEmail = asString(entry?.data.billingEmail) || asString(billingContact?.data.email)
  const canSendBilling = billing && entry && canEdit && token && (entry.type === 'quote' ? ['Draft', 'Sent', 'Accepted'] : ['Issued', 'Partially paid', 'Paid']).includes(statusOf(entry))
  const billingLinesEdited = billing && JSON.stringify(billingLines) !== JSON.stringify(readBillingLines(entry?.data.billingLines))
  const initialStates = salesType ? pipelineStages(entries, salesType, originalPipelineId) : definition.states
  const initialValues: FormData['values'] = { status: entry ? statusOf(entry) || initialStates[0] : asString(defaults?.status) || initialBoard?.stages.find(stage => stage.id === initialBoard.startStage)?.status || initialStates[0] }
  if (salesType) initialValues.pipelineId = originalPipelineId
  if (initialBoard) {
    initialValues.boardId = asString(entry?.data.boardId ?? defaults?.boardId)
    initialValues.taskLane = asString(entry?.data.taskLane ?? defaults?.taskLane)
    initialValues.taskType = asString(entry?.data.taskType)
    initialValues.taskTags = Array.isArray(entry?.data.taskTags) ? entry.data.taskTags.join('\n') : ''
  }
  for (const field of definition.fields) {
    const saved = entry?.data[field.key] ?? defaults?.[field.key] ?? (definition.type === 'opportunity' && field.key === 'currency' ? 'INR' : definition.type === 'sales-pipeline' && field.key === 'holds' ? 'Leads' : undefined)
    initialValues[field.key] = field.kind === 'checkbox' ? saved === true : Array.isArray(saved) ? saved.join('\n') : field.kind === 'datetime-local' && typeof saved === 'string' && saved.includes('T') && !Number.isNaN(new Date(saved).valueOf()) ? new Date(new Date(saved).getTime() - new Date(saved).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : asString(saved)
  }
  const form = useForm<FormData>({ resolver: zodResolver(formSchema), defaultValues: { title: entry?.title || asString(defaults?.title), values: initialValues } })
  const pipelineId = asString(useWatch({ control: form.control, name: 'values.pipelineId' }))
  const archivedPipeline = pipelineChoices.some(row => row.id === pipelineId && row.data.status === 'Archived')
  const possibleStates = salesType ? pipelineStages(entries, salesType, pipelineId) : definition.states
  const selectableStates = possibleStates.filter(state => !(isLead && state === 'Converted') && !(definition.type === 'sales-finance' && ['Paid', 'Partially paid'].includes(state)))
  const states = [...new Set([...selectableStates, ...(entry && statusOf(entry) && pipelineId === originalPipelineId ? [statusOf(entry)] : [])])]
  const pipelineField = salesType ? form.register('values.pipelineId', { onChange: event => {
    form.setValue('values.status', pipelineStages(entries, salesType, event.target.value)[0], { shouldDirty: true })
  } }) : undefined
  const usesGoogleCalendar = useWatch({ control: form.control, name: 'values.googleCalendar' }) === true
  const linkedLead = useWatch({ control: form.control, name: 'values.leadId' })
  const taskLane = useWatch({ control: form.control, name: 'values.taskLane' })
  const workflowStatus = useWatch({ control: form.control, name: 'values.status' })
  const taskBoardId = asString(useWatch({ control: form.control, name: 'values.boardId' }))
  const board = task ? taskBoardFor(entries, taskBoardId) : undefined
  const boardChanged = Boolean(initialBoard && taskBoardId !== boardKey(initialBoard))
  const boardOptions = task ? taskBoards(entries).filter(option => boardKey(option) === taskBoardId || (!option.archived && option.stages.some(stage => !stage.archived && stage.status === workflowStatus))) : []
  const billingCurrency = asString(useWatch({ control: form.control, name: 'values.currency' }))
  const fieldKind = useWatch({ control: form.control, name: 'values.kind' })
  const visibilityField = useWatch({ control: form.control, name: 'values.visibilityField' })
  const currentLeadFields = useWatch({ control: form.control, name: ['values.status', 'values.source', 'values.priority'], disabled: !isLead })
  const automationTrigger = useWatch({ control: form.control, name: 'values.trigger' })
  const automationAction = useWatch({ control: form.control, name: 'values.action' })
  const currentTaskTags = asString(useWatch({ control: form.control, name: 'values.taskTags' })).split('\n').filter(Boolean)
  const timeline = useQuery({ queryKey: ['timeline', token, entry?.id], queryFn: () => request<{ id: string; action: string; resource: string; detail?: string; createdAt: string }[]>(`/api/records/${entry?.id}/timeline`, token), enabled: !!entry && !!token && history })
  const events = timeline.data?.filter(event => activity === 'all' || (activity === 'messages' ? event.resource === 'communications' : event.action.startsWith('Note by ')))
  const submit = form.handleSubmit(async (fields, event) => {
    setError('')
    const data: Data = { ...fields.values }
    if (task && !data.leadId) data.followUpChannel = ''
    if (task) data.taskTags = asString(data.taskTags).split('\n').filter(Boolean)
    for (const field of definition.fields) {
      const value = fields.values[field.key]
      if (field.kind === 'number' && value !== '') data[field.key] = Number(value)
      if (field.kind === 'datetime-local' && typeof value === 'string' && value) data[field.key] = new Date(value).toISOString()
    }
    if (isLead) {
      data.leadFieldValues = JSON.stringify(customLeadValues)
      data.tagIds = tagIds
    }
    if (routing) {
      if (!routeMembers.length) { setError('Choose at least one person for lead routing'); return }
      data.routeMembers = routeMembers
    }
    if (definition.type === 'sales-pipeline') data.stageNames = asString(fields.values.stageNames).split(/\r?\n/).map(stage => stage.trim()).filter(Boolean)
    if (definition.type === 'lead-field') {
      data.options = fields.values.kind === 'Dropdown' ? asString(fields.values.options).split(/\r?\n/).map(value => value.trim()).filter(Boolean) : []
      if (!data.visibilityField) data.visibilityValue = ''
    }
    if (billing) {
      if (!data.studentId && !data.leadId && !asString(data.billingName).trim()) { setError('Select a student or lead, or enter the billing name'); return }
      data.billingLines = billingLines.length ? JSON.stringify(billingLines) : ''
      if (billingLines.length) {
        const totals = billingTotals(billingLines)
        Object.assign(data, { amount: totals.total, billingSubtotal: totals.subtotal, billingDiscount: totals.discount, billingTax: totals.tax })
      }
    }
    if (!entry && definition.type === 'appointments') {
      if (data.endsAt && new Date(String(data.endsAt)) <= new Date(String(data.due))) { setError('The appointment must end after it starts'); return }
      setAppointmentReview({ type: definition.type, title: fields.title, data })
      return
    }
    try {
      await onSave({ id: entry?.id, type: definition.type, title: fields.title, data })
      const button = (event?.nativeEvent as SubmitEvent | undefined)?.submitter
      if (isLead && !entry && button instanceof HTMLButtonElement && button.value === 'add-another') {
        form.reset({ title: '', values: initialValues })
        setCustomLeadValues({})
        setTagIds([])
        setCreatedAnother(true)
        window.requestAnimationFrame(() => form.setFocus('title'))
      } else {
        onClose()
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save this record') }
  })
  const perform = async (action: (id: string) => Promise<void>, close: boolean) => {
    if (!entry) return
    setActionBusy(true); setError('')
    try { await action(entry.id); if (close) onClose() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not complete this action') }
    finally { setActionBusy(false) }
  }
  const renderField = (field: Register['fields'][number]) => {
    if (definition.type === 'appointments' && ['googleMeet', 'guestEmail'].includes(field.key) && !usesGoogleCalendar) return null
    if (task && field.key === 'followUpChannel' && !linkedLead) return null
    if (billing && field.key === 'amount' && billingLines.length) return null
    if (field.key === 'targetLeadStage' && automationAction !== 'Change the linked lead stage') return null
    if (definition.type === 'lead-field' && (field.key === 'options' && fieldKind !== 'Dropdown' || field.key === 'visibilityValue' && !visibilityField)) return null
    const visibilityChoices = definition.type === 'lead-field' && field.key === 'visibilityField' ? entries.filter(record => record.type === 'lead-field' && record.id !== entry?.id && (record.data.status === 'Active' || record.id === visibilityField)) : []
    const options = field.key === 'targetLeadStage' ? automationLeadStages(entries)
      : definition.type === 'automation' && field.key === 'action' ? field.options?.filter(option => automationTrigger === 'Invoice paid' ? option !== 'Queue a call' : option !== 'Change the linked lead stage') : field.options
    const props = form.register(`values.${field.key}`)
    const choices = field.relation === 'user'
      ? people.filter(person => field.key === 'partnerUserId' ? person.role === 'PARTNER' : person.role !== 'PARTNER').map(person => ({ id: person.id, title: person.name }))
      : entries.filter(row => row.type === field.relation && row.id !== entry?.id)
    return <label key={field.key} className={field.kind === 'textarea' ? 'full-field' : field.kind === 'checkbox' ? 'check-field' : ''}>
      {field.kind !== 'checkbox' && field.label}
      {field.kind === 'textarea' ? <textarea rows={3} required={field.required || definition.type === 'lead-field' && field.key === 'options'} maxLength={16000} {...props} />
        : field.kind === 'select' || field.kind === 'relation' ? <select required={field.required || field.key === 'targetLeadStage'} disabled={definition.type === 'sales-pipeline' && !!entry && field.key === 'holds'} {...props}>
          <option value="">{routing && field.key === 'source' ? 'All intake sources' : `Select ${field.label.toLowerCase()}`}</option>
          {field.kind === 'relation' ? choices.map(choice => <option key={choice.id} value={choice.id}>{choice.title}</option>) : options?.map(option => <option key={option}>{option}</option>)}
          {visibilityChoices.map(choice => <option value={choice.id} key={choice.id}>{choice.title}</option>)}
        </select>
        : field.kind === 'checkbox' ? <><input type="checkbox" {...props} />{field.label}</>
        : <input type={field.kind || 'text'} required={field.required} step={field.kind === 'number' && field.key !== 'score' ? 'any' : undefined}
          min={field.kind === 'number' ? 0 : undefined} max={field.key === 'score' ? 100 : undefined} readOnly={activePaymentLink && field.key === 'paymentLink'} {...props} />}
    </label>
  }
  const mainFields = isLead ? definition.fields.filter(field => !leadSections.some(section => section.keys.includes(field.key))) : definition.fields
  const currentStage = board && taskStage(board, { status: workflowStatus, taskLane })
  if (appointmentReview) {
    const draft = appointmentReview.data
    const person = entries.find(record => record.id === (draft.studentId || draft.leadId))
    const host = people.find(record => record.id === draft.ownerId)
    const confirm = async () => {
      setActionBusy(true); setError('')
      try { await onSave(appointmentReview); onClose() }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not schedule the appointment') }
      finally { setActionBusy(false) }
    }
    return <Dialog title="Review appointment" onClose={() => { if (!actionBusy) setAppointmentReview(undefined) }}>
      <div className="dialog-body booking-review-details">
        <h3>{appointmentReview.title}</h3>
        <dl>
          {person && <><dt>Contact</dt><dd>{person.title}</dd></>}
          <dt>Starts</dt><dd>{appointmentTime.format(new Date(String(draft.due)))}</dd>
          {typeof draft.endsAt === 'string' && draft.endsAt && <><dt>Ends</dt><dd>{appointmentTime.format(new Date(draft.endsAt))}</dd></>}
          {draft.meetingMode && <><dt>Meeting method</dt><dd>{draft.meetingMode}</dd></>}
          {draft.location && <><dt>Location</dt><dd>{draft.location}</dd></>}
          {host && <><dt>Assignee</dt><dd>{host.name}</dd></>}
          {draft.googleCalendar && <><dt>Calendar</dt><dd>{draft.googleMeet ? 'Google Calendar with Meet' : 'Google Calendar'}</dd></>}
        </dl>
        {error && <p role="alert" className="inline-error">{error}</p>}
      </div>
      <footer className="dialog-footer">
        <button type="button" className="button secondary" disabled={actionBusy} onClick={() => { setAppointmentReview(undefined); setError('') }}>Edit details</button>
        <button type="button" className="button primary" disabled={actionBusy} onClick={() => void confirm()}>{actionBusy ? 'Saving…' : 'Confirm appointment'}</button>
      </footer>
    </Dialog>
  }
  return <Dialog title={entry ? entry.title : `Add ${definition.singular}`} description={entry ? `${definition.singular[0].toUpperCase()}${definition.singular.slice(1)} · ${entry.id}` : undefined} onClose={onClose}><form onSubmit={submit}>
    {entry && <div className="record-tabs"><button type="button" className={!history ? 'selected' : ''} onClick={() => setHistory(false)}>Details</button><button type="button" className={history ? 'selected' : ''} onClick={() => setHistory(true)}>Timeline</button></div>}
    {history ? <div className="dialog-body">
      {timeline.error && <p className="inline-error" role="alert">{timeline.error.message}</p>}
      {hasNotes && <div className="lead-record-actions" role="group" aria-label="Activity filters">
        {(['all', 'notes', 'messages'] as const).map(filter => <button type="button" className="button secondary" key={filter} aria-pressed={activity === filter} onClick={() => setActivity(filter)}>{filter[0].toUpperCase() + filter.slice(1)}</button>)}
      </div>}
      {(task || hasNotes) && token && entry && activity !== 'messages' && <div className="lead-note-form">
        <label>{hasNotes ? 'Add a note' : 'Add internal comment'}<textarea value={comment} onChange={event => setComment(event.target.value)} rows={3} maxLength={4000} /></label>
        <button type="button" className="button secondary" disabled={!comment.trim() || actionBusy} onClick={() => void perform(async id => {
          await request(`/api/records/${id}/comments`, token, { method: 'POST', body: JSON.stringify({ body: comment }) })
          setComment('')
          await timeline.refetch()
        }, false)}>{hasNotes ? 'Save note' : 'Post comment'}</button>
      </div>}
      <ul className="timeline">
        {events?.map(event => <li key={event.id}><b>{event.action}</b><span>{labelDate(event.createdAt)}</span>{event.detail && <span className="document-comment">{event.detail}</span>}</li>)}
        {entry && activity === 'all' && !events?.length && <li><b>Created</b><span>{labelDate(entry.createdAt)}</span></li>}
      </ul>
      {entry && activity === 'all' && entries.filter(row => registerByType[row.type] && (row.data.studentId === entry.id || row.data.leadId === entry.id || row.data.applicationId === entry.id)).map(row => <p key={row.id} className="timeline-related"><b>{row.title}</b><span>{statusOf(row)}</span></p>)}
    </div> : <div className="dialog-body">
      {entry?.type === 'payment' && refundedPaymentAmount(entry) > 0 && <p>Refunded {refundedPaymentAmount(entry).toFixed(2)} {asString(entry.data.currency)}</p>}
      {isLead && entry && <div className="lead-record-actions">
        {token && <button type="button" className="button secondary" aria-pressed={favouriteLead} disabled={actionBusy} onClick={() => void perform(async id => {
          await request(`/api/records/${encodeURIComponent(id)}/favourite`, token, { method: 'PUT', body: JSON.stringify({ selected: !favouriteLead }) })
          await onRefresh()
        }, false)}><Star size={16} fill={favouriteLead ? 'currentColor' : 'none'} /> Favourite</button>}
        {token && <button type="button" className="button secondary" onClick={() => { setActivity('notes'); setHistory(true) }}>Add a note</button>}
        {canEdit && !entry.data.mergedIntoId && <button type="button" className="button secondary" disabled={actionBusy || customLeadEdited || form.formState.isDirty} onClick={() => void perform(async id => {
          await onSave({ id, type: 'leads', title: entry.title, data: { archived: !archivedLead } })
        }, true)}>{archivedLead ? 'Restore lead' : 'Archive lead'}</button>}
        {token && onAppointment && !archivedLead && <button type="button" className="button secondary" disabled={actionBusy} onClick={() => void perform(async () => {
          setCopied('')
          const pages = await request<BookingPage[]>('/api/booking-pages', token)
          setBookingLinks(pages.filter(page => page.enabled))
        }, false)}>Copy booking link</button>}
        {archivedLead && <Status value={entry.data.mergedIntoId ? 'Merged into another lead' : 'Archived'} />}
      </div>}
      {isLead && bookingLinks && <div className="lead-note-form">
        {!bookingLinks.length ? <p role="status">Publish a booking page in Appointments to copy its link.</p> : bookingLinks.map(page => {
          const url = window.location.origin + bookingPagePath(page)
          return <div className="lead-record-actions" key={page.id}><label>{page.name}<input value={url} readOnly onFocus={event => event.currentTarget.select()} /></label><button type="button" className="button secondary" onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(page.id)).catch(() => undefined)}>{copied === page.id ? 'Copied' : 'Copy link'}</button></div>
        })}
      </div>}
      {isLead && entry && token && canEdit && <LeadPortalLink lead={entry} token={token} />}
      {createdAnother && <p className="lead-created-message" role="status">Lead created. You can add another now.</p>}
      <fieldset disabled={!canEdit || form.formState.isSubmitting || actionBusy} className="field-grid">
        <label>{definition.title || 'Name'}<input {...form.register('title')} required readOnly={!!entry && definition.type === 'lead-stage'} maxLength={definition.type === 'lead-stage' ? 60 : 200} placeholder={definition.title || `Enter ${definition.singular} name`} />
          {form.formState.errors.title && <span className="inline-error">{form.formState.errors.title.message}</span>}</label>
        {salesType && <label>Pipeline<select {...pipelineField} disabled={isLead && !!entry && statusOf(entry) === 'Converted'}>
          <option value="">Main pipeline</option>
          {pipelineChoices.filter(row => row.data.status === 'Active' || row.id === originalPipelineId).map(row => <option key={row.id} value={row.id} disabled={row.data.status === 'Archived'}>{row.title}{row.data.status === 'Archived' ? ' (archived)' : ''}</option>)}
        </select></label>}
        <label>{salesType ? 'Stage' : 'Status'}<select {...form.register('values.status')} disabled={archivedPipeline || !!entry && (isLead && statusOf(entry) === 'Converted' || task && statusOf(entry) === 'Approval needed')}>{states.map(state => <option key={state}>{state}</option>)}</select></label>
        {board && <>
          {entry && (boardOptions.length > 1 || boardChanged) && <label>Task board<select value={taskBoardId} disabled={statusOf(entry) === 'Approval needed'} onChange={event => {
            const target = boardOptions.find(option => boardKey(option) === event.target.value)
            const lane = target?.stages.find(stage => !stage.archived && stage.status === workflowStatus)
            if (!target || !lane) return
            form.setValue('values.boardId', boardKey(target), { shouldDirty: true })
            form.setValue('values.taskLane', lane.id, { shouldDirty: true })
            const previousType = asString(form.getValues('values.taskType'))
            form.setValue('values.taskType', target.types.includes(previousType) ? previousType : '', { shouldDirty: true })
            form.setValue('values.taskTags', currentTaskTags.filter(tag => target.tags.includes(tag)).join('\n'), { shouldDirty: true })
          }}>{boardOptions.map(option => <option key={boardKey(option)} value={boardKey(option)}>{option.title}</option>)}</select></label>}
          {boardChanged && <p className="full-field">Task types and tags are limited to the destination board.</p>}
          <label>Task stage<select value={currentStage?.id || ''} disabled={entry?.data.status === 'Approval needed'} onChange={event => {
            const stage = board.stages.find(item => item.id === event.target.value)
            if (stage) {
              form.setValue('values.taskLane', stage.id, { shouldDirty: true })
              form.setValue('values.status', stage.status, { shouldDirty: true })
            }
          }}>{board.stages.filter(item => !item.archived || item.id === currentStage?.id).map(item => <option key={item.id} value={item.id} disabled={item.archived}>{item.name}</option>)}</select></label>
          {board.types.length > 0 && <label>Task type<select {...form.register('values.taskType')}><option value="">No type</option>
            {[...new Set([...board.types, boardChanged ? '' : asString(entry?.data.taskType)].filter(Boolean))].map(value => <option key={value}>{value}</option>)}</select></label>}
          {(board.tags.length > 0 || currentTaskTags.length > 0) && <fieldset className="booking-hosts full-field"><legend>Task tags</legend>
            {[...new Set([...board.tags, ...currentTaskTags])].map(tag => <label className="check-field" key={tag}>
              <input type="checkbox" checked={currentTaskTags.includes(tag)} onChange={event => form.setValue('values.taskTags',
                (event.target.checked ? [...currentTaskTags, tag] : currentTaskTags.filter(value => value !== tag)).join('\n'), { shouldDirty: true })} /> {tag}
            </label>)}
          </fieldset>}
        </>}
        {mainFields.map(renderField)}
        {isLead && workspaceTags.length > 0 && <fieldset className="booking-hosts full-field">
          <legend>Tags</legend>
          {workspaceTags.map(row => <label key={row.id} className="check-field"><input type="checkbox" checked={tagIds.includes(row.id)} disabled={tagIds.length >= 30 && !tagIds.includes(row.id)}
            onChange={event => setTagIds(event.target.checked ? [...tagIds, row.id] : tagIds.filter(id => id !== row.id))} />{row.title}{row.data.status === 'Archived' ? ' (archived)' : ''}</label>)}
        </fieldset>}
        {routing && <fieldset className="booking-hosts full-field">
          <legend>Assignment rotation</legend>
          <p>New enquiries are assigned to these staff in the order shown. A source-specific rule takes precedence over the rule for all sources.</p>
          {routeMembers.length > 0 && <ol>{routeMembers.map((id, index) => <li key={id}><span>{people.find(person => person.id === id)?.name || 'Unavailable staff member'}</span>
            <button type="button" className="text-button" disabled={index === 0} onClick={() => {
              const next = [...routeMembers];
              [next[index - 1], next[index]] = [next[index], next[index - 1]]
              setRouteMembers(next)
            }}>Move up</button>
            <button type="button" className="text-button" onClick={() => setRouteMembers(routeMembers.filter(member => member !== id))}>Remove</button>
          </li>)}</ol>}
          <label>Add to rotation<select value="" disabled={routeMembers.length >= 30} onChange={event => { if (event.target.value) setRouteMembers([...routeMembers, event.target.value]) }}>
            <option value="">Choose staff</option>{people.filter(person => ['ADMIN', 'MANAGER', 'CALLER'].includes(person.role) && !person.accessRestrictions?.includes('leads') && !routeMembers.includes(person.id)).map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select></label>
        </fieldset>}
        {isLead && leadSections.map(section => <details className="lead-form-section full-field" key={section.title}>
          <summary>{section.title}</summary>
          <div className="field-grid">{definition.fields.filter(field => section.keys.includes(field.key)).map(renderField)}</div>
        </details>)}
      </fieldset>
      {isLead && <LeadCustomFields entries={entries} values={customLeadValues} fields={{ status: currentLeadFields[0], source: currentLeadFields[1], priority: currentLeadFields[2] }} editing={!!entry}
        disabled={!canEdit || form.formState.isSubmitting || actionBusy} onChange={(id, value) => setCustomLeadValues(current => ({ ...current, [id]: value }))} />}
      {billing && <BillingLines items={billingLines} currency={billingCurrency} disabled={!canEdit || settled || activePaymentLink || form.formState.isSubmitting} update={setBillingLines} />}
    </div>}
    {entry?.type === 'appointments' && !history && <AppointmentGoogleDetails record={entry} token={canEdit ? token : ''} busy={actionBusy || form.formState.isDirty} onRetry={() => void perform(async id => {
      await request('/api/records/' + encodeURIComponent(id) + '/google-calendar', token, { method: 'POST' })
      await onRefresh()
    }, false)} />}
    {entry?.type === 'appointments' && !history && entry.data.bookingGuest && <div className="dialog-body booking-review-details">
      <h3>Public booking</h3>
      <dl><dt>Guest</dt><dd>{entry.data.bookingGuest}</dd><dt>Email</dt><dd>{entry.data.bookingEmail}</dd>
        {entry.data.bookingPhone && <><dt>Phone</dt><dd>{entry.data.bookingPhone}</dd></>}</dl>
      {Array.isArray(entry.data.bookingAnswers) && entry.data.bookingAnswers.length > 0 && <ul>{entry.data.bookingAnswers.map((answer, index) => <li key={index}>{answer}</li>)}</ul>}
    </div>}
    {entry?.type === 'leads' && !history && <LeadAttribution record={entry} />}
    {entry?.type === 'hr-attendance' && !history && <AttendanceEvidence entry={entry} token={token} />}
    {entry?.type === 'automation-run' && Array.isArray(entry.data.history) && <div className="dialog-body booking-review-details"><h3>Step history</h3><ol>{entry.data.history.map((item, index) => <li key={index}>{item}</li>)}</ol>{entry.data.nextAt && <p>Resumes {labelDate(asString(entry.data.nextAt))}</p>}</div>}
    {entry?.type === 'partners' && canEdit && token && !history && !entry.data.partnerUserId && ['Active', 'Invited'].includes(statusOf(entry)) &&
      <PartnerInviteAction id={entry.id} email={asString(entry.data.email)} token={token} disabled={form.formState.isDirty || form.formState.isSubmitting} />}
    {broadcast && entry?.data.delivery && <p className="register-footnote">{entry.data.delivery}</p>}
    {entry?.type === 'quote' && <div className="dialog-body"><button type="button" className="button secondary" onClick={() => printInvoice(entry, entries, user.company)}>Print quote</button></div>}
    {canSendBilling && !history && <div className="dialog-body booking-review-details">
      {billingEmailSent ? <p role="status">The email provider accepted the document.</p> : !billingEmail ? <p>Save a billing email address to send this document.</p> : confirmBillingEmail ? <>
        <p>Send the saved document to <strong>{billingEmail}</strong>?</p>
        <button type="button" className="button primary" disabled={actionBusy || form.formState.isDirty || billingLinesEdited} onClick={() => void perform(async id => {
          await request(`/api/billing-documents/${encodeURIComponent(id)}/send`, token, { method: 'POST', body: JSON.stringify({ email: billingEmail }) })
          await onRefresh()
          if (entry.type === 'quote' && statusOf(entry) === 'Draft') form.setValue('values.status', 'Sent')
          setBillingEmailSent(true)
        }, false)}>Confirm email</button>
        <button type="button" className="button secondary" disabled={actionBusy} onClick={() => setConfirmBillingEmail(false)}>Back</button>
      </> : <button type="button" className="button secondary" disabled={actionBusy || form.formState.isDirty || billingLinesEdited} onClick={() => setConfirmBillingEmail(true)}>{entry.type === 'quote' ? 'Email quote' : 'Email invoice'}</button>}
    </div>}
    {canGeneratePaymentLink && !history && <div className="dialog-body booking-review-details">
      <h3>Razorpay payment link</h3>
      {activePaymentLink && <p><a href={asString(entry.data.paymentLink)} target="_blank" rel="noreferrer">Open payment link</a></p>}
      <button type="button" className="button secondary" disabled={actionBusy || form.formState.isDirty || billingLinesEdited}
        onClick={() => void perform(async id => {
          const invoice = await request<Entry>(`/api/invoices/${encodeURIComponent(id)}/payment-link${activePaymentLink ? '/cancel' : ''}`, token, { method: 'POST' })
          form.setValue('values.paymentLink', asString(invoice.data.paymentLink))
          await onRefresh()
        }, false)}>{activePaymentLink ? 'Cancel Razorpay link' : 'Create Razorpay link'}</button>
    </div>}
    {error && <p className="dialog-error inline-error" role="alert">{error}</p>}
    <footer className="dialog-footer">{canQueueBroadcast && <button type="button" className="button secondary" disabled={actionBusy || form.formState.isDirty} onClick={() => void perform(async id => { await request(`/api/broadcasts/${id}/queue`, token, { method: 'POST' }); await onRefresh() }, true)}>Queue broadcast</button>}{entry?.type === 'sales-finance' && !['Draft', 'Void'].includes(statusOf(entry)) && <button type="button" className="button secondary" onClick={() => printInvoice(entry, entries, user.company)}>Print invoice</button>}{canReview && (['approve', 'return'] as const).map(decision => <button key={decision} type="button" className="button secondary" disabled={actionBusy} onClick={() => void perform(async id => { await request(`/api/records/${id}/review`, token, { method: 'POST', body: JSON.stringify({ decision }) }); await onRefresh() }, true)}>{decision === 'approve' ? 'Approve task' : 'Return to assignee'}</button>)}{canEdit && entry && isLead && !archivedLead && statusOf(entry) !== 'Converted' && onConvert && <button type="button" className="button secondary" disabled={actionBusy} onClick={() => void perform(onConvert, true)}>Convert to student</button>}{canEdit && !archivedLead && entry?.data.callConsent === true && onQueue && <button type="button" className="button secondary" disabled={actionBusy} onClick={() => void perform(onQueue, false)}>Queue call</button>}
      <div className="spacer" />
      {onFollowUp && entry?.type === 'leads' && !archivedLead && <button type="button" className="button secondary" disabled={form.formState.isDirty || actionBusy} onClick={() => onFollowUp(entry)}>Schedule follow-up</button>}
      {onOpportunity && entry && !archivedLead && ['leads', 'contact', 'company'].includes(entry.type) && <button type="button" className="button secondary" disabled={form.formState.isDirty || actionBusy} onClick={() => onOpportunity(entry)}>Create opportunity</button>}
      {onAppointment && entry && !archivedLead && ['leads', 'student'].includes(entry.type) && <button type="button" className="button secondary" disabled={form.formState.isDirty || actionBusy} onClick={() => onAppointment(entry)}>Book appointment</button>}
      {onDocuments && hasStudent && <button type="button" className="button secondary" disabled={form.formState.isDirty || actionBusy} onClick={() => onDocuments(studentId)}>Open student documents</button>}
      <button type="button" className="button secondary" onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</button>
      {canEdit && !history && <button type="submit" className="button primary" disabled={form.formState.isSubmitting || actionBusy}>{form.formState.isSubmitting ? 'Saving…' : !entry && definition.type === 'appointments' ? 'Review appointment' : 'Save'}</button>}
      {canEdit && !history && isLead && !entry && <button type="submit" value="add-another" className="button secondary" disabled={form.formState.isSubmitting || actionBusy}>Save and add another</button>}
    </footer>
  </form></Dialog>
}

function LeadAttribution({ record }: { record: Entry }) {
  const fields = [
    ['Submission ID', record.data.sourceSubmissionId], ['Form ID', record.data.sourceFormId],
    ['Campaign ID', record.data.sourceCampaignId], ['Ad ID', record.data.sourceAdId], ['Click ID', record.data.sourceClickId],
  ].filter(([, value]) => Boolean(value))
  if (!fields.length) return null
  return <details className="dialog-body lead-attribution"><summary>Lead source details</summary><dl>{fields.map(([label, value]) => <div key={String(label)}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></details>
}

function RecordImport({ definition, entries, people, onSave, onClose }: { definition: Register; entries: Entry[]; people: User[]; onSave: (input: SaveInput) => Promise<Entry>; onClose: () => void }) {
  const [rows, setRows] = useState<SaveInput[]>([])
  const [result, setResult] = useState('')
  const [busy, setBusy] = useState(false)
  const isLead = definition.type === 'leads'
  const plural = `${definition.singular}s`
  const parse = async (file: File) => {
    setRows([])
    if (file.size > 2_000_000) { setResult('Choose a CSV under 2 MB.'); return }
    const parsed = Papa.parse<Record<string, string>>(await file.text(), { header: true, skipEmptyLines: 'greedy', transformHeader: header => header.replace(/^\uFEFF/, '').trim().toLowerCase() })
    const headers = parsed.meta.fields || []
    if (!['email', 'phone'].some(key => headers.includes(key)) || (!headers.includes('name') && !headers.includes('full name'))) { setResult('The CSV needs a name and an email or phone column.'); return }
    const sameType = entries.filter(entry => entry.type === definition.type)
    const emails = new Set(sameType.map(entry => asString(entry.data.email).trim().toLowerCase()))
    const phones = new Set(sameType.map(entry => asString(entry.data.phone).replace(/[\s()-]/g, '')))
    const failedRows = new Set(parsed.errors.flatMap(error => typeof error.row === 'number' ? [error.row] : []))
    const custom = isLead ? entries.filter(entry => entry.type === 'lead-field' && entry.data.status === 'Active') : []
    let duplicate = 0; let invalid = 0
    const ready = parsed.data.slice(0, 1000).flatMap((row, index) => {
      const title = (row.name || row['full name'] || '').trim(); const email = (row.email || '').trim().toLowerCase()
      const phone = (row.phone || '').trim().replace(/^'(?=\+)/, '').replace(/[\s()-]/g, '')
      if (failedRows.has(index) || !title || title.length > 200 || (email ? !z.email().safeParse(email).success : !/^\+[1-9]\d{7,14}$/.test(phone))) { invalid++; return [] }
      if (isLead ? Boolean(email && emails.has(email) || phone && phones.has(phone)) : email ? emails.has(email) : phones.has(phone)) {
        duplicate++
        return []
      }
      const status = row.status?.trim() || definition.states[0]
      const data: Data = { email, status }
      if (!definition.states.includes(status) || (isLead && status === 'Converted')) { invalid++; return [] }
      for (const field of definition.fields) {
        if (field.key === 'email') continue
        const raw = (row[field.key.toLowerCase()] || row[field.label.toLowerCase()] || (field.key === 'destination' ? row.country : '') || '').trim()
        if (!raw) continue
        if (field.kind === 'checkbox') {
          if (!/^(true|false|yes|no|1|0)$/i.test(raw)) { invalid++; return [] }
          data[field.key] = /^(true|yes|1)$/i.test(raw)
        } else if (field.kind === 'number') {
          const number = Number(raw)
          if (!Number.isFinite(number) || (field.key === 'score' && (!Number.isInteger(number) || number < 0 || number > 100))) { invalid++; return [] }
          data[field.key] = number
        } else if (field.kind === 'date') {
          if (!z.iso.date().safeParse(raw).success) { invalid++; return [] }
          data[field.key] = raw
        } else if (field.kind === 'datetime-local') {
          const date = new Date(raw)
          if (Number.isNaN(date.getTime())) { invalid++; return [] }
          data[field.key] = date.toISOString()
        } else if (field.kind === 'relation') {
          const choices = field.relation === 'user' ? people.map(person => ({ id: person.id, name: person.name })) : entries.filter(entry => entry.type === field.relation).map(entry => ({ id: entry.id, name: entry.title }))
          const matches = choices.filter(choice => choice.id === raw || choice.name.toLowerCase() === raw.toLowerCase())
          if (matches.length !== 1) { invalid++; return [] }
          data[field.key] = matches[0].id
        } else {
          if (raw.length > 16000) { invalid++; return [] }
          data[field.key] = isLead && field.key === 'phone' ? phone : field.key.endsWith('Phone') || field.key === 'phone' ? raw.replace(/^'(?=\+)/, '') : raw
        }
      }
      if (custom.length) data.leadFieldValues = JSON.stringify(Object.fromEntries(custom.map(field => [field.id, (row[`custom: ${field.title.toLowerCase()}`] || '').trim()]).filter(([, value]) => value)))
      if (email) emails.add(email)
      if (phone) phones.add(phone)
      return [{ type: definition.type, title, data }]
    })
    setRows(ready); setResult(`${ready.length} ready · ${duplicate} duplicates · ${invalid} invalid${parsed.data.length > 1000 ? ' · first 1,000 rows reviewed' : ''}`)
  }
  const submit = async () => {
    setBusy(true)
    const failed: SaveInput[] = []
    for (const row of rows) { try { await onSave(row) } catch { failed.push(row) } }
    setResult(`${rows.length - failed.length} imported · ${failed.length} could not be saved`); setRows(failed); setBusy(false)
  }
  const chooseFile = async (file: File) => {
    setBusy(true)
    try { await parse(file) }
    catch { setResult('Could not read this CSV.') }
    finally { setBusy(false) }
  }
  return <Dialog title={`Import ${plural}`} description={`Upload a CSV with a name and an email or phone number for each ${definition.singular}. Additional columns can match field names or a previous export.`} onClose={() => { if (!busy) onClose() }}>
    <div className="dialog-body">
      <label className="upload-zone"><FileUp size={24} /> Select CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={event => { if (event.target.files?.[0]) void chooseFile(event.target.files[0]) }} /></label>
      <p role="status">{result}</p>
      {rows.length > 0 && <ul className="import-preview">{rows.slice(0, 5).map(row => <li key={String(row.data.email || row.data.phone)}>{row.title} · {row.data.email || row.data.phone}</li>)}</ul>}
    </div>
    <footer className="dialog-footer">
      <button className="button secondary" onClick={onClose} disabled={busy}>Close</button>
      <button className="button primary" onClick={() => void submit()} disabled={busy || !rows.length}>{busy ? 'Working…' : `Import ${rows.length || ''}`}</button>
    </footer>
  </Dialog>
}
