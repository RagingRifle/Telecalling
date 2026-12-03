import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { request } from './api'
import { receivedPaymentCents } from './invoice'
import { ReportTable } from './Reports'
import { asString, currencies, type Entry, type User } from './workspace'
import { automationLeadStages, pipelines, pipelineStages } from './sales-pipelines'

type Target = { ownerId: string; currency: string; month: string; amount: number }
type Profile = { probabilities: { stage: string; percent: number }[]; targets: Target[]; version: string | null }
const emptyProfile: Profile = { probabilities: [], targets: [], version: null }
const monthFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' })
const monthOf = (date: string | number) => {
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) return date.slice(0, 7)
  const parts = Object.fromEntries(monthFormat.formatToParts(new Date(date)).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}`
}
const amountLabel = (amount: number, currency: string) => `${currency} ${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`

export function Forecast({ entries, people, user, token }: { entries: Entry[]; people: User[]; user: User; token: string }) {
  const api = useQueryClient()
  const key = ['forecast', token]
  const profile = useQuery({ queryKey: key, queryFn: () => request<Profile>('/api/forecast', token), enabled: Boolean(token) })
  const [month, setMonth] = useState(() => monthOf(Date.now()))
  const [currency, setCurrency] = useState('INR')
  const [draft, setDraft] = useState<Profile>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const settings = profile.data || emptyProfile
  const changes = draft || settings
  const canManage = user.role === 'ADMIN' && !!profile.data
  const cash = ['ADMIN', 'MANAGER'].includes(user.role) && !user.accessRestrictions?.includes('finance')
  const stages = [...new Set([...automationLeadStages(entries), ...['', ...pipelines(entries, 'opportunity').filter(row => row.data.status === 'Active').map(row => row.id)].flatMap(id => pipelineStages(entries, 'opportunity', id))])].filter(stage => !['Lost', 'Won'].includes(stage))
  const probabilities = new Map(settings.probabilities.map(row => [row.stage, row.percent]))
  const peopleById = new Map(people.map(person => [person.id, person.name]))
  const byId = new Map(entries.map(row => [row.id, row]))
  const opportunities = entries.filter(row => row.type === 'opportunity' && row.data.currency === currency && asString(row.data.expectedClose).slice(0, 7) === month && Number(row.data.amount) > 0)
  const opportunityIds = new Set(opportunities.map(row => row.id))
  const linkedLeads = new Set(opportunities.map(row => asString(row.data.leadId || byId.get(asString(row.data.contactId))?.data.leadId)).filter(Boolean))
  const rows = new Map<string, { open: number; forecast: number; received: number; target?: number }>()
  function bucket(member: string) {
    const row = rows.get(member) || { open: 0, forecast: 0, received: 0 }
    rows.set(member, row)
    return row
  }
  for (const target of settings.targets) if (target.month === month && target.currency === currency) bucket(target.ownerId).target = Math.round(target.amount * 100)
  for (const entry of entries) {
    const data = entry.data
    const leadValue = entry.type === 'leads' && !linkedLeads.has(entry.id) && data.archived !== true && data.forecastCurrency === currency && asString(data.forecastDate).slice(0, 7) === month && !['Converted', 'Lost', 'Archived'].includes(asString(data.status))
    const opportunityValue = opportunityIds.has(entry.id) && !['Won', 'Lost'].includes(asString(data.status))
    if (leadValue || opportunityValue) {
      const cents = Math.round(Number(leadValue ? data.forecastAmount : data.amount) * 100)
      if (!Number.isFinite(cents) || cents <= 0) continue
      const row = bucket(entry.ownerId || asString(data.ownerId))
      row.open += cents
      row.forecast += Math.round(cents * (probabilities.get(asString(data.status)) ?? 0) / 100)
    }
    if (cash && entry.type === 'payment' && data.status === 'Received' && (data.currency || 'INR') === currency) {
      const received = asString(data.paymentDate) || entry.createdAt
      if (!Number.isFinite(new Date(received).valueOf()) || monthOf(received) !== month) continue
      const invoice = byId.get(asString(data.invoiceId))
      const lead = byId.get(asString(invoice?.data.leadId))
      const row = bucket(invoice?.ownerId || lead?.ownerId || entry.ownerId || '')
      row.received += receivedPaymentCents(entry)
    }
  }
  const summary = [...rows.values()].reduce((result, row) => [result[0] + row.open, result[1] + row.forecast, result[2] + row.received], [0, 0, 0])
  const targetFor = (ownerId: string) => changes.targets.find(row => row.ownerId === ownerId && row.month === month && row.currency === currency)
  const setTarget = (ownerId: string, value: string) => {
    const remaining = changes.targets.filter(row => !(row.ownerId === ownerId && row.month === month && row.currency === currency))
    setDraft({ ...changes, targets: value === '' ? remaining : [...remaining, { ownerId, month, currency, amount: Number(value) }] })
  }
  async function save() {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await request<Profile>('/api/forecast', token, { method: 'PUT', body: JSON.stringify(changes) })
      api.setQueryData(key, saved)
      setDraft(undefined)
      setNotice('Forecast settings saved.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The forecast settings could not be saved') }
    finally { setBusy(false) }
  }
  return <div className="reports-layout">
    <section className="glass-card report-filter-panel">
      <div className="report-heading"><h2>Sales forecast</h2></div>
      <p>Forecast totals use open opportunities and lead estimates, weighted by stage. A valued opportunity takes precedence over its linked lead estimate for the same month and currency.</p>
      <div className="report-controls">
        <label>Month<input type="month" value={month} onChange={event => { if (event.target.value) setMonth(event.target.value) }} /></label>
        <label>Currency<select value={currency} onChange={event => setCurrency(event.target.value)}>{currencies.map(value => <option key={value}>{value}</option>)}</select></label>
      </div>
      {profile.isError && <p className="inline-error" role="alert">{profile.error.message}</p>}
    </section>
    <dl className="report-metrics">{[['Open pipeline', summary[0]], ['Weighted pipeline', summary[1]], ...(cash ? [['Received', summary[2]]] : [])].map(([label, value]) =>
      <div className="glass-card report-metric" key={label}><dt>{label}</dt><dd>{amountLabel(Number(value) / 100, currency)}</dd></div>)}</dl>
    <ReportTable title={`Forecast in ${currency}`} columns={['Owner', 'Open pipeline', 'Weighted pipeline', ...(cash ? ['Received'] : []), 'Target', ...(cash ? ['Target remaining'] : [])]}
      rows={[...rows.entries()].map(([owner, row]) => ({ Owner: peopleById.get(owner) || (owner ? 'Team member' : 'Unassigned'), 'Open pipeline': row.open / 100, 'Weighted pipeline': row.forecast / 100,
        ...(cash ? { Received: row.received / 100 } : {}), Target: row.target === undefined ? '—' : row.target / 100,
        ...(cash ? { 'Target remaining': row.target === undefined ? '—' : Math.max(row.target - row.received, 0) / 100 } : {}) }))} />
    {canManage && <form className="glass-card report-filter-panel" onSubmit={event => { event.preventDefault(); void save() }}>
      <div className="report-heading"><h2>Forecast settings</h2><button className="button primary" disabled={!draft || busy}>Save settings</button></div>
      <h3>Stage probability</h3>
      <div className="report-controls">{stages.map(stage => <label key={stage}>{stage} (%)<input type="number" min={0} max={100} step={1} required value={changes.probabilities.find(row => row.stage === stage)?.percent ?? 0} onChange={event => setDraft({ ...changes, probabilities: [...changes.probabilities.filter(row => row.stage !== stage), { stage, percent: Number(event.target.value) }] })} /></label>)}</div>
      <h3>Team targets for {month} in {currency}</h3>
      <div className="report-controls">{people.filter(person => person.role !== 'PARTNER').map(person => <label key={person.id}>{person.name}<input aria-label={`${person.name} monthly target`} type="number" min={0} max={1_000_000_000} step="0.01" value={targetFor(person.id)?.amount ?? ''} onChange={event => setTarget(person.id, event.target.value)} /></label>)}</div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </form>}
  </div>
}
