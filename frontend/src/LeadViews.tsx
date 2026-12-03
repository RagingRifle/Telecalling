import { useState } from 'react'
import { Columns3, ListFilter, SlidersHorizontal } from 'lucide-react'
import type { SaveInput } from './api'
import { Dialog } from './ui'
import { asString } from './workspace'
import type { Entry, Register, User } from './workspace'

export const leadPageSizes = [12, 25, 50, 100]
export const defaultLeadColumns = ['phone', 'source', 'destination', 'ownerId', 'score']

export const defaultLeadView = {
  search: '', stage: '', source: '', assignee: '', priority: '', followUp: '', pipeline: '', tag: '',
  scope: 'active' as 'active' | 'favourites' | 'archived',
  columns: defaultLeadColumns, board: false, pageSize: 12,
  sortColumn: '', descending: false,
}

export type LeadView = typeof defaultLeadView

export function leadColumns(register: Register) {
  return [
    ...register.fields.filter(field => !['textarea', 'checkbox'].includes(field.kind || '')).map(({ key, label }) => ({ key, label })),
    { key: 'createdAt', label: 'Created on' },
    { key: 'updatedAt', label: 'Last updated' },
    { key: 'pipelineId', label: 'Pipeline' },
  ]
}

export function fromSavedLeadView(entry: Entry, register: Register): LeadView {
  const { data } = entry
  const fields = leadColumns(register)
  const selected = data.columns
  const available = new Set(fields.map(field => field.key))
  const columns = Array.isArray(selected) ? [...new Set(selected.filter(key => available.has(key)))] : defaultLeadColumns
  const sortColumn = asString(data.sortColumn)
  return {
    search: asString(data.search), stage: asString(data.stage), source: asString(data.source),
    assignee: asString(data.assignee), priority: asString(data.priority), followUp: asString(data.followUp), pipeline: asString(data.pipeline), tag: asString(data.tag),
    scope: data.scope === 'archived' || data.scope === 'favourites' ? data.scope : 'active',
    columns, board: data.board === true,
    pageSize: typeof data.pageSize === 'number' && leadPageSizes.includes(data.pageSize) ? data.pageSize : 12,
    sortColumn: ['title', 'status', ...fields.map(field => field.key)].includes(sortColumn) ? sortColumn : '',
    descending: data.descending === true,
  }
}

export function matchesLeadFollowUp(entry: Entry, filter: string, today: number, tomorrow: number) {
  const due = Date.parse(asString(entry.data.due))
  if (filter === 'unset') return Number.isNaN(due)
  if (filter === 'scheduled') return !Number.isNaN(due)
  if (filter === 'overdue') return due < today
  if (filter === 'today') return due >= today && due < tomorrow
  if (filter === 'upcoming') return due >= tomorrow
  return true
}

export function withNextFollowUp(leads: Entry[], entries: Entry[]) {
  const next = new Map<string, string>()
  for (const task of entries) {
    if (task.type !== 'tasks-workflows' || task.data.taskArchived === true || !task.data.followUpChannel || ['Completed', 'Cancelled'].includes(asString(task.data.status))) continue
    const leadId = asString(task.data.leadId)
    const due = asString(task.data.due)
    if (!leadId || Number.isNaN(Date.parse(due))) continue
    const existing = next.get(leadId)
    if (!existing || Date.parse(due) < Date.parse(existing)) next.set(leadId, due)
  }
  return leads.map(lead => {
    const due = next.get(lead.id)
    const original = Date.parse(asString(lead.data.due))
    return due && (Number.isNaN(original) || Date.parse(due) < original) ? { ...lead, data: { ...lead.data, due } } : lead
  })
}

function matchingLeads(records: Entry[], by: 'email' | 'phone') {
  const groups = new Map<string, Entry[]>()
  for (const record of records) {
    const value = asString(record.data[by]).trim()
    const key = by === 'email' ? value.toLowerCase() : value.replace(/[^\d]/g, '')
    if (!key || (by === 'phone' && key.length < 7)) continue
    const group = groups.get(key)
    if (group) group.push(record)
    else groups.set(key, [record])
  }
  return [...groups].filter(([, group]) => group.length > 1)
}

export function DuplicateLeads({ records, onOpen, onClose, onMerge }: { records: Entry[]; onOpen: (entry: Entry) => void; onClose: () => void; onMerge?: (primary: Entry, duplicate: Entry) => Promise<Entry> }) {
  const [candidates, setCandidates] = useState<Entry[]>()
  const [keep, setKeep] = useState('')
  const [archive, setArchive] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const byEmail = matchingLeads(records, 'email')
  const byPhone = matchingLeads(records, 'phone')
  const submitting = async () => {
    const primary = candidates?.find(row => row.id === keep)
    const duplicate = candidates?.find(row => row.id === archive)
    if (!primary || !duplicate || primary.id === duplicate.id || !onMerge) return
    setBusy(true); setError('')
    try { const saved = await onMerge(primary, duplicate); onClose(); onOpen(saved) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not merge leads') }
    finally { setBusy(false) }
  }
  if (candidates) return <Dialog title="Merge duplicate leads" description="The lead you keep receives missing profile details. The other lead moves to the archive, and its activity remains available to staff with access." onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={event => { event.preventDefault(); void submitting() }}>
      <div className="dialog-body form-grid">
        <label>Lead to keep<select required value={keep} onChange={event => { setKeep(event.target.value); if (event.target.value === archive) setArchive('') }}>
          <option value="">Select lead</option>{candidates.map(row => <option key={row.id} value={row.id}>{row.title} · {asString(row.data.status) || 'Active'}</option>)}
        </select></label>
        <label>Duplicate to archive<select required value={archive} onChange={event => setArchive(event.target.value)}>
          <option value="">Select duplicate</option>{candidates.filter(row => row.id !== keep && row.data.status !== 'Converted').map(row => <option key={row.id} value={row.id}>{row.title} · {asString(row.data.status) || 'Active'}</option>)}
        </select></label>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer">
        <button type="button" className="button secondary" disabled={busy} onClick={() => setCandidates(undefined)}>Back</button>
        <button className="button primary" disabled={busy || !keep || !archive}>{busy ? 'Merging…' : 'Merge and archive duplicate'}</button>
      </footer>
    </form>
  </Dialog>
  return <Dialog title="Possible duplicate leads" description="Review leads that share a phone number or email address." onClose={onClose}>
    <div className="dialog-body lead-views">
      {!byEmail.length && !byPhone.length && <p>No matching contacts among your accessible leads.</p>}
      {([['Email', byEmail], ['Phone', byPhone]] as const).map(([label, groups]) => groups.map(([key, group]) => <section className="duplicate-lead-group" key={`${label}-${key}`}>
        <h3>{label} <span>{label === 'Phone' ? asString(group[0].data.phone) : key}</span></h3>
        <ul className="lead-view-list">{group.map(record => <li key={record.id}>
          <button type="button" className="text-button" onClick={() => { onClose(); onOpen(record) }}>{record.title}</button>
          <span>{asString(record.data.status) || 'Unspecified'}</span>
        </li>)}</ul>
        {onMerge && group.filter(row => row.data.archived !== true).length > 1 && group.some(row => row.data.archived !== true && row.data.status !== 'Converted') &&
          <button type="button" className="button secondary" onClick={() => { setKeep(''); setArchive(''); setError(''); setCandidates(group.filter(row => row.data.archived !== true)) }}>Merge leads</button>}
      </section>))}
    </div>
    <footer className="dialog-footer"><button type="button" className="button secondary" onClick={onClose}>Close</button></footer>
  </Dialog>
}

type Props = {
  options: LeadView
  register: Register
  people: User[]
  stages: string[]
  sources: string[]
  saved: Entry[]
  activeView: string
  onChange: (options: Partial<LeadView>) => void
  onApply: (view?: Entry) => void
  onSave: (input: SaveInput) => Promise<Entry>
}

export function LeadViewTools({ options, register, people, stages, sources, saved, activeView, onChange, onApply, onSave }: Props) {
  const [panel, setPanel] = useState<'filters' | 'columns' | 'views'>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = saved.find(entry => entry.id === activeView)
  const filters = [options.stage, options.source, options.assignee, options.priority, options.followUp].filter(Boolean).length
  const priorities = register.fields.find(field => field.key === 'priority')?.options || []
  const fields = leadColumns(register)

  const save = async (entry?: Entry, remove = false) => {
    setError('')
    setBusy(true)
    try {
      const result = await onSave({
        id: entry?.id, type: 'lead-view', title: remove ? entry?.title || '' : name.trim(),
        data: remove ? { archived: true } : { ...options, archived: false },
      })
      if (remove && entry?.id === activeView) onApply()
      if (!remove) onApply(result)
      setPanel(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the lead view')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <button className="button secondary" type="button" onClick={() => setPanel('filters')}><ListFilter size={16} /> Filters{filters ? ` (${filters})` : ''}</button>
    <button className="button secondary" type="button" onClick={() => { setName(active?.title || ''); setError(''); setPanel('views') }}><SlidersHorizontal size={16} /> {active?.title || 'Saved views'}</button>
    {!options.board && <button className="button secondary" type="button" onClick={() => setPanel('columns')}><Columns3 size={16} /> Columns</button>}
    {panel === 'filters' && <Dialog title="Lead filters" onClose={() => setPanel(undefined)}>
      <div className="dialog-body field-grid">
        <label>Stage<select value={options.stage} onChange={event => onChange({ stage: event.target.value })}><option value="">All stages</option>{stages.map(stage => <option key={stage}>{stage}</option>)}</select></label>
        <label>Source<select value={options.source} onChange={event => onChange({ source: event.target.value })}><option value="">All sources</option>{sources.map(source => <option key={source}>{source}</option>)}</select></label>
        <label>Assigned to<select value={options.assignee} onChange={event => onChange({ assignee: event.target.value })}><option value="">Anyone</option><option value="unassigned">Unassigned</option>{people.filter(person => person.role !== 'PARTNER').map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label>Priority<select value={options.priority} onChange={event => onChange({ priority: event.target.value })}><option value="">All priorities</option>{priorities.map(priority => <option key={priority}>{priority}</option>)}</select></label>
        <label>Follow-up<select value={options.followUp} onChange={event => onChange({ followUp: event.target.value })}><option value="">Any date</option><option value="scheduled">Scheduled</option><option value="overdue">Overdue</option><option value="today">Today</option><option value="upcoming">Upcoming</option><option value="unset">No date</option></select></label>
      </div>
      <footer className="dialog-footer">
        <button type="button" className="button secondary" onClick={() => onChange({ stage: '', source: '', assignee: '', priority: '', followUp: '' })}>Clear filters</button>
        <button type="button" className="button primary" onClick={() => setPanel(undefined)}>Done</button>
      </footer>
    </Dialog>}
    {panel === 'columns' && <Dialog title="Lead columns" description="Name and status are always visible." onClose={() => setPanel(undefined)}>
      <div className="dialog-body field-grid">{fields.map(({ key, label }) => <label className="check-field" key={key}>
        <input type="checkbox" checked={options.columns.includes(key)} onChange={event => {
          const selected = new Set(options.columns)
          if (event.target.checked) selected.add(key)
          else selected.delete(key)
          onChange({ columns: [...selected] })
        }} />{label}
      </label>)}</div>
      <footer className="dialog-footer">
        <button type="button" className="button secondary" onClick={() => onChange({ columns: defaultLeadColumns })}>Reset columns</button>
        <button type="button" className="button primary" onClick={() => setPanel(undefined)}>Done</button>
      </footer>
    </Dialog>}
    {panel === 'views' && <Dialog title="Saved lead views" description="A view keeps your search, filters, columns, and layout." onClose={() => { if (!busy) setPanel(undefined) }}>
      <div className="dialog-body lead-views">
        <button type="button" className="button secondary" disabled={busy} onClick={() => { onApply(); setPanel(undefined) }}>Reset to all leads</button>
        {saved.length > 0 && <ul className="lead-view-list">{saved.map(entry => <li key={entry.id}>
          <button type="button" className="button secondary" aria-pressed={entry.id === activeView} disabled={busy} onClick={() => { onApply(entry); setPanel(undefined) }}>{entry.title}</button>
          <button type="button" className="text-button" aria-label={`Remove ${entry.title} view`} disabled={busy} onClick={() => void save(entry, true)}>Remove</button>
        </li>)}</ul>}
        <label>View name<input value={name} disabled={busy} maxLength={100} onChange={event => setName(event.target.value)} /></label>
        {error && <p role="alert" className="inline-error">{error}</p>}
      </div>
      <footer className="dialog-footer">
        {active && <button type="button" className="button secondary" disabled={busy || !name.trim()} onClick={() => void save(active)}>Update view</button>}
        <button type="button" className="button primary" disabled={busy || !name.trim()} onClick={() => void save()}>Save as new view</button>
      </footer>
    </Dialog>}
  </>
}
