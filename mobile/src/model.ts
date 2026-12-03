export type Role = 'ADMIN' | 'MANAGER' | 'CALLER' | 'HR' | 'PARTNER'
export type User = {
  id: string
  name: string
  email: string
  role: Role
  company?: string
  branch?: string
  mfaSetupRequired?: boolean
  accessRestrictions?: string[]
}
export type Data = Record<string, string | number | boolean | string[] | null | undefined>
export type Entry = { id: string; type: string; title: string; data: Data; ownerId?: string | null; createdAt: string; updatedAt: string }
export type Save = { id?: string; type: string; title: string; data: Data }
export type Attendance = {
  date: string
  status: string
  workday: string
  expectedStart?: string
  expectedEnd?: string
  checkIn?: string
  checkOut?: string
  requireLocation?: boolean
  requirePhoto?: boolean
}
export type Timeline = { id: string; action: string; detail?: string; createdAt: string }
export type BookingPage = { id: string; name: string; slug: string; enabled: boolean; timeZone: string; days: { enabled: boolean; start: string; end: string }[]; types: { name: string; questions: { label: string }[] }[] }
export type Section = 'Home' | 'Leads' | 'Ask' | 'Tasks' | 'Menu' | 'Appointments' | 'Customers' | 'Reports' | 'Duplicates' | 'Activity' | 'Voice calls' | 'Attendance' | 'Leave' | 'Timesheets' | 'My requests' | 'Approvals' | 'Account' | 'Search' | 'Team calendar'
export type Field = { key: string; label: string; type?: 'email' | 'phone' | 'number' | 'multiline' | 'choice' | 'toggle'; choices?: string[]; required?: boolean }
export type Editor = { title: string; button?: string; fields: Field[]; values?: Data; submit: (values: Data) => Promise<void> }

export const asString = (value: Data[string]) => typeof value === 'string' || typeof value === 'number' ? String(value) : ''
export const list = (value: Data[string]) => Array.isArray(value) ? value : []
export const status = (entry: Entry) => asString(entry.data.status)
export const owned = (entry: Entry, user: User) => (entry.data.employeeId || entry.ownerId || entry.data.ownerId) === user.id
export const active = (entry: Entry) => status(entry) !== 'Archived' && entry.data.archived !== true
export const types = (entries: Entry[], ...names: string[]) => entries.filter(row => names.includes(row.type))
export const matches = (entry: Entry, query: string) => [entry.title, entry.data.email, entry.data.phone, entry.data.message, entry.data.notes]
  .some(value => asString(value).toLowerCase().includes(query.trim().toLowerCase()))
export const initials = (name: string) => name.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '–'
export const errorText = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.'

const workspaceTime = 'Asia/Kolkata'
const parts = new Intl.DateTimeFormat('en-CA', { timeZone: workspaceTime, year: 'numeric', month: '2-digit', day: '2-digit' })
export function dayKey(value: string | Date = new Date()) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = new Date(value)
  if (!Number.isFinite(date.valueOf())) return ''
  const dateParts = parts.formatToParts(date)
  return ['year', 'month', 'day'].map(name => dateParts.find(part => part.type === name)?.value).join('-')
}
export function addDays(day: string, count: number) {
  const date = new Date(day + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + count)
  return dayKey(date)
}
export const weekStart = (day: string) => addDays(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7))
export const days = (start: string, count: number) => Array.from({ length: count }, (_, i) => addDays(start, i))
export const dateText = (value: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) => {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? value + 'T12:00:00Z' : value)
  return Number.isFinite(date.valueOf()) ? new Intl.DateTimeFormat('en-IN', { ...opts, timeZone: workspaceTime }).format(date) : '–'
}
export const timeText = (value?: string) => value ? dateText(value, { hour: 'numeric', minute: '2-digit' }) : '–'
export const rangeText = (start: string, end: string) => start === end ? dateText(start) : dateText(start) + ' – ' + dateText(end)
export const dateTime = (value: string) => {
  const input = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(input)) throw new Error('Enter the date and time as YYYY-MM-DD HH:mm (IST).')
  const parsed = new Date(input.replace(' ', 'T') + ':00+05:30')
  if (!Number.isFinite(parsed.valueOf()) || dayKey(parsed) !== input.slice(0, 10)) throw new Error('Enter a valid date and time.')
  return parsed.toISOString()
}
export const dateTimeInput = (value: Data[string]) => {
  const raw = asString(value)
  const day = dayKey(raw)
  if (!day || raw.length < 16) return raw
  const time = dateText(raw, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return day + ' ' + time
}
export const recordId = (id: string) => '/api/records/' + encodeURIComponent(id)
export const editableHr = (user: User) => user.role === 'ADMIN' || user.role === 'HR'
export const canAccess = (user: User, area: string) => user.role !== 'PARTNER' && (user.role === 'ADMIN' || !user.accessRestrictions?.includes(area))
export const canUse = (user: User, area: string) => canAccess(user, area) && (user.role !== 'HR' || ['hr', 'tasks', 'reports'].includes(area))
export const roleLabels: Record<Role, string> = { ADMIN: 'Admin', MANAGER: 'Manager', CALLER: 'Counsellor', HR: 'Human resources', PARTNER: 'Partner' }

const defaultStages = ['New enquiry', 'Contacted', 'Counselling', 'Qualified', 'Converted', 'Lost']
export function leadStages(entries: Entry[]) {
  const custom = types(entries, 'lead-stage').filter(active).sort((a, b) => Number(a.data.position || 0) - Number(b.data.position || 0)).map(row => row.title)
  const pipelines = types(entries, 'sales-pipeline').filter(row => active(row) && row.data.holds === 'Leads')
  const stages = list(pipelines.find(row => row.data.defaultForNew === true)?.data.stageNames)
  return [...new Set([...(stages.length ? stages : custom.length ? custom : defaultStages), 'Converted', 'Lost'])]
}

const taskStates = ['To do', 'In progress', 'Approval needed', 'Completed', 'Cancelled']
export type Board = { id: string; title: string; start: string; lanes: { id: string; title: string; status: string; archived: boolean }[] }
export function taskBoards(entries: Entry[]): Board[] {
  const configs = types(entries, 'task-board').filter(row => row.data.archivedBoard !== true)
  const result = configs.map(row => {
    const names = list(row.data.stageNames)
    const states = list(row.data.stageStatuses)
    const archived = list(row.data.archivedStages)
    return {
      id: row.data.defaultBoard ? '' : row.id, title: row.title, start: asString(row.data.startStage),
      lanes: list(row.data.stageIds).map((id, i) => ({ id, title: names[i] || id, status: states[i] || 'To do', archived: archived.includes(id) })),
    }
  }).filter(board => board.lanes.some(lane => !lane.archived))
  const defaultBoard = result.find(board => !board.id) || {
    id: '', title: 'Team tasks', start: 'todo',
    lanes: taskStates.map((state, i) => ({ id: ['todo', 'doing', 'review', 'done', 'cancelled'][i], title: state, status: state, archived: false })),
  }
  return [defaultBoard, ...result.filter(board => board.id).sort((a, b) => a.title.localeCompare(b.title))]
}
export const laneFor = (board: Board, entry: Entry) => board.lanes.find(lane => lane.id === entry.data.taskLane && lane.status === status(entry))
  || board.lanes.find(lane => lane.status === status(entry) && !lane.archived) || board.lanes.find(lane => lane.id === board.start)

export function duplicateGroups(leads: Entry[]) {
  const groups = new Map<string, Entry[]>()
  for (const lead of leads) {
    const email = asString(lead.data.email).trim().toLowerCase()
    const phone = asString(lead.data.phone).replace(/\D/g, '')
    for (const value of [email, phone]) {
      if (!value) continue
      groups.set(value, [...groups.get(value) || [], lead])
    }
  }
  return [...groups].filter(([, group]) => group.length > 1)
}
