import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { request } from './api'
import { Dialog, Empty, Status } from './ui'
import { labelDate, type Data, type Entry } from './workspace'

export const agentTemplates: { title: string; purpose: string; instructions: string; review: boolean }[] = [
  { title: 'Enquiry qualification', purpose: 'First caller', instructions: 'Identify the desired programme, destination and intake. Ask for a preferred follow-up time and summarize what is still needed.', review: true },
  { title: 'Call review', purpose: 'Call reviewer', instructions: 'Summarize agreed next steps and flag unclear information that the counsellor should verify.', review: true },
  { title: 'Admissions reception', purpose: 'Chat receptionist', instructions: 'Answer using published admissions knowledge. Ask a concise clarifying question when requirements are unclear.', review: false },
  { title: 'Follow-up coordinator', purpose: 'Follow-up coordinator', instructions: 'Draft a concise follow-up with an action, owner and due date based on the supplied context.', review: true },
  { title: 'Student adviser', purpose: 'Student advisor', instructions: 'Suggest programme alternatives that match the student’s stated goals and explain what they should check next.', review: true },
  { title: 'Document checklist reviewer', purpose: 'Document reviewer', instructions: 'Identify missing or unclear checklist items and draft questions for the assigned staff member.', review: true },
]

type Run = { id: string; title: string; actor: string; createdAt: string; canReview: boolean; data: Data }
const statuses = ['Processing', 'Draft ready', 'Pending review', 'Approved', 'Returned', 'Failed']

export function AgentActivity({ token, entries }: { token: string; entries: Entry[] }) {
  const [status, setStatus] = useState('')
  const [agent, setAgent] = useState('')
  const [selected, setSelected] = useState<Run>()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const query = new URLSearchParams()
  if (status) query.set('status', status)
  if (agent) query.set('agent', agent)
  const runs = useQuery({ queryKey: ['ai-activity', token, status, agent], queryFn: () => request<Run[]>(`/api/ai/activity?${query}`, token), enabled: Boolean(token) })
  async function review(decision: 'Approved' | 'Returned') {
    if (!selected) return
    setError('')
    setBusy(true)
    try {
      await request(`/api/ai/activity/${encodeURIComponent(selected.id)}`, token, { method: 'PATCH', body: JSON.stringify({ status: decision, note }) })
      await runs.refetch()
      setSelected(undefined)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The draft could not be reviewed') }
    finally { setBusy(false) }
  }
  return <section className="glass-card register">
    <div className="section-tools"><div><h2>AI activity</h2><p>Generated drafts and review decisions</p></div></div>
    <div className="register-tools">
      <label>Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{statuses.map(item => <option key={item}>{item}</option>)}</select></label>
      <label>Agent<select value={agent} onChange={event => setAgent(event.target.value)}><option value="">All agents</option>{entries.filter(row => row.type === 'ai-agent').map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
    </div>
    {runs.isError ? <p className="inline-error register-footnote" role="alert">{runs.error.message}</p>
      : runs.data?.length ? <div className="table-scroll"><table>
        <thead><tr><th>Draft</th><th>Requested by</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>{runs.data.map(row => <tr key={row.id}><td><button className="text-button" onClick={() => { setSelected(row); setNote(''); setError('') }}>{row.title}</button></td><td>{row.actor || 'Staff'}</td><td><Status value={String(row.data.status)} /></td><td>{labelDate(row.createdAt)}</td></tr>)}</tbody>
      </table></div> : <Empty title={runs.isFetching ? 'Loading AI activity' : 'No matching AI activity'} />}
    {selected && <Dialog title={selected.title} onClose={() => { if (!busy) setSelected(undefined) }}>
      <div className="dialog-body agent-activity-draft">
        <Status value={String(selected.data.status)} />
        {selected.data.result && <div className="agent-result">{selected.data.result}</div>}
        {selected.data.note && <p>{selected.data.note}</p>}
        {selected.canReview && <label>Review note<textarea rows={3} value={note} onChange={event => setNote(event.target.value)} maxLength={500} /></label>}
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer"><button className="button secondary" type="button" disabled={busy} onClick={() => setSelected(undefined)}>Close</button>
        {selected.canReview && <><button className="button secondary" type="button" disabled={busy} onClick={() => void review('Returned')}>Return draft</button><button className="button primary" type="button" disabled={busy} onClick={() => void review('Approved')}>Approve draft</button></>}
      </footer>
    </Dialog>}
  </section>
}
