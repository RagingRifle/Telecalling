import { useState } from 'react'
import { ArrowDown, ArrowUp, Check, Clock3, GitBranch, Plus, Trash2 } from 'lucide-react'
import type { SaveInput } from './api'
import { Dialog } from './ui'
import { asString, leadSources, type Entry, type User } from './workspace'
import { automationLeadStages } from './sales-pipelines'
import { automationDestinations } from './automation'

type Destination = typeof automationDestinations[number]['id']
type Instruction = { kind: 'task'; title: string; dueIn: number } | { kind: 'notification'; title: string } | { kind: 'stage'; stage: string } | { kind: 'wait'; minutes: number } | { kind: 'delivery'; destination: Destination }
type Branch = { kind: 'branch'; field: 'Status' | 'Priority' | 'Source'; equals: string; yes: Instruction[]; no: Instruction[] }
type Step = Instruction | Branch
type Kind = Step['kind']
const labels: Record<Kind, string> = { task: 'Create task', notification: 'Notify owner', stage: 'Change lead stage', wait: 'Wait', branch: 'Branch on a condition', delivery: 'Send to an integration' }
const triggers = ['Lead created', 'Call answered', 'Call missed', 'Task overdue', 'Application deadline', 'Invoice paid']
const defaultAudience = { owner: '', stage: '', source: '', priority: '', tag: '' }
function readAudience(entry: Entry | undefined): typeof defaultAudience {
  try { return { ...defaultAudience, ...JSON.parse(asString(entry?.data.planAudience)) } } catch { return defaultAudience }
}
const templates: { name: string; trigger: string; steps: Step[] }[] = [
  { name: 'New lead follow-up', trigger: 'Lead created', steps: [{ kind: 'task', title: 'Contact the new lead', dueIn: 60 }] },
  { name: 'Notify on urgent enquiries', trigger: 'Lead created', steps: [{ kind: 'branch', field: 'Priority', equals: 'Urgent', yes: [{ kind: 'notification', title: 'Urgent lead assigned' }], no: [{ kind: 'task', title: 'Review new enquiry', dueIn: 120 }] }] },
  { name: 'Follow up after payment', trigger: 'Invoice paid', steps: [{ kind: 'wait', minutes: 15 }, { kind: 'task', title: 'Confirm next steps with the customer', dueIn: 60 }] },
]

function instruction(kind: Kind): Step {
  switch (kind) {
    case 'task': return { kind, title: '', dueIn: 60 }
    case 'notification': return { kind, title: '' }
    case 'stage': return { kind, stage: 'Qualified' }
    case 'wait': return { kind, minutes: 15 }
    case 'delivery': return { kind, destination: 'zapier' }
    case 'branch': return { kind, field: 'Status', equals: '', yes: [], no: [] }
  }
}

function readWorkflow(entry: Entry | undefined): Step[] {
  if (!entry || entry.data.planMode !== 'workflow' || typeof entry.data.planSteps !== 'string') return []
  try {
    const steps: unknown = JSON.parse(entry.data.planSteps)
    return Array.isArray(steps) ? steps : []
  } catch { return [] }
}

export function WorkflowBuilder({ entry, people, entries, onClose, onSave }: { entry?: Entry; people: User[]; entries: Entry[]; onClose: () => void; onSave: (input: SaveInput) => Promise<Entry> }) {
  const stages = automationLeadStages(entries)
  const [title, setTitle] = useState(entry?.title || '')
  const [trigger, setTrigger] = useState(asString(entry?.data.trigger) || 'Lead created')
  const [ownerId, setOwnerId] = useState(entry?.ownerId || asString(entry?.data.ownerId))
  const [steps, setSteps] = useState(() => readWorkflow(entry))
  const [audience, setAudience] = useState(() => readAudience(entry))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hasLead = trigger !== 'Application deadline'
  const members = people.filter(person => person.role !== 'PARTNER')
  const tags = entries.filter(row => row.type === 'lead-tag' && (row.data.status === 'Active' || row.id === audience.tag))
  const sources = [...new Set([...leadSources, ...entries.filter(row => row.type === 'leads').map(row => asString(row.data.source)), audience.source])].filter(Boolean)
  const set = (key: keyof typeof audience, value: string) => setAudience(current => ({ ...current, [key]: value }))

  async function save(status: 'Paused' | 'Active') {
    setBusy(true)
    setError('')
    try {
      const filters = hasLead ? audience : { ...defaultAudience, owner: audience.owner }
      await onSave({ id: entry?.id, type: 'automation', title: title.trim(), data: { status, trigger, ownerId, planMode: 'workflow', planSteps: JSON.stringify(steps), planAudience: JSON.stringify(filters) } })
      onClose()
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The workflow could not be saved') }
    finally { setBusy(false) }
  }

  return <Dialog title={entry ? 'Edit workflow' : 'Build a workflow'} wide onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault()
      const action = (event.nativeEvent as SubmitEvent).submitter
      void save(action instanceof HTMLButtonElement && action.value === 'Active' ? 'Active' : 'Paused')
    }}>
      <div className="dialog-body workflow-builder">
        {!entry && <label>Template<select defaultValue="" onChange={event => {
          const selected = templates.find(template => template.name === event.target.value)
          if (selected) { setTitle(selected.name); setTrigger(selected.trigger); setSteps(selected.steps) }
        }}><option value="">Blank workflow</option>{templates.map(template => <option key={template.name}>{template.name}</option>)}</select></label>}
        <div className="field-grid">
          <label>Name<input value={title} onChange={event => setTitle(event.target.value)} maxLength={200} required /></label>
          <label>Trigger<select value={trigger} onChange={event => setTrigger(event.target.value)}>{triggers.map(option => <option key={option}>{option}</option>)}</select></label>
          <label>Assign actions to<select value={ownerId} onChange={event => setOwnerId(event.target.value)}><option value="">Record owner</option>{people.filter(person => person.role !== 'PARTNER').map(person => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
        </div>
        <fieldset className="booking-hosts">
          <legend>Audience</legend>
          <div className="field-grid">
            <label>Record owner<select value={audience.owner} onChange={event => set('owner', event.target.value)}>
              <option value="">Any owner</option><option value="unassigned">Unassigned</option>{members.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select></label>
            {hasLead && <>
              <label>Lead stage<select value={audience.stage} onChange={event => set('stage', event.target.value)}>
                <option value="">Any stage</option>{[...new Set([...stages, 'Converted', audience.stage].filter(Boolean))].map(stage => <option key={stage}>{stage}</option>)}
              </select></label>
              <label>Lead source<select value={audience.source} onChange={event => set('source', event.target.value)}>
                <option value="">Any source</option>{sources.map(source => <option key={source}>{source}</option>)}
              </select></label>
              <label>Lead priority<select value={audience.priority} onChange={event => set('priority', event.target.value)}>
                <option value="">Any priority</option>{['Low', 'Normal', 'High', 'Urgent'].map(priority => <option key={priority}>{priority}</option>)}
              </select></label>
              {tags.length > 0 && <label>Lead tag<select value={audience.tag} onChange={event => set('tag', event.target.value)}>
                <option value="">Any tag</option>{tags.map(tag => <option key={tag.id} value={tag.id}>{tag.title}</option>)}
              </select></label>}
            </>}
          </div>
        </fieldset>
        <WorkflowSteps steps={steps} update={setSteps} stages={stages} />
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-footer"><button type="button" className="button secondary" onClick={onClose}>Cancel</button>
        <button className="button secondary" value="Paused" disabled={busy || !steps.length}>Save paused</button>
        <button className="button primary" value="Active" disabled={busy || !steps.length}>Save and activate</button></footer>
    </form>
  </Dialog>
}

function WorkflowSteps({ steps, update, stages, nested = false }: { steps: Step[]; update: (next: Step[]) => void; stages: string[]; nested?: boolean }) {
  const allowed = (Object.keys(labels) as Kind[]).filter(kind => !nested || kind !== 'branch')
  return <div className="workflow-step-list">
    {steps.map((step, index) => {
      const replace = (next: Step) => update(steps.map((item, position) => position === index ? next : item))
      const move = (offset: number) => {
        const next = [...steps]
        next.splice(index, 1)
        next.splice(index + offset, 0, step)
        update(next)
      }
      return <fieldset className="workflow-step" key={index}>
        <div className="workflow-step-heading">
          <label>Action<select value={step.kind} onChange={event => replace(instruction(event.target.value as Kind))}>{allowed.map(kind => <option value={kind} key={kind}>{labels[kind]}</option>)}</select></label>
          <div><button type="button" className="icon-button" aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => move(-1)}><ArrowUp size={16} /></button>
            <button type="button" className="icon-button" aria-label={`Move step ${index + 1} down`} disabled={index === steps.length - 1} onClick={() => move(1)}><ArrowDown size={16} /></button>
            <button type="button" className="icon-button" aria-label={`Remove step ${index + 1}`} onClick={() => update(steps.filter((_, position) => position !== index))}><Trash2 size={16} /></button></div>
        </div>
        {(step.kind === 'task' || step.kind === 'notification') && <label>Title<input value={step.title} onChange={event => replace({ ...step, title: event.target.value })} maxLength={200} required /></label>}
        {step.kind === 'task' && <label>Due in minutes<input type="number" min={0} max={10080} value={step.dueIn} onChange={event => replace({ ...step, dueIn: Number(event.target.value) })} required /></label>}
        {step.kind === 'wait' && <label>Minutes<input type="number" min={1} max={10080} value={step.minutes} onChange={event => replace({ ...step, minutes: Number(event.target.value) })} required /></label>}
        {step.kind === 'stage' && <label>Lead stage<select value={step.stage} onChange={event => replace({ ...step, stage: event.target.value })}>{stages.map(stage => <option key={stage}>{stage}</option>)}</select></label>}
        {step.kind === 'delivery' && <label>Destination<select value={step.destination} onChange={event => replace({ ...step, destination: event.target.value as Destination })}>
          {automationDestinations.map(destination => <option key={destination.id} value={destination.id}>{destination.name}</option>)}
        </select></label>}
        {step.kind === 'branch' && <>
          <div className="field-grid">
            <label>Match field<select value={step.field} onChange={event => replace({ ...step, field: event.target.value as Branch['field'] })}><option>Status</option><option>Priority</option><option>Source</option></select></label>
            <label>Equals<input value={step.equals} onChange={event => replace({ ...step, equals: event.target.value })} maxLength={200} required /></label>
          </div>
          {(['yes', 'no'] as const).map(key => <div className="workflow-branch-section" key={key}>
            <h3>{key === 'yes' ? 'If it matches' : 'Otherwise'}</h3>
            <WorkflowSteps steps={step[key]} nested stages={stages} update={next => replace({ ...step, [key]: next as Instruction[] })} />
          </div>)}
        </>}
      </fieldset>
    })}
    <button type="button" className="button secondary" disabled={steps.length >= (nested ? 6 : 12)} onClick={() => update([...steps, instruction('task')])}><Plus size={16} /> Add step</button>
  </div>
}

export function WorkflowPreview({ entry }: { entry: Entry }) {
  const steps = readWorkflow(entry)
  const caption = (step: Step) => step.kind === 'stage' ? step.stage : step.kind === 'wait' ? `${step.minutes} minutes` : step.kind === 'branch' ? `${step.field} equals ${step.equals}` : step.kind === 'delivery' ? automationDestinations.find(item => item.id === step.destination)?.action : step.title
  return <div className="workflow-preview">
    {steps.map((step, index) => <div key={index}>
      {index > 0 && <div className="flow-line" />}
      <div className="flow-node"><span className="section-icon mint">{step.kind === 'branch' ? <GitBranch size={17} /> : step.kind === 'wait' ? <Clock3 size={17} /> : <Check size={17} />}</span>
        <div><small>{labels[step.kind]}</small><b>{caption(step)}</b></div></div>
      {step.kind === 'branch' && <div className="workflow-branch-preview">{(['yes', 'no'] as const).map(key => <div key={key}>
        <b>{key === 'yes' ? 'Match' : 'Otherwise'}</b>{step[key].length > 0 ? <ul>{step[key].map((child, childIndex) => <li key={childIndex}>{labels[child.kind]} · {caption(child)}</li>)}</ul> : <p>Continue</p>}
      </div>)}</div>}
    </div>)}
  </div>
}
