import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, AudioLines, CalendarDays, ClipboardCheck, FileCheck2, GraduationCap, Plus, Users } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Avatar, Empty, Status, Trend } from './ui'
import { asString, labelDate } from './workspace'
import type { Entry, User } from './workspace'

const metrics = [
  { label: 'Total leads', type: 'leads', page: 'leads', icon: Users, tone: 'lemon' },
  { label: 'Active students', type: 'student', page: 'students', icon: GraduationCap, tone: 'violet' },
  { label: 'Applications', type: 'applications', page: 'applications', icon: FileCheck2, tone: 'mint' },
  { label: 'Open tasks', type: 'tasks-workflows', page: 'tasks', icon: ClipboardCheck, tone: 'rose' },
]
const dateKey = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
const done = (entry: Entry) => entry.data.taskArchived === true || ['Archived', 'Completed', 'Cancelled', 'Enrolled'].includes(String(entry.data.status ?? entry.data.stage))

export function Dashboard({ entries, user, onPage, onAddLead, onOpen, canAddLead }: { entries: Entry[]; user: User; onPage: (page: string) => void; onAddLead: () => void; onOpen: (entry: Entry) => void; canAddLead: boolean }) {
  const [period, setPeriod] = useState(7)
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const interval = window.setInterval(() => setClock(Date.now()), 60_000)
    return () => window.clearInterval(interval)
  }, [])
  const today = new Date(clock)
  const greeting = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(today)) < 12 ? 'Good morning' : Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: 'Asia/Kolkata' }).format(today)) < 17 ? 'Good afternoon' : 'Good evening'
  const nowLabel = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }).format(today)
  const chart = useMemo(() => {
    const totals = new Map<string, { Leads: number; Applications: number }>()
    for (const entry of entries) {
      if (entry.type !== 'leads' && entry.type !== 'applications') continue
      const key = dateKey(new Date(entry.createdAt))
      const value = totals.get(key) ?? { Leads: 0, Applications: 0 }
      value[entry.type === 'leads' ? 'Leads' : 'Applications']++
      totals.set(key, value)
    }
    return Array.from({ length: period }, (_, index) => {
      const date = new Date(clock - (period - 1 - index) * 86400000)
      return { label: new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }).format(date), ...(totals.get(dateKey(date)) ?? { Leads: 0, Applications: 0 }) }
    })
  }, [entries, period, clock])
  const leads = entries.filter(entry => entry.type === 'leads' && entry.data.archived !== true).slice(0, 5)
  const tasks = entries.filter(entry => entry.type === 'tasks-workflows' && !done(entry)).sort((a, b) => (asString(a.data.due) || '9999').localeCompare(asString(b.data.due) || '9999')).slice(0, 3)
  const calls = entries.filter(entry => entry.type === 'call-job' && ['Queued', 'Processing'].includes(asString(entry.data.status)))

  return <>
    <section className="greeting">
      <div><p className="date-label"><CalendarDays size={15} />{nowLabel}</p><h1>{greeting}, {user.name.split(' ')[0]}<span>.</span></h1><p className="subtitle">Here’s what’s happening across your admissions workspace.</p></div>
      {canAddLead && <button className="button secondary" onClick={onAddLead}><Plus size={17} /> New lead</button>}
    </section>
    <div className="metrics">
      {metrics.map(({ label, type, page, icon: Icon, tone }) => {
        const items = entries.filter(entry => entry.type === type && (type !== 'student' && type !== 'tasks-workflows' || !done(entry)))
        const current = items.filter(item => Date.now() - new Date(item.createdAt).getTime() < 604800000).length
        const previous = items.filter(item => { const age = Date.now() - new Date(item.createdAt).getTime(); return age >= 604800000 && age < 1209600000 }).length
        return <button className="glass-card metric" key={type} onClick={() => onPage(page)}><span className={`metric-icon ${tone}`}><Icon size={19} strokeWidth={1.8} /></span><span className="metric-label">{label}</span><span className="metric-number">{items.length.toLocaleString('en-IN')}</span><span className="metric-context">{previous ? <><Trend value={Math.round((current - previous) / previous * 100)} /> <span>vs. last week</span></> : <><b>{current}</b> added in the last 7 days</>}</span></button>
      })}
    </div>
    <div className="dashboard-grid">
      <section className="glass-card chart-card">
        <div className="card-heading"><div><h2>Admissions activity</h2><p>New leads and applications over time</p></div><select className="compact" aria-label="Chart time range" value={period} onChange={e => setPeriod(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={30}>Last 30 days</option></select></div>
        <div className="chart-legend"><span><i className="chart-key leads" /> Leads</span><span><i className="chart-key applications" /> Applications</span></div>
        <div className="chart" aria-label="Leads and applications by date"><ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={1}><AreaChart data={chart} margin={{ left: -25, right: 9, top: 8, bottom: 0 }}><defs><linearGradient id="leads-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#e1da55" stopOpacity={0.45} /><stop offset="100%" stopColor="#e1da55" stopOpacity={0.05} /></linearGradient></defs><CartesianGrid vertical={false} stroke="#ededdf" strokeDasharray="4 4" /><XAxis dataKey="label" axisLine={false} tickLine={false} tickMargin={12} minTickGap={25} tick={{ fill: '#6c6f65', fontSize: 12 }} /><YAxis allowDecimals={false} domain={[0, 'auto']} axisLine={false} tickLine={false} tickMargin={8} tick={{ fill: '#6c6f65', fontSize: 12 }} /><Tooltip contentStyle={{ border: '1px solid #ebece4', borderRadius: 14, boxShadow: '0 7px 18px #20210b10' }} /><Area isAnimationActive={false} type="monotone" dataKey="Applications" stroke="#8b88ab" strokeWidth={2} strokeDasharray="5 5" fill="transparent" /><Area isAnimationActive={false} type="monotone" dataKey="Leads" stroke="#858013" strokeWidth={2.5} fill="url(#leads-fill)" /></AreaChart></ResponsiveContainer></div>
      </section>
      <div className="dashboard-stack">
        {canAddLead && <section className="voice-card"><div className="voice-card-top"><span className="voice-icon"><AudioLines size={21} /></span><span className="queue-state"><i />{calls.length ? `${calls.length} queued` : 'Queue clear'}</span></div><h2>Calling desk</h2><p>Manage your call queue, follow-ups, and call history.</p><button className="button voice-link" onClick={() => onPage('voice')}>Open voice desk <ArrowRight size={16} /></button><div className="voice-decoration" aria-hidden="true">{[11, 22, 37, 19, 50, 65, 42, 22, 43, 58, 36, 17, 36, 24, 10].map((height, index) => <i key={index} style={{ height }} />)}</div></section>}
        <section className="glass-card upcoming"><div className="card-heading"><div><h2>Coming up</h2><p>Next tasks on your list</p></div><button className="text-button" onClick={() => onPage('tasks')}>View tasks <ArrowRight size={14} /></button></div>{tasks.length ? <ul>{tasks.map(task => <li key={task.id}><button onClick={() => onOpen(task)}><span className="task-check"><ClipboardCheck size={16} /></span><span><b>{task.title}</b><small>{task.data.due ? labelDate(String(task.data.due)) : 'No due date'}</small></span>{task.data.priority === 'High' && <span className="priority">High</span>}</button></li>)}</ul> : <p className="quiet">No upcoming tasks.</p>}</section>
      </div>
      {canAddLead && <section className="glass-card recent-card"><div className="card-heading"><div><h2>Recent leads</h2><p>The latest people added to your pipeline</p></div><button className="text-button" onClick={() => onPage('leads')}>View all leads <ArrowRight size={14} /></button></div>{leads.length ? <div className="table-scroll"><table><thead><tr><th>Lead</th><th>Source</th><th>Interest</th><th>Stage</th><th>Owner</th></tr></thead><tbody>{leads.map((lead, index) => <tr key={lead.id}><td><button className="row-link" onClick={() => onOpen(lead)}><Avatar name={lead.title} tint={index} />{lead.title}</button></td><td>{lead.data.source || '—'}</td><td>{[lead.data.destination, lead.data.course].filter(Boolean).join(' · ') || '—'}</td><td><Status value={asString(lead.data.status)} /></td><td>{lead.data.owner || 'Unassigned'}</td></tr>)}</tbody></table></div> : <Empty title="No leads yet" action={<button className="button secondary" onClick={onAddLead}><Plus size={16} /> Add a lead</button>} />}</section>}
    </div>
  </>
}
