import { useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { SaveInput } from './api'
import { ReportTable } from './Reports'
import { reportCharts, reportData, reportDefaults, reportDimensions, reportMetrics, reportPresets, savedReportFilters, type ReportFilters } from './report-metrics'
import { Empty } from './ui'
import type { Entry, User } from './workspace'
import { automationLeadStages } from './sales-pipelines'

const colours = ['#376a6b', '#929d4d', '#77679f', '#b7536b', '#4b6d9a', '#c07c3a', '#698d4b', '#82645b']
const display = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 2 })

export function ReportBuilder({ entries, people, user, onSave }: { entries: Entry[]; people: User[]; user: User; onSave: (input: SaveInput) => Promise<Entry> }) {
  const [filters, setFilters] = useState(reportDefaults)
  const [title, setTitle] = useState('')
  const [current, setCurrent] = useState('')
  const [preset, setPreset] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const views = entries.filter(row => row.type === 'report-dashboard' && row.data.reportKind === 'builder' && !row.data.archived && (row.ownerId || row.data.ownerId) === user.id)
  const stages = [...new Set([...automationLeadStages(entries), 'Converted', filters.stage].filter(Boolean))]
  const customFields = entries.filter(row => row.type === 'lead-field' && (row.data.status === 'Active' || row.id === filters.customField))
  const fieldLabel = customFields.find(row => row.id === filters.customField)?.title
  const dateError = filters.period === 'custom' && (!filters.from || !filters.to || filters.from > filters.to)
  const chart = useMemo(() => reportData(entries, people, filters), [entries, filters, people])
  const tableColumns = [filters.chart === 'Funnel' ? 'Stage' : filters.group === 'Custom lead field' ? fieldLabel || filters.group : filters.group, filters.metric, ...chart.series.map(value => `By ${filters.split.toLowerCase()}: ${value}`)]
  const rows = chart.rows.map(row => ({ [tableColumns[0]]: row.name, [filters.metric]: row.value, ...Object.fromEntries(row.split.map((value, index) => [tableColumns[index + 2], value])) }))

  function choose(id: string) {
    const view = views.find(row => row.id === id)
    setCurrent(id)
    setTitle(view?.title || '')
    setFilters(view ? savedReportFilters(view) : reportDefaults)
    setPreset('')
    setNotice('')
    setError('')
  }

  async function save(archive = false) {
    const selected = views.find(view => view.id === current)
    if (archive ? !selected : !title.trim() || dateError || filters.group === 'Custom lead field' && !fieldLabel) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await onSave({ id: current || undefined, type: 'report-dashboard', title: archive && selected ? selected.title : title.trim(), data: { ...(archive && selected ? savedReportFilters(selected) : filters), reportKind: 'builder', archived: archive } })
      if (archive) choose('')
      else setCurrent(result.id)
      setNotice(archive ? 'Report archived.' : 'Report saved.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The report could not be saved') }
    finally { setBusy(false) }
  }

  function control<T extends keyof ReportFilters>(key: T, value: ReportFilters[T]) {
    setFilters(data => ({ ...data, [key]: value }))
    setPreset('')
    setNotice('')
  }

  return <div className="reports-layout">
    <form className="glass-card report-filter-panel" onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="report-heading"><h2>Build a report</h2><button className="button primary" disabled={busy || !title.trim() || Boolean(dateError) || filters.group === 'Custom lead field' && !fieldLabel}>Save report</button></div>
      <div className="report-controls">
        <label>Saved report<select value={current} onChange={event => choose(event.target.value)}><option value="">New report</option>{views.map(view => <option key={view.id} value={view.id}>{view.title}</option>)}</select></label>
        <label>Template<select value={preset} onChange={event => {
          const template = reportPresets.find(item => item.title === event.target.value)
          if (template) { setCurrent(''); setFilters({ ...reportDefaults, ...template.settings }); setTitle(template.title); setNotice('') }
          setPreset(event.target.value)
        }}><option value="">Choose a template</option>{reportPresets.map(item => <option key={item.title}>{item.title}</option>)}</select></label>
        <label>Name<input value={title} onChange={event => setTitle(event.target.value)} maxLength={200} placeholder="Report name" required /></label>
        <label>Measure<select value={filters.metric} onChange={event => control('metric', event.target.value as ReportFilters['metric'])}>{reportMetrics.map(value => <option key={value}>{value}</option>)}</select></label>
        <label>Display<select value={filters.chart} onChange={event => control('chart', event.target.value as ReportFilters['chart'])}>{reportCharts.map(value => <option key={value}>{value}</option>)}</select></label>
        {filters.chart !== 'Funnel' && filters.chart !== 'Number' && <label>Group by<select value={filters.group} onChange={event => control('group', event.target.value as ReportFilters['group'])}>{reportDimensions.map(value => <option key={value}>{value}</option>)}</select></label>}
        {filters.group === 'Custom lead field' && <label>Lead field<select required value={filters.customField} onChange={event => control('customField', event.target.value)}>
          <option value="">Choose a lead field</option>{customFields.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
        </select></label>}
        {filters.chart === 'Stacked bar' && filters.metric !== 'First response (minutes)' && <label>Split bars by<select value={filters.split} onChange={event => control('split', event.target.value as ReportFilters['split'])}><option value="">No split</option><option>Stage</option><option>Source</option><option>Priority</option></select></label>}
        <label>Period<select value={filters.period} onChange={event => control('period', event.target.value as ReportFilters['period'])}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last year</option><option value="custom">Custom dates</option></select></label>
        {filters.period === 'custom' && <><label>From<input type="date" required value={filters.from} max={filters.to || undefined} onChange={event => control('from', event.target.value)} /></label><label>Through<input type="date" required value={filters.to} min={filters.from || undefined} onChange={event => control('to', event.target.value)} /></label></>}
        <label>Owner<select value={filters.ownerFilter} onChange={event => control('ownerFilter', event.target.value)}><option value="">All owners</option>{people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        <label>Lead stage<select value={filters.stage} onChange={event => control('stage', event.target.value)}><option value="">All stages</option>{stages.map(stage => <option key={stage}>{stage}</option>)}</select></label>
      </div>
      {current && <button className="text-button" type="button" disabled={busy} onClick={() => void save(true)}>Archive report</button>}
      {(dateError || error) && <p className="inline-error" role="alert">{error || 'Enter a start and end date in order.'}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>
    {!dateError && <>
      {filters.chart !== 'Table' && <section className="glass-card report-panel report-builder-preview">
        <header className="report-heading"><div><h2>{title || filters.metric}</h2>
          {filters.metric === 'First response (minutes)' && <p>Average time from lead creation to first recorded outbound contact for {chart.count} {chart.count === 1 ? 'lead' : 'leads'}.</p>}
          {filters.chart === 'Funnel' && <p>Current distribution by lead stage.</p>}
        </div></header>
        {chart.rows.length === 0 ? <Empty title="No records match the report" /> : <ReportPreview model={chart} type={filters.chart} />}
      </section>}
      {filters.chart !== 'Number' && <ReportTable title={filters.chart === 'Table' && title ? title : 'Report data'} rows={rows} columns={tableColumns} />}
    </>}
  </div>
}

export function ReportWidget({ title, filters, entries, people }: { title: string; filters: ReportFilters; entries: Entry[]; people: User[] }) {
  const result = useMemo(() => reportData(entries, people, filters), [entries, people, filters])
  const field = filters.group === 'Custom lead field' ? entries.find(row => row.type === 'lead-field' && row.id === filters.customField)?.title : undefined
  if (filters.chart === 'Table') {
    const group = field ?? filters.group
    return <ReportTable title={title} columns={[group, filters.metric]} rows={result.rows.map(row => ({ [group]: row.name, [filters.metric]: row.value }))} />
  }
  return <section className="glass-card report-panel">
    <header className="report-heading"><h3>{title}</h3></header>
    {result.rows.length || filters.chart === 'Number' ? <ReportPreview model={result} type={filters.chart} /> : <Empty title="No records match this report" />}
  </section>
}

function ReportPreview({ model, type }: { model: ReturnType<typeof reportData>; type: ReportFilters['chart'] }) {
  if (type === 'Number') return <p className="report-builder-number">{display(model.total)}</p>
  if (type === 'Funnel') {
    const max = Math.max(1, ...model.rows.map(row => row.value))
    return <ul className="report-funnel">{model.rows.map((row, index) => <li key={row.name}>
      <span>{row.name}</span><div className="report-funnel-bar"><i style={{ width: `${row.value / max * 100}%`, background: colours[index % colours.length] }} /></div><strong>{display(row.value)}</strong>
    </li>)}</ul>
  }
  const data = model.rows.map(({ name, value, split }) => ({ name, value, ...Object.fromEntries(split.map((item, index) => [`series${index}`, item])) }))
  const axes = <><CartesianGrid vertical={false} stroke="#eeeee7" strokeDasharray="4 4" /><XAxis dataKey="name" tick={{ fontSize: 11 }} minTickGap={20} /><YAxis tick={{ fontSize: 11 }} /><Tooltip /></>
  const visual = type === 'Donut' ? <PieChart><Pie data={data} dataKey="value" nameKey="name" innerRadius="45%" outerRadius="75%" isAnimationActive={false}>{data.map((row, index) => <Cell key={row.name} fill={colours[index % colours.length]} />)}</Pie><Tooltip /><Legend /></PieChart>
    : type === 'Line' ? <LineChart data={data}>{axes}<Line dataKey="value" name="Result" stroke={colours[0]} strokeWidth={2.5} isAnimationActive={false} dot={false} /></LineChart>
    : <BarChart data={data}>{axes}{type === 'Stacked bar' && model.series.length > 0 ? <><Legend />{model.series.map((name, index) => <Bar key={name} dataKey={`series${index}`} name={name} stackId="group" fill={colours[index % colours.length]} isAnimationActive={false} />)}</> : <Bar dataKey="value" name="Result" fill={colours[0]} radius={[4, 4, 0, 0]} isAnimationActive={false} />}</BarChart>
  return <div className="report-builder-chart"><ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={1}>{visual}</ResponsiveContainer></div>
}
