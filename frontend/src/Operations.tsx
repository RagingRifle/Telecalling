import { SignInPolicySettings } from './SignInPolicySettings'
import { CompanySignInAccount, CompanySignInSettings } from './CompanySignIn'
import { AccountSettings } from './AccountSettings'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, Bot, Check, ChevronLeft, Clock3, Headphones, Inbox as InboxIcon, Maximize2, Minimize2, PhoneCall, Plus, Send, Settings2, Sparkles, Workflow, Zap } from 'lucide-react'
import { request } from './api'
import type { SaveInput } from './api'
import { automationDestinations } from './automation'
import { WorkflowBuilder, WorkflowPreview } from './WorkflowBuilder'
import { agentTemplates } from './AgentActivity'
import { AttendanceToday } from './AttendanceWorkspace'
import { InvitationLink, type Invitation } from './PartnerInvitations'
import { Avatar, Dialog, Empty, Pagination, SearchField, Status } from './ui'
import { accessAreas, asString, conversationLabels, labelDate, roleLabels } from './workspace'
import type { ConversationChannel, Data, Entry, Role, User } from './workspace'

type Action = (input: SaveInput) => Promise<Entry>
type Notice = (message: string) => void
const message = (cause: unknown) => cause instanceof Error ? cause.message : 'The action failed. Try again.'
const json = (body: object, method = 'POST') => ({ method, body: JSON.stringify(body) })
const formatTime = (value: string) => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date(value))

export function AgentWorkspace({ tab, entries, token, onAdd, onOpen, onSave, canWrite }: { tab: string; entries: Entry[]; token: string; onAdd: (defaults?: Data) => void; onOpen: (entry: Entry) => void; onSave: Action; canWrite: boolean }) {
  const [template, setTemplate] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [agent, setAgent] = useState<Entry>()
  const [reply, setReply] = useState('')
  const provider = useQuery({ queryKey: ['ai-status', token], queryFn: () => request<{ available: boolean }>('/api/ai/status', token), enabled: !!token })
  if (tab === 'Settings') return <section className="glass-card settings-card"><span className="section-icon lemon"><Settings2 size={21} /></span><h2>AI provider</h2><p>{provider.data?.available ? 'A model is connected. Agent tests use the instructions and the text you submit.' : 'A workspace administrator can connect a model using the server environment settings.'}</p><Status value={provider.data?.available ? 'Connected' : 'Setup required'} /></section>
  const agents = entries.filter(entry => entry.type === 'ai-agent')
  return <><div className="section-tools"><div><h2>Agents</h2><p>{agents.filter(item => item.data.status === 'Active').length} active · {agents.length} configured</p></div>{canWrite && <div className="automation-toolbar-actions">
    <label>Agent template<select value={template} onChange={event => {
      const selected = agentTemplates.find(item => item.title === event.target.value)
      setTemplate('')
      if (selected) onAdd({ ...selected, status: 'Paused', accessMode: 'All AI-enabled staff' })
    }}><option value="">Choose a template</option>{agentTemplates.map(item => <option key={item.title}>{item.title}</option>)}</select></label>
    <button className="button primary" onClick={() => onAdd()}><Plus size={17} /> Add an agent</button>
  </div>}</div>{error && !agent && <p className="inline-error" role="alert">{error}</p>}{agents.length ? <div className="agent-grid">{agents.map((item, index) => <article className={`glass-card agent-card agent-${index % 3}`} key={item.id}><div className="agent-card-top"><span className={`section-icon ${['lemon', 'violet', 'mint'][index % 3]}`}><Bot size={21} /></span><div><h3>{item.title}</h3><small>{item.data.purpose || 'Agent'}</small></div>{canWrite && <button className="switch" role="switch" aria-label={`${item.title} active`} aria-checked={item.data.status === 'Active'} disabled={busy === item.id} onClick={() => { setError(''); setBusy(item.id); void onSave({ id: item.id, type: item.type, title: item.title, data: { status: item.data.status === 'Active' ? 'Paused' : 'Active' } }).catch(cause => setError(message(cause))).finally(() => setBusy('')) }}><i /></button>}</div><p>{item.data.instructions || 'Add instructions to define what this agent should do.'}</p><div className="agent-card-meta"><Status value={String(item.data.status || 'Paused')} />{item.data.review === true && <small>Human review</small>}</div><div className="agent-card-actions"><button className="button secondary" onClick={() => onOpen(item)}>{canWrite ? 'Edit agent' : 'View agent'}</button><button className="button secondary" onClick={() => { setAgent(item); setError(''); setReply('') }}>Test agent</button></div></article>)}</div> : <div className="glass-card"><Empty title="No AI agents yet" description="Create an agent with the role and instructions you want it to follow." icon={<Bot size={24} />} /></div>}{agent && <Dialog title={`Test ${agent.title}`} description="Provide the text you want this agent to work with." onClose={() => setAgent(undefined)}><form onSubmit={event => { event.preventDefault(); const fields = new FormData(event.currentTarget); const value = fields.get('prompt'); setError(''); setReply(''); setBusy(agent.id); void request<{ result: string }>('/api/ai/assist', token, json({ agentId: agent.id, prompt: value, consent: fields.get('consent') === 'on' })).then(response => setReply(response.result)).catch(cause => setError(message(cause))).finally(() => setBusy('')) }}><div className="dialog-body"><label>Test input<textarea name="prompt" rows={4} required maxLength={8000} placeholder="Enter a sample enquiry, message, or transcript" /></label><label className="check-field"><input type="checkbox" name="consent" required /> Send this sample and published knowledge to the AI provider and save the draft in activity</label>{!provider.data?.available && <p className="notice">Connect a provider in server settings to run agent tests.</p>}{reply && <div className="generated"><Sparkles size={17} /><p>{reply}</p></div>}{error && <p className="inline-error" role="alert">{error}</p>}</div><footer className="dialog-footer"><button type="button" className="button secondary" onClick={() => setAgent(undefined)}>Close</button><button className="button primary" disabled={!!busy || !provider.data?.available}>{busy ? 'Running…' : 'Run test'}</button></footer></form></Dialog>}</>
}

export function AutomationWorkspace({ entries, people, onOpen, onAdd, onSave, canWrite, onConnections }: {
  entries: Entry[]; people: User[]; onOpen: (entry: Entry) => void; onAdd: () => void; onSave: Action; canWrite: boolean; onConnections?: () => void;
}) {
  const rows = entries.filter(entry => entry.type === 'automation')
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [builder, setBuilder] = useState<Entry | 'new'>()
  const current = rows.find(row => row.id === selected) || rows[0]
  const runs = entries.filter(entry => entry.type === 'automation-run' && entry.data.ruleId === current?.id)
  const active = current?.data.status === 'Active'
  const toggle = async () => {
    if (!current) return
    setError('')
    setSaving(true)
    try {
      await onSave({ id: current.id, title: current.title, type: current.type, data: { status: active ? 'Paused' : 'Active' } })
    } catch (cause) { setError(message(cause)) }
    finally { setSaving(false) }
  }
  return <>
    <div className="section-tools automation-toolbar">
      <div><h2>Rules</h2><p>{rows.filter(row => row.data.status === 'Active').length} active automations</p></div>
      <div className="automation-toolbar-actions">
        {onConnections && <button type="button" className="button secondary" onClick={onConnections}><Settings2 size={16} aria-hidden="true" /> Manage integrations</button>}
        {canWrite && <><button type="button" className="button secondary" onClick={onAdd}>New single-action rule</button><button type="button" className="button primary" onClick={() => setBuilder('new')}><Plus size={17} aria-hidden="true" /> Build workflow</button></>}
      </div>
    </div>
    <p className="automation-platforms">Available destinations include {automationDestinations.map(item => item.name).join(', ')}.</p>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {current ? <div className="glass-card automation">
      <aside className="flow-list">{rows.map(row => <button type="button" key={row.id} className={row.id === current.id ? 'selected' : ''} aria-pressed={row.id === current.id} onClick={() => { setSelected(row.id); setError('') }}><Workflow size={16} aria-hidden="true" />{row.title}</button>)}</aside>
      <div className="flow-canvas">
        <div className="mini-title"><h3>{current.title}</h3><Status value={asString(current.data.status)} /></div>
        <div className="flow-node"><span className="section-icon lemon"><Zap size={19} aria-hidden="true" /></span><div><small>Trigger</small><b>{current.data.trigger || 'Choose a trigger'}</b></div></div>
        <div className="flow-line" />
        {current.data.planMode === 'workflow' ? <WorkflowPreview entry={current} /> : <>
        {Number(current.data.delay || 0) > 0 && <>
          <div className="flow-node"><span className="section-icon violet"><Clock3 size={19} aria-hidden="true" /></span><div><small>Delay</small><b>{current.data.delay} minutes</b></div></div>
          <div className="flow-line" />
        </>}
        <div className="flow-node"><span className="section-icon mint"><Check size={19} aria-hidden="true" /></span><div><small>Action</small><b>{current.data.action || 'Choose an action'}</b></div></div>
        </>}
      </div>
      <aside className="flow-activity">
        <h3>Recent runs</h3>
        {runs.length ? <ul className="timeline">{runs.slice(0, 5).map(run => <li key={run.id}><b>{run.title}</b><Status value={asString(run.data.status)} />{run.data.detail && <small>{run.data.detail}</small>}{Array.isArray(run.data.history) && run.data.history.length > 0 && <details><summary>Steps</summary><ol>{run.data.history.map((line, index) => <li key={index}>{line}</li>)}</ol></details>}</li>)}</ul> : <p className="quiet">No runs yet.</p>}
        {(canWrite || current.data.planMode !== 'workflow') && <button className="button secondary" onClick={() => current.data.planMode === 'workflow' ? setBuilder(current) : onOpen(current)}>{canWrite ? 'Edit rule' : 'View rule'}</button>}
        {canWrite && <button className="button primary" disabled={saving} onClick={() => void toggle()}>{active ? 'Pause' : 'Activate'}</button>}
      </aside>
    </div> : <div className="glass-card"><Empty title="No automation rules yet" description="Create a rule to assign a follow-up, queue a call, or send an event to a connected app." icon={<Workflow size={24} />} /></div>}
    {builder && <WorkflowBuilder entry={builder === 'new' ? undefined : builder} people={people} entries={entries} onClose={() => setBuilder(undefined)} onSave={async input => { const saved = await onSave(input); setSelected(saved.id); return saved }} />}
  </>
}

export function Voice({ tab, entries, token, onQueue, onRefresh, onNotice, onPage, onSimulate }: { tab: string; entries: Entry[]; token: string; onQueue: (id: string) => Promise<void>; onRefresh: () => Promise<unknown>; onNotice: Notice; onPage: (page: string) => void; onSimulate?: () => void }) {
  const calls = entries.filter(entry => entry.type === 'communications' && entry.data.channel === 'call')
  const queue = entries.filter(entry => entry.type === 'call-job')
  const leads = entries.filter(entry => entry.type === 'leads' && entry.data.callConsent === true && entry.data.phone)
  const [id, setId] = useState('')
  const [selectedLead, setLead] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = calls.find(call => call.id === id) || calls[0]
  const config = useQuery({ queryKey: ['voice-status', token], queryFn: () => request<{ provider: string; queueEnabled: boolean; aiVoiceEnabled: boolean }>('/api/voice/status', token), enabled: !!token })
  const run = async (action: () => Promise<unknown>) => { setBusy(true); setError(''); try { await action() } catch (cause) { setError(message(cause)) } finally { setBusy(false) } }
  if (tab === 'Agent') return <section className="glass-card settings-card"><span className="section-icon lemon"><Headphones size={21} /></span><h2>Calling setup</h2><p>Manage instructions for the first caller and the call reviewer from the AI team.</p><p>{config.data ? `${config.data.provider} · ${config.data.queueEnabled ? 'Queue connected' : 'Queue setup required'}` : 'Voice provider configuration is managed on the server.'}</p>{config.data?.aiVoiceEnabled && <p>AI voice is configured. A lead must consent to AI-assisted, transcribed calls, and a First caller agent must be active.</p>}<button className="button primary" onClick={() => onPage('ai')}>Open AI team</button></section>
  if (tab === 'Queue') return <section className="glass-card register"><form className="register-tools" onSubmit={event => { event.preventDefault(); if (selectedLead) void run(async () => { await onQueue(selectedLead); setLead('') }) }}><select value={selectedLead} onChange={event => setLead(event.target.value)} aria-label="Eligible lead"><option value="">Select a lead with call consent</option>{leads.map(lead => <option key={lead.id} value={lead.id}>{lead.title}</option>)}</select><button className="button primary" disabled={busy || !selectedLead}><PhoneCall size={16} /> Queue call</button></form>{error && <p className="inline-error register-footnote">{error}</p>}{queue.length ? <div className="table-scroll"><table><thead><tr><th>Lead</th><th>Status</th><th>Queued</th><th>Details</th></tr></thead><tbody>{queue.map((item, index) => <tr key={item.id}><td><span className="row-link"><Avatar name={item.title} tint={index} />{item.title}</span></td><td><Status value={asString(item.data.status)} /></td><td>{labelDate(item.createdAt)}</td><td>{item.data.detail || '—'}</td></tr>)}</tbody></table></div> : <Empty title="No calls in queue" icon={<PhoneCall size={23} />} description="Select a lead who has consented to a call." />}</section>
  const startCall = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    void run(async () => {
      if (!token) { onNotice('Demo call recorded without contacting anyone'); form.reset(); return }
      await request('/api/messages/call', token, json({ to: data.get('to'), consent: data.get('consent') === 'on' }))
      await onRefresh()
      form.reset()
      onNotice('Call requested')
    })
  }

  return <section className="glass-card split-workspace voice-workspace">
    <aside className="conversation-list voice-history">
      <h3>Call history</h3>
      <div className="conversation-items">
        {calls.length ? calls.map((item, index) => <button type="button" key={item.id} className={item.id === active?.id ? 'selected' : ''} aria-pressed={item.id === active?.id} onClick={() => { setId(item.id); setError('') }}>
          <Avatar name={item.title} tint={index} /><span><b>{item.title}</b><small>{labelDate(item.createdAt)}</small></span>
        </button>) : <p className="quiet">No calls recorded.</p>}
      </div>
    </aside>
    <section className="conversation voice-detail">
      {active ? <>
        <div className="conversation-header">
          <Avatar name={active.title} tint={4} />
          <div className="conversation-identity"><h3>{active.title}</h3><p>{active.data.recipient || 'Call record'}</p></div>
          <Status value={asString(active.data.status)} />
        </div>
        <div className="voice-body">
          <h3>Call summary</h3><p>{active.data.summary || active.data.message || 'A summary has not been recorded.'}</p>
          {active.data.transcript && <details><summary>Transcript</summary><p>{active.data.transcript}</p></details>}
        </div>
      </> : <Empty title="Select a call" icon={<AudioLines size={24} />} description="Review call details and summaries here." />}
    </section>
    <aside className="flow-activity call-action">
      <h3>Manual call</h3>
      {onSimulate && <button type="button" className="button secondary demo-open-call" onClick={onSimulate}><Headphones size={16} aria-hidden="true" /> Simulate a call</button>}
      <form onSubmit={startCall}>
        <label>Phone number<input name="to" type="tel" pattern="\+[1-9][0-9]{7,14}" autoComplete="tel" placeholder="+919876543210" required /></label>
        <label className="check-field"><input name="consent" type="checkbox" required /> Contact has consented</label>
        <button className="button primary" disabled={busy}><PhoneCall size={15} /> Start call</button>
      </form>
      {error && <p className="inline-error" role="alert">{error}</p>}
    </aside>
  </section>
}

export function Inbox({ entries, token, channel, onRefresh, onSave, onNotice, onSettings }: { entries: Entry[]; token: string; channel: ConversationChannel; onRefresh: () => Promise<unknown>; onSave: Action; onNotice: Notice; onSettings?: () => void }) {
  const [search, setSearch] = useState('')
  const [id, setId] = useState('')
  const [composing, setCompose] = useState(false)
  const [composeExpanded, setComposeExpanded] = useState(false)
  const [threadOpen, setThreadOpen] = useState(false)
  const messageList = useRef<HTMLDivElement>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [drafting, requestDraft] = useState(false)
  const [composeTo, setComposeTo] = useState('')
  const smsRequest = useRef('')
  const sms = useQuery({ queryKey: ['sms-status', token], queryFn: () => request<{ available: boolean; variables: string[] }>('/api/messages/sms/status', token), enabled: channel === 'sms' && Boolean(token) })
  const smsFields = token ? sms.data?.variables || [] : ['name']
  const smsAvailable = !token || sms.data?.available === true
  const composeAllowed = ['email', 'whatsapp', 'sms', 'internal'].includes(channel)
  const phoneChannel = channel === 'whatsapp' || channel === 'sms'
  const label = conversationLabels[channel]
  const composeTitle = channel === 'email' ? 'New email' : channel === 'sms' ? 'Send SMS' : 'Compose message'
  const messageLimit = channel === 'whatsapp' ? 4096 : ['messenger', 'instagram'].includes(channel) ? 1000 : 6000
  const messages = entries.filter(entry => entry.type === 'communications' && entry.data.channel === channel)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const key = (entry: Entry) => asString(entry.data.recipient) || entry.title
  const threads = [...new Map([...messages].reverse().map(entry => [key(entry), entry])).values()].reverse().filter(entry => `${entry.title} ${entry.data.recipient} ${entry.data.message}`.toLowerCase().includes(search.toLowerCase()))
  const active = threads.find(item => key(item) === id) || threads[0]
  const conversation = active ? messages.filter(item => key(item) === key(active)).reverse() : []
  const activeKey = active ? key(active) : ''
  const latestMessageId = conversation.at(-1)?.id
  useEffect(() => {
    if (messageList.current) messageList.current.scrollTop = messageList.current.scrollHeight
  }, [activeKey, latestMessageId, threadOpen])
  const templates = entries.filter(entry => entry.type === 'message-template' && entry.data.status === 'Active' && asString(entry.data.channel).toLowerCase() === channel)
  const assistant = entries.find(entry => entry.type === 'ai-agent' && entry.data.purpose === 'Chat receptionist' && entry.data.status === 'Active')
  const draftReply = async () => {
    if (!assistant || !conversation.length) return
    setBusy(true); setError('')
    try {
      const transcript = conversation.slice(-6).map(item => `${item.data.direction === 'inbound' ? 'Contact' : 'Counsellor'}: ${item.data.message || ''}`).join('\n').slice(-7400)
      const response = await request<{ result: string }>('/api/ai/assist', token, json({ agentId: assistant.id, prompt: `Draft a short reply to the latest message in this conversation.\n\n${transcript}`, consent: true }))
      setText(response.result.slice(0, messageLimit)); requestDraft(false)
    } catch (cause) { setError(message(cause)) } finally { setBusy(false) }
  }
  const send = async (to: string, subject: string, body: string) => {
    setBusy(true); setError('')
    try {
      if (!token || channel === 'internal') await onSave({ type: 'communications', title: active?.data.recipient === to ? active.title : to, data: { channel, recipient: to, subject, message: body, status: 'Sent', direction: 'outbound' } })
      else {
        if (channel === 'email') await request('/api/messages/email', token, json({ to, subject: subject || 'Admissions follow-up', text: body }))
        if (channel === 'whatsapp') await request('/api/messages/whatsapp', token, json({ to, text: body }))
        if (channel === 'website') await request('/api/website/reply', token, json({ threadId: to, message: body }))
        if (channel === 'instagram' || channel === 'messenger') await request(`/api/messages/social/${channel}`, token, json({ to, text: body }))
        await onRefresh()
      }
      setText(''); setCompose(false); setThreadOpen(true); setId(to); onNotice(token ? 'Message sent' : 'Message saved in the demo')
    } catch (cause) { setError(message(cause)) } finally { setBusy(false) }
  }
  const sendSms = async (to: string, fields: FormData) => {
    const variables = Object.fromEntries(smsFields.map(name => [name, String(fields.get('sms-' + name) || '').trim()]))
    smsRequest.current ||= crypto.randomUUID()
    setBusy(true); setError('')
    try {
      if (token) {
        await request('/api/messages/sms', token, json({ to, variables, consent: fields.has('consent'), requestId: smsRequest.current }))
      } else {
        await onSave({ type: 'communications', title: to, data: { channel, recipient: to, message: 'Demo SMS for ' + variables.name, status: 'Submitted', direction: 'outbound' } })
      }
      setCompose(false); setThreadOpen(true); setId(to)
      onNotice(token ? 'SMS submitted to MSG91' : 'SMS saved in the demo')
    } catch (cause) { setError(message(cause)) } finally {
      setBusy(false)
      if (token) void onRefresh()
    }
  }
  const openCompose = (recipient = '') => {
    smsRequest.current = ''
    setComposeTo(recipient)
    setComposeExpanded(false)
    setCompose(true)
    setError('')
  }
  const selectThread = (thread: Entry) => {
    const next = key(thread)
    if (next !== activeKey) setText('')
    setId(next)
    setThreadOpen(true)
    setError('')
  }
  const reply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (active && text.trim() && !busy) void send(key(active), asString(active.data.subject), text.trim())
  }
  const compose = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (busy) return
    const to = String(data.get('to')).trim()
    if (channel === 'sms') void sendSms(to, data)
    else void send(channel === 'email' ? to.toLowerCase() : to, String(data.get('subject') || '').trim(), String(data.get('message') || '').trim())
  }

  return <>
    <section className={channel === 'email' ? 'glass-card split-workspace inbox-workspace' : 'glass-card split-workspace inbox-workspace chat-workspace'} data-thread-open={threadOpen && !!active}>
      <aside className="conversation-list inbox-list">
        <div className="inbox-list-header">
          <h3>{channel === 'email' ? 'All mail' : label}</h3>
          <div className="inbox-list-actions">
            {composeAllowed && <button type="button" className="icon-button" aria-label={composeTitle} title={composeTitle} onClick={() => openCompose()}><Plus size={18} /></button>}
            {onSettings && <button type="button" className="icon-button" aria-label="Manage integrations" title="Manage integrations" onClick={onSettings}><Settings2 size={16} /></button>}
          </div>
        </div>
        <div className="list-tools"><SearchField value={search} onChange={setSearch} placeholder="Search conversations" /></div>
        <div className="conversation-items">
          {threads.length ? threads.map((thread, index) => <button type="button" key={key(thread)} className={thread === active ? 'selected' : ''} aria-pressed={thread === active} onClick={() => selectThread(thread)}>
            <Avatar name={thread.title} tint={index} /><span><b>{thread.title}</b><small>{thread.data.subject || thread.data.message}</small></span>
          </button>) : <p className="quiet">No conversations found.</p>}
        </div>
      </aside>
      <section className="conversation inbox-thread">
        {active ? <>
          <div className="conversation-header">
            <button type="button" className="icon-button thread-back" aria-label="Back to conversations" onClick={() => setThreadOpen(false)}><ChevronLeft size={20} /></button>
            <Avatar name={active.title} tint={3} />
            <div className="conversation-identity"><h3>{active.title}</h3><p>{label} · {active.data.recipient}</p></div>
            {composeAllowed && <button type="button" className="icon-button thread-compose" aria-label={composeTitle} title={composeTitle} onClick={() => openCompose()}><Plus size={18} /></button>}
          </div>
          <div className="conversation-messages" ref={messageList} tabIndex={0} aria-label="Conversation messages">
            {conversation.map(item => <article key={item.id} className={item.data.direction === 'inbound' ? 'bubble inbound' : 'bubble outbound'}>
              {item.data.subject && <b>{item.data.subject}</b>}<p>{item.data.message || item.data.detail}</p><small>{labelDate(item.createdAt)} · {formatTime(item.createdAt)}{channel === 'sms' && item.data.status && <> · {item.data.status}</>}</small>
            </article>)}
          </div>
          {channel === 'sms' ? <div className="composer"><button type="button" className="button primary composer-send" onClick={() => openCompose(key(active))}><Send size={16} /> Send another SMS</button></div> : <form className="composer" onSubmit={reply}>
            <textarea key={activeKey} rows={3} aria-label="Reply" maxLength={messageLimit} value={text} onChange={event => setText(event.target.value)} placeholder="Write a reply…" />
            <div className="composer-actions">
              {templates.length > 0 && <select className="compact" aria-label="Insert template" value="" onChange={event => setText(asString(templates.find(template => template.id === event.target.value)?.data.message).slice(0, messageLimit))}>
                <option value="">Insert template</option>{templates.map(template => <option key={template.id} value={template.id}>{template.title}</option>)}
              </select>}
              {token && assistant && <button type="button" className="text-button" onClick={() => { setError(''); requestDraft(true) }}><Sparkles size={15} /> Draft with AI</button>}
              <button className="button primary composer-send" disabled={!text.trim() || busy}><Send size={16} /> Send</button>
            </div>
            {error && !composing && !drafting && <p role="alert" className="inline-error">{error}</p>}
          </form>}
        </> : <Empty title={channel === 'email' ? 'No email to show' : 'No conversation selected'} description={search ? 'Try another search.' : composeAllowed ? 'Compose a message or select a conversation.' : 'Messages appear here when someone contacts your business.'} icon={<InboxIcon size={23} />} action={composeAllowed ? <button className="button primary" onClick={() => openCompose()}><Plus size={16} /> {composeTitle}</button> : undefined} />}
      </section>
    </section>
    {drafting && <Dialog title="Draft a reply with AI" description="Generate a draft using recent messages in this conversation and published workspace knowledge." onClose={() => { requestDraft(false); setError('') }}>
      <div className="dialog-body"><p>Review the draft and edit it before sending.</p>{error && <p className="inline-error" role="alert">{error}</p>}</div>
      <footer className="dialog-footer"><button className="button secondary" onClick={() => { requestDraft(false); setError('') }}>Cancel</button><button className="button primary" disabled={busy} onClick={() => void draftReply()}>{busy ? 'Generating…' : 'Generate draft'}</button></footer>
    </Dialog>}
    {composing && <Dialog wide title={composeTitle} onClose={() => { if (!busy) setCompose(false) }}>
      <form onSubmit={compose}>
        <div className="dialog-body field-grid message-form">
          <label className="full-field">{channel === 'internal' ? 'Team thread' : 'To'}<input name="to" type={channel === 'email' ? 'email' : phoneChannel ? 'tel' : 'text'} pattern={phoneChannel ? '\\+[1-9][0-9]{7,14}' : undefined} defaultValue={composeTo} required placeholder={channel === 'email' ? 'student@example.com' : phoneChannel ? '+919876543210' : 'Admissions team'} /></label>
          {channel === 'email' && <label className="full-field">Subject<input name="subject" required maxLength={200} /></label>}
          {channel === 'sms' ? <>
            <p className="quiet full-field">{smsAvailable ? 'This SMS uses the configured MSG91 template. Enter the recipient with country code.' : sms.isPending ? 'Loading the SMS settings…' : sms.isError ? sms.error.message : 'Connect a MSG91 template in Settings → Integrations to send SMS.'}</p>
            {smsAvailable && <>
              {smsFields.map(name => <label key={name}>{name}<input name={'sms-' + name} maxLength={250} required /></label>)}
              <label className="check-field full-field"><input type="checkbox" name="consent" required /> Recipient has consented to receive this SMS</label>
            </>}
          </> : <div className="full-field message-field">
            <div className="message-field-heading"><label htmlFor="compose-message">Message</label><button type="button" className="text-button" aria-expanded={composeExpanded} aria-controls="compose-message" onClick={() => setComposeExpanded(value => !value)}>{composeExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}{composeExpanded ? 'Reduce editor' : 'Expand editor'}</button></div>
            <textarea id="compose-message" name="message" rows={composeExpanded ? 14 : 7} required maxLength={messageLimit} placeholder="Write your message…" />
          </div>}
          {error && <p className="inline-error" role="alert">{error}</p>}
        </div>
        <footer className="dialog-footer"><button type="button" className="button secondary" disabled={busy} onClick={() => setCompose(false)}>Cancel</button><button className="button primary" disabled={busy || channel === 'sms' && !smsAvailable}><Send size={16} />{busy ? 'Sending…' : channel === 'sms' ? 'Send SMS' : 'Send message'}</button></footer>
      </form>
    </Dialog>}
  </>
}

type Account = User & { isActive: boolean }
type Audit = { id: string; action: string; resource: string; actor?: { name: string }; createdAt: string }
export function Admin({ tab, token, user, people, entries, onNotice, onSessionChange }: { tab: string; token: string; user: User; people: User[]; entries: Entry[]; onNotice: Notice; onSessionChange?: (value: string) => void }) {
  const cache = useQueryClient()
  const [edit, setEdit] = useState<Account | 'new'>()
  const [registration, setRegistration] = useState<'password' | 'email' | 'link'>('password')
  const [invitation, setInvitation] = useState<Invitation>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [q, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const accounts = useQuery({ queryKey: ['accounts', token], queryFn: () => request<Account[]>('/api/users', token), enabled: !!token && tab === 'Team' })
  const audit = useQuery({ queryKey: ['audit', token, q, page, tab], queryFn: () => request<{ total: number; items: Audit[] }>(`/api/audit?q=${encodeURIComponent(q)}&page=${page}&kind=${tab === 'Login history' ? 'login' : 'all'}`, token), enabled: !!token && ['Audit log', 'Login history'].includes(tab) })
  if (tab === 'Security') return <div className="reports-layout">
    <Security token={token} user={user} onSessionChange={onSessionChange} />
    {user.role !== 'PARTNER' && <CompanySignInAccount token={token} />}
    {user.role === 'ADMIN' && <><SignInPolicySettings token={token} user={user} /><CompanySignInSettings token={token} /></>}
  </div>
  if (tab === 'Account') return <div className="dashboard-stack"><AccountSettings user={user} token={token} onSessionChange={onSessionChange} onNotice={onNotice} />{user.role !== 'PARTNER' && !user.accessRestrictions?.includes('hr') && token && <AttendanceToday token={token} />}</div>
  if (['Audit log', 'Login history'].includes(tab)) return <section className="glass-card register"><div className="register-tools"><SearchField value={q} onChange={value => { setSearch(value); setPage(0) }} placeholder="Search audit history" /></div>{audit.isError ? <p className="inline-error register-footnote">{audit.error.message}</p> : audit.data?.items.length ? <><div className="table-scroll"><table><thead><tr><th>Action</th><th>Resource</th><th>Actor</th><th>Date</th></tr></thead><tbody>{audit.data.items.map(event => <tr key={event.id}><td>{event.action}</td><td>{event.resource}</td><td>{event.actor?.name || 'System or external'}</td><td>{labelDate(event.createdAt)} · {formatTime(event.createdAt)}</td></tr>)}</tbody></table></div><div className="table-footer"><span>{audit.data.total} events</span><Pagination page={page} pages={Math.ceil(audit.data.total / 25)} onChange={setPage} /></div></> : <Empty title={audit.isLoading ? 'Loading events…' : 'No audit events found'} />}</section>
  const users = token ? accounts.data || [] : people.map(person => ({ ...person, isActive: true }))
  const editRow = edit && edit !== 'new' ? edit : undefined
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError(''); const form = new FormData(event.currentTarget)
    const change = { role: form.get('role'), branch: form.get('branch'), department: form.get('department'), accessRestrictions: form.getAll('accessRestrictions') }
    try {
      if (editRow) await request(`/api/users/${editRow.id}`, token, json({ ...change, isActive: form.get('status') === 'active' }, 'PATCH'))
      else if (registration !== 'password') {
        const result = await request<Invitation>('/api/users/invitations', token, json({ ...change, name: form.get('name'), email: form.get('email'), delivery: registration }))
        setInvitation(result)
        setEdit(undefined)
        return
      }
      else await request('/api/users', token, json({ ...change, name: form.get('name'), email: form.get('email'), password: form.get('password') }))
      await cache.invalidateQueries({ queryKey: ['accounts', token] }); await cache.invalidateQueries({ queryKey: ['directory', token] }); setEdit(undefined); onNotice('Account saved')
    } catch (cause) { setError(message(cause)) } finally { setBusy(false) }
  }
  return <section className="glass-card register"><div className="register-tools"><SearchField value={q} onChange={setSearch} placeholder="Find a team member" /><div className="spacer" />{user.role === 'ADMIN' && !!token && <button className="button primary" onClick={() => { setError(''); setRegistration('password'); setInvitation(undefined); setEdit('new') }}><Plus size={16} /> Add user</button>}</div>{accounts.isError ? <p className="inline-error register-footnote">{accounts.error.message}</p> : <div className="table-scroll"><table><thead><tr><th>Name</th><th>Role</th><th>Branch</th><th>Department</th><th>Status</th></tr></thead><tbody>{users.filter(item => `${item.name} ${item.email}`.toLowerCase().includes(q.toLowerCase())).map((item, index) => <tr key={item.id}><td>{user.role === 'ADMIN' && token ? <button className="row-link" onClick={() => { setError(''); setEdit(item) }}><Avatar name={item.name} tint={index} /><span>{item.name}<small>{item.email}</small></span></button> : <span className="row-link"><Avatar name={item.name} tint={index} />{item.name}</span>}</td><td>{roleLabels[item.role]}</td><td>{item.branch || '—'}</td><td>{item.department || '—'}</td><td><Status value={item.isActive ? 'Active' : 'Deactivated'} /></td></tr>)}</tbody></table></div>}{invitation && <Dialog title="User invitation" onClose={() => setInvitation(undefined)}><div className="dialog-body"><InvitationLink invitation={invitation} /></div><footer className="dialog-footer"><button className="button primary" onClick={() => setInvitation(undefined)}>Done</button></footer></Dialog>}{edit && <Dialog title={editRow ? editRow.name : 'Add user'} description={editRow ? 'Update this person’s role or account access.' : 'Set sign-in details and choose a workspace role.'} onClose={() => setEdit(undefined)}><form onSubmit={event => void submit(event)}><div className="dialog-body field-grid">{!editRow && <><label>Full name<input name="name" autoComplete="off" placeholder="e.g. Priya Shah" required /></label><label>Work email<input name="email" type="email" autoComplete="off" placeholder="name@company.com" required /></label><label>Account setup<select value={registration} onChange={event => setRegistration(event.target.value as typeof registration)}><option value="password">Set password now</option><option value="email">Email an invitation</option><option value="link">Create an invitation link</option></select></label>{registration === 'password' && <div className="full-field"><label>Initial password<input name="password" type="password" autoComplete="new-password" minLength={12} aria-describedby="new-user-password-hint" required /></label><p className="field-hint" id="new-user-password-hint">Use at least 12 characters.</p></div>}</>}<label>Role<select name="role" defaultValue={editRow?.role || 'CALLER'}>{Object.entries(roleLabels).map(([role, label]) => <option value={role as Role} key={role}>{label}</option>)}</select></label>{editRow && <label>Account status<select name="status" defaultValue={editRow.isActive ? 'active' : 'inactive'}><option value="active">Active</option><option value="inactive">Deactivated</option></select></label>}<label>Branch (optional)<input name="branch" list="workspace-branches" defaultValue={editRow?.branch || ''} /><datalist id="workspace-branches">{entries.filter(row => row.type === 'org-branch' && row.data.status === 'Active').map(row => <option key={row.id} value={row.title} />)}</datalist></label><label>Department (optional)<input name="department" list="workspace-departments" defaultValue={editRow?.department || ''} /><datalist id="workspace-departments">{entries.filter(row => row.type === 'org-department' && row.data.status === 'Active').map(row => <option key={row.id} value={row.title} />)}</datalist></label><fieldset className="full-field field-grid"><legend>Restrict access</legend>{Object.entries(accessAreas).map(([id, label]) => <label className="check-field" key={id}><input type="checkbox" name="accessRestrictions" value={id} defaultChecked={editRow?.accessRestrictions?.includes(id)} />{label}</label>)}</fieldset>{error && <p className="inline-error" role="alert">{error}</p>}</div><footer className="dialog-footer"><button className="button secondary" type="button" onClick={() => setEdit(undefined)}>Cancel</button><button className="button primary" disabled={busy}>{busy ? 'Saving…' : editRow ? 'Save changes' : registration === 'password' ? 'Create user' : registration === 'email' ? 'Send invitation' : 'Create link'}</button></footer></form></Dialog>}</section>
}

export function Security({ token, user, onSessionChange }: { token: string; user: User; onSessionChange?: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const close = () => { setOpen(false); setKey(''); setError('') }
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('')
    const values = new FormData(event.currentTarget)
    try {
      if (key || user.mfaEnabled) {
        const result = await request<{ token: string }>(`/auth/mfa/${user.mfaEnabled ? 'disable' : 'enable'}`, token, json({ password: values.get('password') ?? undefined, code: values.get('code') }))
        close(); onSessionChange?.(result.token)
      } else setKey((await request<{ secret: string }>('/auth/mfa/setup', token, json({ password: values.get('password') }))).secret)
    } catch (cause) { setError(message(cause)) } finally { setBusy(false) }
  }
  return <section className="glass-card settings-card"><span className="section-icon lemon"><Settings2 size={21} /></span><h2>Two-factor authentication</h2><p>Use an authenticator app to add a code to your sign-in.</p><Status value={user.mfaEnabled ? 'Active' : 'Disabled'} />{user.mfaManaged && user.mfaEnabled ? <p>Your workspace requires two-factor authentication.</p> : <button className="button primary" disabled={!token} onClick={() => setOpen(true)}>{user.mfaEnabled ? 'Turn off two-factor authentication' : 'Set up two-factor authentication'}</button>}{open && <Dialog title={user.mfaEnabled ? 'Turn off two-factor authentication' : 'Set up two-factor authentication'} onClose={close}><form key={key ? 'code' : 'password'} onSubmit={event => void submit(event)}><div className="dialog-body field-grid">{!key && <label className="full-field">Current password<input name="password" type="password" autoComplete="current-password" required /></label>}{key && <label className="full-field">Add this setup key to your authenticator app<input value={key} readOnly onFocus={event => event.currentTarget.select()} /></label>}{(key || user.mfaEnabled) && <label className="full-field">Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>}{error && <p role="alert" className="inline-error full-field">{error}</p>}</div><footer className="dialog-footer"><button className="button secondary" type="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy}>{key ? 'Enable' : user.mfaEnabled ? 'Turn off' : 'Continue'}</button></footer></form></Dialog>}</section>
}

export function PartnerPortal({ token }: { token: string }) {
  const cache = useQueryClient()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const records = useQuery({ queryKey: ['partner', token], queryFn: () => request<{ id: string; title: string; student: string; programme: string; status: string }[]>('/api/partner/assignments', token) })
  return <section className="glass-card register">{(records.isError || error) && <p className="inline-error register-footnote">{error || records.error?.message}</p>}{records.data?.length ? <div className="table-scroll"><table><thead><tr><th>Assignment</th><th>Student</th><th>Programme</th><th>Decision</th></tr></thead><tbody>{records.data.map(row => <tr key={row.id}><td>{row.title}</td><td>{row.student}</td><td>{row.programme || '—'}</td><td><select aria-label={`Decision for ${row.student}`} value={row.status} disabled={busy === row.id} onChange={event => { setBusy(row.id); setError(''); void request(`/api/partner/assignments/${row.id}`, token, json({ status: event.target.value }, 'PATCH')).then(() => cache.invalidateQueries({ queryKey: ['partner', token] })).catch(cause => setError(message(cause))).finally(() => setBusy('')) }}><option disabled>Shared</option><option>Shortlisted</option><option>Accepted</option><option>Declined</option></select></td></tr>)}</tbody></table></div> : <Empty title="No shared assignments" description="Student applications shared with your account appear here." />}</section>
}
