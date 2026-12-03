import { useState } from 'react'
import type { SaveInput } from './api'
import { ReportWidget } from './ReportBuilder'
import { reportDefaults, reportPresets, savedReportFilters, type ReportFilters } from './report-metrics'
import { Dialog, Empty } from './ui'
import { type Entry, type User } from './workspace'

type Widget = ReportFilters & { id: string; title: string }
type Draft = { id?: string; title: string; shared: boolean; widgets: Widget[] }

function widgetsOf(row: Entry | undefined): Widget[] {
  if (typeof row?.data.widgets !== 'string') return []
  try {
    const items: unknown = JSON.parse(row.data.widgets)
    return Array.isArray(items) ? items.filter(item => item && typeof item.id === 'string' && typeof item.title === 'string') : []
  } catch { return [] }
}

export function ReportDashboards({ entries, people, user, onSave, selectedId, demo }: {
  entries: Entry[]; people: User[]; user: User; onSave: (input: SaveInput) => Promise<Entry>; selectedId: string; demo: boolean
}) {
  const boards = entries.filter(row => row.type === 'report-board' && row.data.archived !== true)
  const [activeId, select] = useState(selectedId)
  const current = activeId ? boards.find(row => row.id === activeId) : boards[0]
  const [draft, setDraft] = useState<Draft>()
  const [source, setSource] = useState('')
  const [sharing, setSharing] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const owns = current && (current.ownerId || current.data.ownerId) === user.id
  const reports = entries.filter(row => row.type === 'report-dashboard' && row.data.reportKind === 'builder' && row.data.archived !== true && (row.ownerId || row.data.ownerId) === user.id)
  const preview = widgetsOf(current)
  const start = (row?: Entry) => {
    setSource(''); setError(''); setNotice(''); setSharing('')
    setDraft({ id: row?.id, title: row?.title || '', shared: row?.data.shared === true, widgets: widgetsOf(row) })
  }
  function addWidget() {
    if (!draft || !source || draft.widgets.length >= 8) return
    const report = reports.find(row => row.id === source)
    const template = source.startsWith('template-') ? reportPresets[Number(source.slice(9))] : undefined
    if (!report && !template) return
    const filters = report ? savedReportFilters(report) : { ...reportDefaults, ...template?.settings }
    setDraft({ ...draft, widgets: [...draft.widgets, { ...filters, title: report?.title || template!.title, id: crypto.randomUUID() }] })
    setSource('')
  }
  function move(index: number, offset: number) {
    if (!draft) return
    const widgets = [...draft.widgets]
    const target = index + offset
    if (!widgets[target]) return
    const [widget] = widgets.splice(index, 1)
    widgets.splice(target, 0, widget)
    setDraft({ ...draft, widgets })
  }
  async function save(archive = false) {
    const values = archive && current ? { id: current.id, title: current.title, shared: current.data.shared === true, widgets: widgetsOf(current) } : draft
    if (!values || !values.title.trim() || !values.widgets.length || busy) return
    setBusy(true); setError('')
    try {
      const row = await onSave({ id: values.id, type: 'report-board', title: values.title.trim(), data: { shared: values.shared, archived: archive, widgets: JSON.stringify(values.widgets) } })
      select(archive ? '' : row.id); setNotice(archive ? 'Dashboard archived.' : 'Dashboard saved.'); setDraft(undefined)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the dashboard') }
    finally { setBusy(false) }
  }
  function share() {
    if (!current) return
    const url = new URL(location.href)
    url.search = ''
    url.hash = `reports/dashboards/${encodeURIComponent(current.id)}`
    setSharing(url.href)
    if (navigator.clipboard) void navigator.clipboard.writeText(url.href).then(() => setNotice('Dashboard link copied.')).catch(() => undefined)
  }
  return <div className="reports-layout">
    <section className="glass-card report-filter-panel">
      <div className="report-heading"><h2>Dashboards</h2><button className="button primary" type="button" onClick={() => start()}>New dashboard</button></div>
      <div className="report-controls">
        {boards.length > 0 && <label>Dashboard<select value={current?.id || ''} onChange={event => { select(event.target.value); setNotice(''); setSharing('') }}>
          {!current && <option value="">Choose a dashboard</option>}{boards.map(row => <option key={row.id} value={row.id}>{row.title}{row.data.shared ? ' (shared)' : ''}</option>)}
        </select></label>}
        {owns && <button type="button" className="button secondary" onClick={() => start(current)}>Edit dashboard</button>}
        {current?.data.shared === true && !demo && <button type="button" className="button secondary" onClick={share}>Copy dashboard link</button>}
      </div>
      {current?.data.shared === true && <p>Shared dashboards use the records each viewer can access.</p>}
      {notice && <p role="status">{notice}</p>}
      {sharing && <label>Dashboard link<input readOnly value={sharing} onFocus={event => event.currentTarget.select()} /></label>}
    </section>
    {!current && <Empty title={activeId ? 'Dashboard unavailable' : 'No dashboards yet'} description={activeId ? 'Choose an available dashboard or ask its owner to share it.' : 'Create a dashboard with report templates or your saved reports.'} />}
    {current && <div className="report-board-grid">{preview.map(widget => <ReportWidget key={widget.id} title={widget.title} filters={widget} entries={entries} people={people} />)}</div>}
    {draft && <Dialog title={draft.id ? 'Edit dashboard' : 'New dashboard'} onClose={() => { if (!busy) setDraft(undefined) }}>
      <form onSubmit={event => { event.preventDefault(); void save() }}>
        <div className="dialog-body form-grid">
          <label>Name<input required maxLength={200} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
          <label className="check-field"><input type="checkbox" checked={draft.shared} onChange={event => setDraft({ ...draft, shared: event.target.checked })} /> Share with workspace staff who can view reports</label>
          <fieldset className="full-field booking-hosts">
            <legend>Reports</legend>
            {draft.widgets.length > 0 && <ol className="lead-view-list">{draft.widgets.map((widget, index) => <li key={widget.id}>
              <b>{widget.title}</b>
              <div className="calendar-actions">
                <button type="button" className="text-button" disabled={index === 0} onClick={() => move(index, -1)}>Move earlier</button>
                <button type="button" className="text-button" disabled={index === draft.widgets.length - 1} onClick={() => move(index, 1)}>Move later</button>
                <button type="button" className="text-button" aria-label={`Remove ${widget.title}`} onClick={() => setDraft({ ...draft, widgets: draft.widgets.filter(row => row.id !== widget.id) })}>Remove</button>
              </div>
            </li>)}</ol>}
            <div className="calendar-actions">
              <label>Add a report<select value={source} disabled={draft.widgets.length >= 8} onChange={event => setSource(event.target.value)}>
                <option value="">Choose a report</option>
                <optgroup label="Templates">{reportPresets.map((item, index) => <option key={item.title} value={`template-${index}`}>{item.title}</option>)}</optgroup>
                {reports.length > 0 && <optgroup label="Saved reports">{reports.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</optgroup>}
              </select></label>
              <button type="button" className="button secondary" disabled={!source || draft.widgets.length >= 8} onClick={addWidget}>Add report</button>
            </div>
            <p>Saved reports are added with a copy of their current settings.</p>
          </fieldset>
          {error && <p className="inline-error full-field" role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer">
          {draft.id && <button type="button" className="button secondary" disabled={busy} onClick={() => {
            if (window.confirm('Archive this dashboard?')) void save(true)
          }}>Archive dashboard</button>}
          <button className="button primary" disabled={busy || !draft.title.trim() || !draft.widgets.length}>{busy ? 'Saving…' : 'Save dashboard'}</button>
        </footer>
      </form>
    </Dialog>}
  </div>
}
