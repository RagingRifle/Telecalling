import { useState } from 'react'
import type { SaveInput } from './api'
import { RegisterView } from './Register'
import { automationLeadStages } from './sales-pipelines'
import { Dialog, Empty } from './ui'
import { asString, type Data, type Entry, type Register, type User } from './workspace'

const emptyFilters = { mode: 'Refreshing', shared: false, stage: '', source: '', assignee: '', createdDays: 0, inactiveDays: 0 }
const day = 86_400_000

function matchingIds(entries: Entry[], data: Data) {
  const recent = new Map<string, number>()
  for (const entry of entries) {
    const leadId = asString(entry.data.leadId)
    if (!leadId || !['communications', 'tasks-workflows', 'appointments'].includes(entry.type)) continue
    recent.set(leadId, Math.max(Date.parse(entry.updatedAt), recent.get(leadId) || 0))
  }
  const now = Date.now()
  const createdSince = data.createdDays ? now - Number(data.createdDays) * day : 0
  const inactiveBefore = data.inactiveDays ? now - Number(data.inactiveDays) * day : now
  return entries.filter(row => row.type === 'leads' && row.data.archived !== true
    && (!data.stage || row.data.status === data.stage)
    && (!data.source || row.data.source === data.source)
    && (!data.assignee || (row.ownerId || row.data.ownerId || 'unassigned') === data.assignee)
    && Date.parse(row.createdAt) >= createdSince
    && (!data.inactiveDays || Math.max(Date.parse(row.updatedAt), recent.get(row.id) || 0) <= inactiveBefore)).map(row => row.id)
}

export function LeadLists({ register, entries, people, user, token, onOpen, onSave, onAdd }: {
  register: Register; entries: Entry[]; people: User[]; user: User; token: string
  onOpen: (row: Entry) => void; onSave: (input: SaveInput) => Promise<Entry>; onAdd: (pipelineId?: string) => void
}) {
  const lists = entries.filter(row => row.type === 'lead-list' && row.data.archived !== true).sort((a, b) => a.title.localeCompare(b.title))
  const [selectedId, setSelectedId] = useState('')
  const selected = lists.find(row => row.id === selectedId) ?? lists[0]
  const [editing, setEditing] = useState<{ id?: string; title: string; data: Data }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const owned = selected && (selected.ownerId || selected.data.ownerId) === user.id
  const start = (row?: Entry) => { setError(''); setEditing({ id: row?.id, title: row?.title ?? '', data: { ...emptyFilters, ...row?.data } }) }
  const set = (change: Data) => setEditing(current => current && ({ ...current, data: { ...current.data, ...change } }))
  const stageOptions = [...new Set([...automationLeadStages(entries), 'Converted', asString(editing?.data.stage)].filter(Boolean))]
  const sources = [...new Set(entries.filter(row => row.type === 'leads').map(row => asString(row.data.source)).concat(register.fields.find(field => field.key === 'source')?.options || []).filter(Boolean))].sort()
  const ids = selected ? new Set(selected.data.mode === 'Fixed' && Array.isArray(selected.data.members) ? selected.data.members : matchingIds(entries, selected.data)) : undefined
  const save = async (archive = false) => {
    if (!editing) return
    setError('')
    const data: Data = { ...editing.data, archived: archive }
    if (!archive && data.mode === 'Fixed') {
      const members = matchingIds(entries, data)
      if (members.length > 100) { setError('Narrow the filters to 100 leads or choose a refreshing list.'); return }
      data.members = members
    }
    setBusy(true)
    try {
      const row = await onSave({ id: editing.id, type: 'lead-list', title: editing.title.trim(), data })
      setSelectedId(archive ? '' : row.id); setEditing(undefined)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the list') }
    finally { setBusy(false) }
  }
  return <>
    <div className="glass-card register-tools">
      {selected && <label>Lead list<select value={selected.id} onChange={event => setSelectedId(event.target.value)}>
        {lists.map(row => <option key={row.id} value={row.id}>{row.title}{row.data.shared === true ? ' (shared)' : ''}</option>)}
      </select></label>}
      {owned && <button className="button secondary" type="button" onClick={() => start(selected)}>Edit list</button>}
      <button className="button primary" type="button" onClick={() => start()}>New list</button>
    </div>
    {selected ? <RegisterView key={selected.id + selected.updatedAt} register={register} entries={entries} people={people} token={token} onOpen={onOpen} onAdd={onAdd} onSave={onSave}
      limitTo={ids} initialView={{ columns: ['phone', 'source', 'ownerId', 'due'] }} />
      : <Empty title="No lead lists yet" description="Create a fixed list or save filters that refresh as leads change." />}
    {editing && <Dialog title={editing.id ? 'Edit lead list' : 'New lead list'} onClose={() => { if (!busy) setEditing(undefined) }}>
      <form onSubmit={event => { event.preventDefault(); void save() }}>
        <div className="dialog-body form-grid">
          <label>Name<input value={editing.title} required maxLength={200} onChange={event => setEditing({ ...editing, title: event.target.value })} /></label>
          <label>Membership<select value={asString(editing.data.mode)} onChange={event => set({ mode: event.target.value })}><option>Refreshing</option><option>Fixed</option></select></label>
          <label>Stage<select value={asString(editing.data.stage)} onChange={event => set({ stage: event.target.value })}><option value="">Any stage</option>{stageOptions.map(stage => <option key={stage}>{stage}</option>)}</select></label>
          <label>Assigned to<select value={asString(editing.data.assignee)} onChange={event => set({ assignee: event.target.value })}><option value="">Anyone</option><option value="unassigned">Unassigned</option>{people.filter(person => person.role !== 'PARTNER').map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
          <label>Source<select value={asString(editing.data.source)} onChange={event => set({ source: event.target.value })}><option value="">Any source</option>{sources.map(source => <option key={source}>{source}</option>)}</select></label>
          <label>Created in last (days)<input type="number" min={0} max={3650} value={Number(editing.data.createdDays || 0)} onChange={event => set({ createdDays: Number(event.target.value) })} /></label>
          <label>No record or related activity for (days)<input type="number" min={0} max={3650} value={Number(editing.data.inactiveDays || 0)} onChange={event => set({ inactiveDays: Number(event.target.value) })} /></label>
          <label className="check-field"><input type="checkbox" checked={editing.data.shared === true} onChange={event => set({ shared: event.target.checked })} /> Share with organization</label>
          {error && <p className="inline-error full-field" role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer">
          {editing.id && <button type="button" className="button secondary" disabled={busy} onClick={() => void save(true)}>Archive list</button>}
          <button className="button primary" disabled={busy || !editing.title.trim()}>{busy ? 'Saving…' : 'Save list'}</button>
        </footer>
      </form>
    </Dialog>}
  </>
}
