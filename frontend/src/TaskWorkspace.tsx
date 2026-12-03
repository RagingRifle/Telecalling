import { useState, type FormEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, ChevronDown, ChevronUp, ClipboardList, Plus } from 'lucide-react'
import type { SaveInput } from './api'
import { asString, labelDate, type Entry, type User } from './workspace'
import { boardKey, defaultTaskBoard, serializeTaskBoard, taskBoards, taskStage, taskStates, type TaskBoard, type TaskStage } from './taskBoards'
import { Empty, SearchField, Status, Tabs } from './ui'

const defaultDate = () => { const date = new Date(); date.setHours(0, 0, 0, 0); return date }
const addDays = (date: Date, count: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + count)
const formatDay = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
const failed = (error: unknown) => error instanceof Error ? error.message : 'Could not save your change'

export function TaskWorkspace({ entries, people, user, canWrite, onSave, onOpen, onAdd }: {
  entries: Entry[]; people: User[]; user: User; canWrite: boolean; onSave: (input: SaveInput) => Promise<Entry>
  onOpen: (task: Entry) => void; onAdd: (board: TaskBoard, date?: Date) => void
}) {
  const [selected, setSelected] = useState('')
  const [view, setView] = useState('Board')
  const [search, setSearch] = useState('')
  const [owner, setOwner] = useState('')
  const [type, setType] = useState('')
  const [tag, setTag] = useState('')
  const [archived, setArchived] = useState(false)
  const [editing, setEditing] = useState<TaskBoard>()
  const [busy, setBusy] = useState('')
  const [focusDay, setFocusDay] = useState(defaultDate)
  const [error, setError] = useState('')
  const boards = taskBoards(entries)
  const board = boards.find(item => boardKey(item) === selected) || boards[0]
  const tasks = entries.filter(entry => {
    const assigned = entry.ownerId || asString(entry.data.ownerId)
    return entry.type === 'tasks-workflows' && asString(entry.data.boardId) === boardKey(board) &&
      (entry.data.taskArchived === true) === archived && (!owner || (owner === 'unassigned' ? !assigned : assigned === owner)) &&
      (!type || entry.data.taskType === type) && (!tag || Array.isArray(entry.data.taskTags) && entry.data.taskTags.includes(tag)) &&
      (!search.trim() || [entry.title, entry.data.detail, entry.data.notes].some(value => asString(value).toLowerCase().includes(search.trim().toLowerCase())))
  }).sort((left, right) => (asString(left.data.due) || '~').localeCompare(asString(right.data.due) || '~'))
  const stages = board.stages.filter(stage => !stage.archived || tasks.some(task => taskStage(board, task.data)?.id === stage.id))
  const admin = user.role === 'ADMIN'
  const mayEdit = (task: Entry) => canWrite && !board.archived && (!['CALLER', 'HR'].includes(user.role) || (task.ownerId || task.data.ownerId) === user.id)
  const alter = async (task: Entry, data: SaveInput['data']) => {
    if (busy || !mayEdit(task)) return
    setBusy(task.id); setError('')
    try { await onSave({ id: task.id, type: task.type, title: task.title, data }) }
    catch (cause) { setError(failed(cause)) }
    finally { setBusy('') }
  }
  const move = (task: Entry, stage: TaskStage) => {
    if (!stage.archived && stage.id !== taskStage(board, task.data)?.id) void alter(task, { taskLane: stage.id, status: stage.status })
  }
  const chooseBoard = (value: string) => {
    setSelected(value); setType(''); setTag(''); setArchived(false); setError('')
  }
  const newTask = (date?: Date) => {
    if (canWrite && !archived && !board.archived) onAdd(board, date)
  }
  if (editing) return <TaskBoardEditor board={editing} onClose={() => setEditing(undefined)} onSave={async next => {
    const record = await onSave({ id: next.id, type: 'task-board', title: next.title, data: serializeTaskBoard(next) })
    chooseBoard(next.defaultBoard ? '' : record.id)
    setEditing(undefined)
  }} />
  const weekStart = addDays(focusDay, -((focusDay.getDay() + 6) % 7))
  const card = (task: Entry) => {
    const stage = taskStage(board, task.data)
    const editable = mayEdit(task) && task.data.status !== 'Approval needed'
    return <article className="task-board-card" key={task.id} draggable={editable && !archived && !busy}
      onDragStart={event => event.dataTransfer.setData('text/plain', task.id)}>
      <button type="button" className="row-link" onClick={() => onOpen(task)}>{task.title}</button>
      <div className="task-board-meta"><Status value={asString(task.data.status) || 'To do'} />
        {task.data.due && <span>{labelDate(String(task.data.due))}</span>}
        {task.data.priority && <span>{task.data.priority}</span>}
        {task.data.taskType && <span>{task.data.taskType}</span>}
        {Array.isArray(task.data.taskTags) && task.data.taskTags.map(value => <span key={value}>{value}</span>)}
      </div>
      {editable && <div className="calendar-actions">
        {!archived && <select aria-label={`Move ${task.title}`} value={stage?.id || ''} disabled={Boolean(busy)}
          onChange={event => { const next = stages.find(option => option.id === event.target.value); if (next) move(task, next) }}>
          {!stage && <option value="">Select a stage</option>}
          {stages.filter(option => !option.archived || option.id === stage?.id).map(option => <option key={option.id} value={option.id} disabled={option.archived}>{option.name}</option>)}
        </select>}
        <button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => void alter(task, { taskArchived: !archived })}>{archived ? 'Restore' : 'Archive'}</button>
      </div>}
    </article>
  }
  return <section className="glass-card task-workspace">
    <header className="section-tools booking-section-heading"><div><h2>{board.title}</h2>{board.archived && <Status value="Archived" />}</div>
      <div className="calendar-actions">
        {admin && <><button type="button" className="button secondary" onClick={() => setEditing(board)}>Board settings</button>
          <button type="button" className="button secondary" onClick={() => setEditing(defaultTaskBoard(false))}>New board</button></>}
        {canWrite && !board.archived && !archived && <button type="button" className="button primary" onClick={() => newTask()}><Plus size={16} /> New task</button>}
      </div></header>
    <div className="register-tools task-filters">
      <label>Board<select value={boardKey(board)} onChange={event => chooseBoard(event.target.value)}>
        {boards.map(item => <option key={boardKey(item)} value={boardKey(item)}>{item.title}{item.archived ? ' (archived)' : ''}</option>)}
      </select></label>
      <SearchField value={search} onChange={setSearch} placeholder="Search tasks" />
      <label>Assignee<select value={owner} onChange={event => setOwner(event.target.value)}>
        <option value="">Everyone</option><option value={user.id}>Mine</option><option value="unassigned">Unassigned</option>
        {people.filter(person => person.id !== user.id && person.role !== 'PARTNER').map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      {board.types.length > 0 && <label>Type<select value={type} onChange={event => setType(event.target.value)}><option value="">All types</option>{board.types.map(item => <option key={item}>{item}</option>)}</select></label>}
      {board.tags.length > 0 && <label>Tag<select value={tag} onChange={event => setTag(event.target.value)}><option value="">All tags</option>{board.tags.map(item => <option key={item}>{item}</option>)}</select></label>}
      <button type="button" className="button secondary" aria-pressed={archived} onClick={() => setArchived(value => !value)}>{archived ? 'Active tasks' : 'Archived tasks'}</button>
    </div>
    <div className="task-view-tabs"><Tabs items={['Board', 'List', 'Calendar']} selected={view} onChange={setView} label="Task view" /></div>
    {error && <p className="inline-error booking-note" role="alert">{error}</p>}
    {view === 'Board' && <div className="pipeline task-lanes">
      {stages.map(stage => {
        const matches = tasks.filter(task => taskStage(board, task.data)?.id === stage.id)
        return <section className="pipeline-column" key={stage.id} onDragOver={event => {
          if (!archived && !board.archived && !stage.archived && canWrite) event.preventDefault()
        }} onDrop={event => {
          event.preventDefault()
          const task = tasks.find(item => item.id === event.dataTransfer.getData('text/plain'))
          if (task && !archived && task.data.status !== 'Approval needed') move(task, stage)
        }}>
          <h3 style={{ borderInlineStart: `3px solid ${stage.colour}`, paddingInlineStart: 7 }}>{stage.name}{stage.archived ? ' (archived)' : ''}<span>{matches.length}</span></h3>
          {matches.map(card)}
        </section>
      })}
    </div>}
    {view === 'List' && <div className="task-list">{tasks.length ? tasks.map(card) : <Empty title="No matching tasks" icon={<ClipboardList size={22} />} />}</div>}
    {view === 'Calendar' && <>
      <div className="calendar-actions booking-note"><button type="button" className="icon-button" aria-label="Previous task week" onClick={() => setFocusDay(date => addDays(date, -7))}><ChevronLeft size={17} /></button>
        <button type="button" className="icon-button" aria-label="Next task week" onClick={() => setFocusDay(date => addDays(date, 7))}><ChevronRight size={17} /></button>
        <button type="button" className="button secondary" onClick={() => setFocusDay(defaultDate())}>Today</button>
        <b>{formatDay.format(weekStart)} – {formatDay.format(addDays(weekStart, 6))}</b></div>
      <div className="task-week">{Array.from({ length: 7 }, (_, index) => {
        const date = addDays(weekStart, index)
        const following = addDays(date, 1)
        const day = tasks.filter(task => { const due = new Date(asString(task.data.due)); return due >= date && due < following })
        return <section key={date.toISOString()}><h3><CalendarDays size={15} /> {formatDay.format(date)}</h3>
          {day.map(card)}{canWrite && !board.archived && !archived && <button type="button" className="text-button" onClick={() => newTask(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 9))}>Add task</button>}
        </section>
      })}</div>
    </>}
  </section>
}

function TaskBoardEditor({ board, onClose, onSave }: { board: TaskBoard; onClose: () => void; onSave: (board: TaskBoard) => Promise<void> }) {
  const [draft, setDraft] = useState(board)
  const [types, setTypes] = useState(board.types.join('\n'))
  const [tags, setTags] = useState(board.tags.join('\n'))
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const update = (stage: TaskStage) => setDraft(current => ({ ...current, stages: current.stages.map(item => item.id === stage.id ? stage : item) }))
  const reOrder = (index: number, offset: number) => setDraft(current => {
    const stages = [...current.stages]
    const [item] = stages.splice(index, 1)
    stages.splice(index + offset, 0, item)
    return { ...current, stages }
  })
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true); setProblem('')
    const list = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
    try { await onSave({ ...draft, types: list(types), tags: list(tags) }) }
    catch (error) { setProblem(failed(error)) }
    finally { setBusy(false) }
  }
  return <form className="glass-card task-workspace" onSubmit={submit}>
    <header className="section-tools booking-section-heading"><h2>{board.id || board.defaultBoard ? 'Board settings' : 'New task board'}</h2>
      <button type="button" className="button secondary" disabled={busy} onClick={onClose}>Back to tasks</button></header>
    <fieldset disabled={busy} className="booking-editor">
      <div className="field-grid">
        <label>Board name<input required maxLength={200} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>New tasks start in<select required value={draft.startStage} onChange={event => setDraft({ ...draft, startStage: event.target.value })}>
          {draft.stages.filter(stage => !stage.archived && ['To do', 'In progress'].includes(stage.status)).map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
        </select></label>
        {!draft.defaultBoard && <label className="check-field"><input type="checkbox" checked={draft.archived} onChange={event => setDraft({ ...draft, archived: event.target.checked })} /> Archive this board</label>}
      </div>
      <section className="booking-editor-section"><div className="booking-section-heading"><h3>Stages</h3>
        <button type="button" className="button secondary" disabled={draft.stages.length >= 20} onClick={() => setDraft({ ...draft, stages: [...draft.stages, { id: crypto.randomUUID(), name: '', status: 'In progress', colour: '#597652', archived: false }] })}>Add stage</button></div>
        {draft.stages.map((stage, index) => <div className="task-stage-editor field-grid" key={stage.id}>
          <label>Stage name<input required maxLength={70} value={stage.name} onChange={event => update({ ...stage, name: event.target.value })} /></label>
          <label>Workflow status<select value={stage.status} onChange={event => update({ ...stage, status: event.target.value as TaskStage['status'] })}>
            {taskStates.map(value => <option key={value}>{value}</option>)}</select></label>
          <label>Stage colour<input type="color" value={stage.colour} onChange={event => update({ ...stage, colour: event.target.value })} /></label>
          <div className="calendar-actions">
            <button type="button" className="icon-button" aria-label={`Move stage ${index + 1} up`} disabled={index === 0} onClick={() => reOrder(index, -1)}><ChevronUp size={16} /></button>
            <button type="button" className="icon-button" aria-label={`Move stage ${index + 1} down`} disabled={index + 1 === draft.stages.length} onClick={() => reOrder(index, 1)}><ChevronDown size={16} /></button>
            <button type="button" className="text-button" disabled={stage.id === draft.startStage} onClick={() => update({ ...stage, archived: !stage.archived })}>{stage.archived ? 'Restore stage' : 'Archive stage'}</button>
          </div>
        </div>)}
      </section>
      <div className="field-grid">
        <label>Task types, one per line<textarea value={types} onChange={event => setTypes(event.target.value)} rows={4} /></label>
        <label>Tags, one per line<textarea value={tags} onChange={event => setTags(event.target.value)} rows={4} /></label>
      </div>
      {problem && <p className="inline-error" role="alert">{problem}</p>}
      <button type="submit" className="button primary task-board-save" disabled={busy}>{busy ? 'Saving…' : 'Save board'}</button>
    </fieldset>
  </form>
}
