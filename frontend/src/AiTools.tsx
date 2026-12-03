import { useState } from 'react'
import type { FormEvent } from 'react'
import { Sparkles } from 'lucide-react'
import { request } from './api'
import { AssistantVoice } from './AssistantVoice'
import { Empty } from './ui'
import type { Entry } from './workspace'

const tasks = [
  { id: 'crm-assistant', title: 'CRM assistant', record: '' },
  { id: 'student-query', title: 'Student query assistant', record: '' },
  { id: 'qualify-lead', title: 'Qualify a lead', record: 'leads' },
  { id: 'follow-up', title: 'Suggest a follow-up', record: 'leads' },
  { id: 'email-draft', title: 'Draft an email', record: 'student' },
  { id: 'whatsapp-draft', title: 'Draft a WhatsApp reply', record: 'student' },
  { id: 'student-summary', title: 'Summarize a student profile', record: 'student' },
  { id: 'conversation-summary', title: 'Summarize a conversation', record: 'communications' },
  { id: 'application-checklist', title: 'Review an application checklist', record: 'applications' },
]
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'Could not generate a draft'

export function AiTools({ entries, token, embedded = false }: { entries: Entry[]; token: string; embedded?: boolean }) {
  const [taskId, setTask] = useState(tasks[0].id)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState('')
  const task = tasks.find(item => item.id === taskId) || tasks[0]
  const records = entries.filter(entry => entry.type === task.record)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true); setResult(''); setError('')
    try {
      const draft = await request<{ result: string }>('/api/ai/draft', token, { method: 'POST', body: JSON.stringify({ action: task.id, recordId: form.get('record') || undefined, prompt: form.get('prompt') || undefined, consent: form.has('consent') }) })
      setResult(draft.result)
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  if (!token) return <section className={embedded ? undefined : 'glass-card'}><Empty title="AI assistant" description="Sign in to a workspace with a language model connection." icon={<Sparkles size={20} />} /></section>
  return <section className={embedded ? undefined : 'glass-card register'}>
    {!embedded && <div className="section-tools"><h2>AI assistant</h2></div>}
    <form onSubmit={event => void submit(event)} className="dialog-body field-grid">
      <label>Action<select value={taskId} disabled={busy} onChange={event => { setTask(event.target.value); setResult(''); setError('') }}>{tasks.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      {task.record && <label>Record<select name="record" key={taskId} required><option value="">Choose a record</option>{records.map(record => <option value={record.id} key={record.id}>{record.title}</option>)}</select></label>}
      <label className="full-field">{task.record ? 'Additional context (optional)' : 'Question'}<textarea name="prompt" maxLength={4000} rows={4} required={!task.record} value={prompt} onChange={event => setPrompt(event.target.value)} /></label>
      <AssistantVoice token={token} disabled={busy} onText={text => setPrompt(previous => [previous, text].filter(Boolean).join('\n').slice(0, 4000))} />
      <label className="check-field full-field"><input type="checkbox" name="consent" required />Send this information to the configured AI provider and save the draft to AI activity</label>
      <div className="full-field"><button className="button primary" disabled={busy}>{busy ? 'Generating…' : 'Generate draft'}</button></div>
      {error && <p className="inline-error full-field" role="alert">{error}</p>}
    </form>
    {result && <div className="dialog-body"><label>Draft for review<textarea defaultValue={result} key={result} rows={10} /></label></div>}
  </section>
}

type Analysis = { category: string; expiresOn: string | null; notes?: string; fields: { label: string; value: string }[] }

export function AiDocumentReview({ id, token }: { id: string; token: string }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [approved, setApproved] = useState(false)
  const [result, setResult] = useState<Analysis>()
  const [error, setError] = useState('')
  const analyze = async () => {
    if (!approved) return
    setBusy(true); setResult(undefined); setError('')
    try {
      const draft = await request<Analysis>(`/api/ai/document/${id}`, token, { method: 'POST', body: JSON.stringify({ consent: approved }) })
      setResult(draft)
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  return <div className="dialog-body">
    <button type="button" className="button secondary" aria-expanded={open} onClick={() => setOpen(value => !value)}><Sparkles size={16} /> Analyze document with AI</button>
    {open && <>
      <label className="check-field"><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />I authorize sending this document to the configured AI provider</label>
      <button className="button secondary" disabled={!approved || busy} onClick={() => void analyze()}>{busy ? 'Analyzing…' : 'Run analysis'}</button>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {result && <div><h3>Analysis for review</h3><dl>
        <dt>Suggested category</dt><dd>{result.category}</dd>
        <dt>Detected expiry</dt><dd>{result.expiresOn || 'Unknown'}</dd>
        {result.fields.map((field, index) => <div key={index}><dt>{field.label}</dt><dd>{field.value}</dd></div>)}
      </dl>{result.notes && <p>{result.notes}</p>}</div>}
    </>}
  </div>
}
