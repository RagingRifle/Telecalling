
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { io } from 'socket.io-client'
import { ArrowRight, AudioLines, Bell, Check, ChevronDown, ChevronsUpDown, Command, LockKeyhole, LogOut, Menu, PanelLeft, Plus, Search, Settings2, Sparkles, X } from 'lucide-react'
import { ApiError, allRecords, base, request, saveRecord } from './api'
import type { SaveInput } from './api'
import { Dashboard } from './Dashboard'
import { demoRecords, demoTeam, demoUser } from './demo'
import { RecordEditor, RegisterView } from './Register'
import { Avatar, Brand, Dialog, Empty, SearchField, Tabs } from './ui'
import { conversationLabels, groups, leadRegister, navigation, registerByType, registers, roleLabels, visiblePage } from './workspace'
import type { Data, Entry, Register, User } from './workspace'
import { Documents, PublicDocuments } from './Documents'
import { Admin, AgentWorkspace, AutomationWorkspace, Inbox, PartnerPortal, Security, Voice } from './Operations'
import { Reports } from './Reports'
import { AiTools } from './AiTools'
import { PublicWebsite, WebsiteSettings } from './Website'
import { CompanyLogin, CompanySignInCallback } from './CompanySignIn'
import { MailboxCallback } from './MailboxConnection'
import { MetaChannelCallback } from './MetaChannelConnection'
import { LeadPortalSettings, PublicLeadPortal } from './LeadPortal'
import { SettingsFinder } from './SettingsFinder'
import { BillingProfile } from './BillingProfile'
import { ActivateAccount, PartnerCommissions, PartnerInvitationTemplate, SubpartnerInvitations } from './PartnerInvitations'
import { AgentActivity } from './AgentActivity'
import { AttendanceCorrections, AttendancePolicySettings } from './AttendanceWorkspace'
import { WorkspaceSettings } from './WorkspaceSettings'
import type { IntegrationCategory } from './ProviderSettings'
import { DemoCall } from './DemoCall'
import { AppointmentCalendar, GoogleCalendarCallback } from './Calendar'
import { PublicBooking, PublicBookingManagement } from './PublicBooking'
import { TaskWorkspace } from './TaskWorkspace'
import { boardKey, type TaskBoard } from './taskBoards'
import './App.css'

const ReportBuilder = lazy(() => import('./ReportBuilder').then(module => ({ default: module.ReportBuilder })))
const ReportDashboards = lazy(() => import('./ReportDashboards').then(module => ({ default: module.ReportDashboards })))
const Forecast = lazy(() => import('./Forecast').then(module => ({ default: module.Forecast })))
const BookingSettings = lazy(() => import('./BookingSettings').then(module => ({ default: module.BookingSettings })))
const EmailSequences = lazy(() => import('./EmailSequences').then(module => ({ default: module.EmailSequences })))
const ProviderSettings = lazy(() => import('./ProviderSettings').then(module => ({ default: module.ProviderSettings })))
const Customers = lazy(() => import('./Customers').then(module => ({ default: module.Customers })))
const LeadLists = lazy(() => import('./LeadLists').then(module => ({ default: module.LeadLists })))

const descriptions: Record<string, string> = {
  leads: 'Track enquiries from first contact through to qualification.',
  students: 'Review student profiles, study preferences, and follow-up dates.',
  applications: 'Follow each university application from preparation to decision.',
  documents: 'Verify documents, review versions, and manage secure share links.',
  voice: 'Queue calls, read transcripts, and review outcomes.',
  inbox: 'Read and send workspace email.',
  chat: 'Manage conversations across your connected messaging channels.',
  appointments: 'Schedule counselling sessions, interviews, and follow-ups.',
  tasks: 'Assign follow-ups, track deadlines, and review approvals.',
  automations: 'Set rules that act on leads, calls, and deadlines.',
  ai: 'Configure agents and manage the knowledge they use.',
  catalogue: 'Manage university records, destinations, and programmes.',
  visa: 'Track visa requirements, appointments, and decisions.',
  finance: 'Review invoices, payments, and expenses.',
  partners: 'Manage partner accounts, student assignments, and commissions.',
  reports: 'Review admissions, payments, and team performance.',
  hr: 'Manage attendance, leave, and employee records.',
  users: 'Add team members and manage workspace access.',
  settings: 'Manage your account, security, and integrations.',
}
const specialTabs: Record<string, string[]> = { leads: ['All leads', 'Follow-ups', 'Customers', 'Opportunities', 'Lists'], ai: ['Agents', 'Knowledge', 'Assistant', 'Activity', 'Settings'], voice: ['Calls', 'Queue', 'Agent'], chat: ['Conversations', 'Broadcasts', 'Templates', 'Automated replies'], appointments: ['Calendar', 'Appointments', 'Booking pages'], reports: ['Overview', 'Dashboards', 'Report builder', 'Forecast', 'Schedules'], users: ['Team', 'Branches', 'Departments', 'Audit log', 'Login history'], settings: ['Account', 'Security', 'Notifications', 'Business profile', 'Pipelines', 'Lead stages', 'Lead fields', 'Lead tags', 'Lead routing', 'Customer portal', 'Billing documents', 'Work week', 'Integrations', 'Website'], documents: ['Vault', 'Checklists', 'Shared links'] }
const chatChannels = ['whatsapp', 'messenger', 'instagram', 'sms', 'website', 'internal'] as const
const emptyEntries: Entry[] = []
const emptyTeam: User[] = []
const inputType = (page: string) => page === 'hr' || page === 'users' || page === 'finance' || page === 'partners'
const defaultPage = (user: User) => user.role === 'PARTNER' ? (visiblePage('partners', user.role, user.accessRestrictions) ? 'partners' : 'settings') : user.role === 'HR' && visiblePage('hr', user.role, user.accessRestrictions) ? 'hr' : 'dashboard'
const fromHash = () => {
  const page = window.location.hash.slice(1).split('/')[0] || ''
  return page === 'email' ? 'inbox' : page
}
const dashboardFromHash = () => /^#reports\/dashboards\/([a-zA-Z0-9-]{1,80})$/.exec(window.location.hash)?.[1] || ''

function SignIn({ onLogin, onDemo, notice }: { onLogin: (token: string) => void; onDemo: () => void; notice?: string }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [twoFactor, setTwoFactor] = useState(false)
  const [companyLogin, setCompanyLogin] = useState(false)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setError(''); setBusy(true)
    try { onLogin((await request<{ token: string }>('/auth/login', '', { method: 'POST', body: JSON.stringify({ email: form.get('email'), password: form.get('password'), code: form.get('code') || undefined }) })).token) }
    catch (cause) { if (cause instanceof ApiError && cause.message === 'Enter your authenticator code') setTwoFactor(true); setError(cause instanceof ApiError ? cause.message : 'Could not reach the CRM API. Check that the local services are running.') }
    finally { setBusy(false) }
  }
  return <main className="login-layout"><div className="login-main"><Brand /><div className="login-panel"><span className="section-icon lemon"><LockKeyhole size={22} /></span><h1>Welcome to CRM.</h1><p>Sign in to your admissions workspace.</p>{companyLogin ? <CompanyLogin /> : <form onSubmit={submit}><label>Work email<input name="email" type="email" placeholder="you@company.com" autoComplete="username" required /></label><label>Password<input name="password" type="password" placeholder="Enter your password" autoComplete="current-password" required /></label>{twoFactor && <label>Authenticator code<input name="code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>}{(error || notice) && <p role="alert" className="inline-error">{error || notice}</p>}<button className="button primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={17} /></button></form>}<button type="button" className="text-button" disabled={busy} onClick={() => { setCompanyLogin(!companyLogin); setError('') }}>{companyLogin ? 'Use email and password' : 'Company sign-in'}</button><button className="button secondary demo-button" onClick={onDemo}>Explore demo workspace</button></div><span className="login-footer">CRM · Admissions workspace</span></div><div className="login-art" aria-hidden="true"><div className="art-grid" /><div className="art-orb orb-one" /><div className="art-orb orb-two" /><div className="art-orb orb-three" /><div className="art-center"><div className="art-mark"><span /><span /><span /><span /></div></div><div className="art-caption"><AudioLines size={20} /><span>Admissions, from first enquiry to enrolment.</span></div></div></main>
}

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem('folio-session') || localStorage.getItem('crm-token') || '')
  const [demo, setDemo] = useState(() => new URLSearchParams(window.location.search).get('demo') === '1')
  const [notice, setNotice] = useState('')
  const companyCallback = window.location.pathname === '/company-sign-in/callback'
  const calendarCallback = window.location.pathname === '/google-calendar/callback'
  const mailbox = window.location.pathname === '/email-connect/gmail' ? 'gmail' : window.location.pathname === '/email-connect/outlook' ? 'outlook' : undefined
  const metaChannel = window.location.pathname === '/connect/facebook' ? 'facebook' : window.location.pathname === '/connect/instagram' ? 'instagram' : undefined
  const partnerActivation = window.location.pathname === '/activate-partner'
  const activation = partnerActivation || window.location.pathname === '/activate-account'
  const publicPage = window.location.pathname === '/customer-portal' || /^\/(share|website|booking|booking-manage)\//.test(window.location.pathname)
  const user = useQuery({ queryKey: ['user', token], queryFn: () => request<User>('/auth/me', token), enabled: !!token && !demo && !companyCallback && !calendarCallback && !mailbox && !metaChannel && !activation && !publicPage })
  const login = (value: string) => { sessionStorage.setItem('folio-session', value); setToken(value); setNotice('') }
  const logout = () => {
    sessionStorage.removeItem('folio-session'); localStorage.removeItem('crm-token'); localStorage.removeItem('marro-token')
    setToken(''); setDemo(false); setNotice(''); history.replaceState(null, '', window.location.pathname)
  }
  if (companyCallback) return <CompanySignInCallback token={token} />
  if (calendarCallback) return <GoogleCalendarCallback token={token} />
  if (mailbox) return <MailboxCallback token={token} provider={mailbox} />
  if (metaChannel) return <MetaChannelCallback token={token} provider={metaChannel} />
  if (activation) return <ActivateAccount partner={partnerActivation} />
  if (window.location.pathname.startsWith('/website/')) return <PublicWebsite site={window.location.pathname.split('/')[2] || ''} />
  if (window.location.pathname.startsWith('/booking-manage/')) return <PublicBookingManagement id={window.location.pathname.split('/')[2] || ''} />
  if (window.location.pathname === '/customer-portal') return <PublicLeadPortal />
  if (window.location.pathname.startsWith('/booking/')) {
    const [, , id = '', slug = ''] = window.location.pathname.split('/')
    return <PublicBooking id={id} slug={slug} />
  }
  if (window.location.pathname.startsWith('/share/')) return <PublicDocuments token={window.location.pathname.split('/')[2] || ''} />
  if (demo) return <Workspace key="demo" user={demoUser} token="" demo onLogout={() => { setDemo(false); history.replaceState(null, '', window.location.pathname) }} />
  if (token && user.data?.mfaSetupRequired) return <main className="public-page">
    <div className="reports-layout">
      <header className="glass-card settings-card"><Brand /><h1>Set up your authenticator</h1><p>Your workspace requires two-factor authentication.</p>
        <button className="button secondary" type="button" onClick={logout}>Sign out</button>
      </header>
      <Security token={token} user={user.data} onSessionChange={login} />
    </div>
  </main>
  if (token && user.data) return <Workspace key={user.data.id} user={user.data} token={token} demo={false} onLogout={logout} onSessionChange={login} />
  if (token && user.isLoading) return <main className="loading-screen"><Brand /><p>Opening your workspace…</p></main>
  return <SignIn onLogin={login} onDemo={() => { history.replaceState(null, '', `${location.pathname}?demo=1${location.hash}`); setDemo(true) }} notice={notice || (token && user.isError ? 'Your workspace session could not be restored. Sign in again.' : undefined)} />
}

function Workspace({ user, token, demo, onLogout, onSessionChange }: { user: User; token: string; demo: boolean; onLogout: () => void; onSessionChange?: (value: string) => void }) {
  const cache = useQueryClient()
  const [page, setPage] = useState(() => navigation.some(item => item.id === fromHash()) && visiblePage(fromHash(), user.role, user.accessRestrictions) ? fromHash() : defaultPage(user))
  const requestedIntegration = fromHash() === 'settings' ? new URLSearchParams(window.location.search).get('integration') : null
  const [dashboardId, setDashboardId] = useState(dashboardFromHash)
  const requestedSecurity = fromHash() === 'settings' && new URLSearchParams(window.location.search).get('account') === 'security'
  const [tab, setTab] = useState(requestedSecurity ? 'Security' : ['calendar', 'email', 'messaging', 'connect'].includes(requestedIntegration || '') ? 'Integrations' : dashboardFromHash() ? 'Dashboards' : '')
  const [chatChannel, setChatChannel] = useState<(typeof chatChannels)[number]>('whatsapp')
  const [integrationCategory, setIntegrationCategory] = useState<IntegrationCategory>(requestedIntegration === 'calendar' ? 'Calendar' : requestedIntegration === 'email' ? 'Email' : requestedIntegration === 'messaging' ? 'Messaging' : 'Connect')
  const [mobileNav, setMobileNav] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [account, showAccount] = useState(false)
  const [search, setSearch] = useState(false)
  const [query, setQuery] = useState('')
  const [notifications, setNotifications] = useState(false)
  const [assistant, setAssistant] = useState(false)
  const [editor, setEditor] = useState<{ definition: Register; id?: string; defaults?: Data }>()
  const [documentStudent, setDocumentStudent] = useState('')
  const [toast, setToast] = useState('')
  const toastTimeout = useRef<number | undefined>(undefined)
  const [local, setLocal] = useState(demoRecords)
  const dataKey = ['records', token]
  const data = useQuery({ queryKey: dataKey, queryFn: ({ signal }) => allRecords(token, signal), enabled: !demo && user.role !== 'PARTNER', refetchInterval: 35_000 })
  const directory = useQuery({ queryKey: ['directory', token], queryFn: () => request<User[]>('/api/directory', token), enabled: !demo && user.role !== 'PARTNER' })
  const entries = demo ? local : data.data ?? emptyEntries
  const leads = useMemo(() => leadRegister(entries), [entries])
  const people = demo ? demoTeam : directory.data ?? emptyTeam
  const definition = navigation.find(item => item.id === page) ?? navigation[0]
  const Icon = definition.icon
  const isStaffCaller = ['ADMIN', 'MANAGER', 'CALLER'].includes(user.role)
  const notify = (message: string) => { setToast(message); window.clearTimeout(toastTimeout.current); toastTimeout.current = window.setTimeout(() => setToast(''), 3500) }
  const go = (next: string) => {
    if (!visiblePage(next, user.role, user.accessRestrictions)) return
    setPage(next); setTab(''); setDashboardId(''); setDocumentStudent(''); setMobileNav(false); showAccount(false)
    if (location.hash !== `#${next}`) history.pushState(null, '', `#${next}`)
  }
  useEffect(() => {
    const navigate = () => {
      const next = fromHash()
      const shared = dashboardFromHash()
      setPage(navigation.some(item => item.id === next) && visiblePage(next, user.role, user.accessRestrictions) ? next : defaultPage(user))
      setDashboardId(shared); setTab(shared ? 'Dashboards' : ''); setDocumentStudent('')
    }
    const shortcuts = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSearch(open => !open) } }
    window.addEventListener('popstate', navigate); window.addEventListener('hashchange', navigate); window.addEventListener('keydown', shortcuts)
    return () => { window.removeEventListener('popstate', navigate); window.removeEventListener('hashchange', navigate); window.removeEventListener('keydown', shortcuts); window.clearTimeout(toastTimeout.current) }
  }, [user])
  useEffect(() => {
    if (demo || !token || user.role === 'PARTNER') return
    const socket = io(base, { auth: { token }, reconnectionAttempts: 3 })
    socket.on('workspace:updated', () => {
      void cache.invalidateQueries({ queryKey: ['records', token] })
      void cache.invalidateQueries({ queryKey: ['vault', token] })
      void cache.invalidateQueries({ queryKey: ['lead-portal-link', token] })
    })
    socket.on('workspace:security', () => { void cache.invalidateQueries({ queryKey: ['user', token] }) })
    return () => { socket.disconnect() }
  }, [cache, demo, token, user.role])
  const save = async (input: SaveInput) => {
    const clearPriorDefaults = (rows: Entry[], saved: Entry) => saved.type === 'sales-pipeline' && saved.data.defaultForNew === true
      ? rows.map(row => row.id !== saved.id && row.type === saved.type && row.data.holds === saved.data.holds && row.data.defaultForNew === true
        ? { ...row, data: { ...row.data, defaultForNew: false } } : row)
      : rows
    if (demo) {
      const now = new Date().toISOString()
      const old = entries.find(entry => entry.id === input.id)
      if (input.type === 'student' && entries.some(entry => entry.id !== input.id && entry.type === 'student' && (input.data.email ? entry.data.email === input.data.email : input.data.phone && entry.data.phone === input.data.phone))) throw new Error('A student with this contact already exists')
      if (input.type === 'lead-stage' && !old && [...registers.leads[0].states, ...entries.filter(entry => entry.type === 'lead-stage').map(entry => entry.title)].some(stage => stage.toLowerCase() === input.title.toLowerCase())) throw new Error('A lead stage already uses this name')
      const values = { ...old?.data, ...input.data }
      if (['lead-list', 'report-board', 'report-dashboard'].includes(input.type)) values.ownerId = user.id
      if (input.type === 'appointments') {
        if (values.endsAt && new Date(String(values.endsAt)) <= new Date(String(values.due))) throw new Error('The appointment must end after it starts')
        values.googleCalendarStatus = values.googleCalendar === true && values.status !== 'Cancelled' ? 'Demo calendar sync' : ''
      }
      const record = { id: input.id || crypto.randomUUID(), title: input.title, type: input.type, data: values, createdAt: old?.createdAt || now, updatedAt: now }
      setLocal(current => clearPriorDefaults(old ? current.map(entry => entry.id === record.id ? record : entry) : [record, ...current], record)); notify('Saved in the demo'); return record
    }
    const record = await saveRecord(input, token)
    cache.setQueryData<Entry[]>(dataKey, current => [record, ...clearPriorDefaults((current || []).filter(entry => entry.id !== record.id), record)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    notify(record.data.googleCalendarStatus === 'Sync needed' ? 'Appointment saved. Google sync needs attention.' : 'Saved'); return record
  }
  const convert = async (id: string) => {
    if (demo) {
      const lead = entries.find(entry => entry.id === id)
      if (!lead || !lead.data.email && !lead.data.phone) throw new Error('Add an email address or phone number to the lead first')
      const student = await save({ title: lead.title, type: 'student', data: { ...lead.data, leadId: id, stage: 'Counselling', status: 'Counselling' } })
      setLocal(items => items.map(entry => entry.id === id ? { ...entry, data: { ...entry.data, status: 'Converted', studentId: student.id } } : entry))
    } else { await request(`/api/records/${id}/convert`, token, { method: 'POST' }); await cache.invalidateQueries({ queryKey: dataKey }) }
    notify('Lead converted to student')
  }
  const queue = async (id: string) => {
    if (demo) {
      if (entries.some(entry => entry.type === 'call-job' && entry.data.leadId === id && entry.data.status === 'Queued')) throw new Error('This lead already has a queued call')
      await save({ title: entries.find(entry => entry.id === id)?.title || 'Call', type: 'call-job', data: { status: 'Queued', leadId: id } })
    } else { await request(`/api/voice/queue/${id}`, token, { method: 'POST' }); await cache.invalidateQueries({ queryKey: dataKey }) }
    notify('Call queued')
  }
  const open = (entry: Entry) => { const register = entry.type === 'leads' ? leads : registerByType[entry.type]; if (register) setEditor({ definition: register, id: entry.id }) }
  const add = (register: Register) => setEditor({ definition: register })
  const canWrite = (register: Register) => register.type !== 'automation-run' && (!registers.users.includes(register) && !['lead-stage', 'lead-field', 'lead-tag', 'lead-routing', 'sales-pipeline'].includes(register.type) || user.role === 'ADMIN') && (user.role === 'ADMIN' || user.role === 'MANAGER' && !registers.hr.includes(register) || user.role === 'HR' && (registers.hr.includes(register) || register.type === 'tasks-workflows') || user.role === 'CALLER' && ['leads', 'student', 'applications', 'visa-tracker', 'appointments', 'tasks-workflows', 'contact', 'company', 'opportunity'].includes(register.type))
  const tabs = specialTabs[page]?.filter(item => (!['Audit log', 'Login history'].includes(item) || ['ADMIN', 'HR'].includes(user.role)) && (!['Pipelines', 'Lead stages', 'Lead fields', 'Lead tags', 'Lead routing', 'Customer portal', 'Business profile', 'Billing documents', 'Work week', 'Integrations', 'Website'].includes(item) || user.role === 'ADMIN') && (item !== 'Notifications' || user.role !== 'PARTNER') && (item !== 'Schedules' || ['ADMIN', 'MANAGER'].includes(user.role)) && (item !== 'Forecast' || user.role !== 'HR' && visiblePage('leads', user.role, user.accessRestrictions))) || ((registers[page]?.length || 0) > 1 ? registers[page].map(item => item.label) : [])
  if (page === 'hr') tabs.push('Corrections')
  if (page === 'partners' && user.role === 'ADMIN') tabs.push('Invitation email')
  if (page === 'partners' && user.role === 'PARTNER') tabs.splice(0, tabs.length, 'Assignments', 'Commissions', 'Sub-partners')
  if (page === 'chat' && ['ADMIN', 'MANAGER'].includes(user.role)) tabs.push('Email sequences')
  if (demo && page === 'voice') tabs.push('Simulate call')
  const activeTab = tabs.includes(tab) ? tab : tabs[0]
  const selectedRegister = page === 'leads' ? activeTab === 'Opportunities' ? registers.opportunities[0] : leads
    : registers[page]?.find(item => item.label === activeTab) || (!tabs.length ? registers[page]?.[0] : undefined)
  const attention = entries.filter(entry => entry.type === 'notification')
  const allResults = query.trim().toLowerCase()
  const foundPages = navigation.filter(item => visiblePage(item.id, user.role, user.accessRestrictions) && item.label.toLowerCase().includes(allResults)).slice(0, 5)
  const foundRecords = allResults ? entries.filter(item => registerByType[item.type] && (!['lead-stage', 'lead-field', 'lead-tag', 'lead-routing', 'sales-pipeline'].includes(item.type) || user.role === 'ADMIN') && [item.title, item.data.email, item.data.phone].some(value => String(value ?? '').toLowerCase().includes(allResults))).slice(0, 7) : []
  const refresh = () => cache.invalidateQueries({ queryKey: dataKey })
  const openIntegrations = (category: IntegrationCategory) => { setIntegrationCategory(category); go('settings'); setTab('Integrations') }
  const openStudentDocuments = (studentId: string) => {
    go('documents')
    setDocumentStudent(studentId)
    setEditor(undefined)
  }
  const scheduleLeadFollowUp = (lead: Entry) => {
    const task = registers.tasks[0]
    const definition = {
      ...task, singular: 'follow-up', title: 'Follow-up title',
      fields: task.fields.map(field => ['due', 'leadId'].includes(field.key) ? { ...field, required: true } : field),
    }
    setEditor({ definition, defaults: {
      leadId: lead.id, ownerId: lead.ownerId || lead.data.ownerId, due: lead.data.due, remind: true, followUpChannel: 'Call',
    } })
  }
  const bookForContact = (contact: Entry) => {
    setEditor({ definition: registers.appointments[0], defaults: {
      [contact.type === 'leads' ? 'leadId' : 'studentId']: contact.id,
      ownerId: contact.ownerId || contact.data.ownerId,
    } })
  }
  const addBoardTask = (board: TaskBoard, due?: Date) => {
    const stage = board.stages.find(item => item.id === board.startStage)
    setEditor({ definition: registers.tasks[0], defaults: { boardId: boardKey(board), taskLane: stage?.id, status: stage?.status, due: due?.toISOString() } })
  }
  const linkLead = (lead: Entry) => {
    const existing = entries.find(row => row.type === 'contact' && row.data.leadId === lead.id)
    if (existing) { open(existing); return }
    setEditor({ definition: registers.customers[0], defaults: {
      title: lead.title, leadId: lead.id, email: lead.data.email, phone: lead.data.phone, ownerId: lead.ownerId || lead.data.ownerId,
    } })
  }
  const createOpportunity = (entry: Entry) => {
    const contact = entry.type === 'contact' ? entry : entries.find(row => row.type === 'contact' && row.data.leadId === entry.id)
    setEditor({ definition: registers.opportunities[0], defaults: {
      title: entry.title, contactId: contact?.id, leadId: entry.type === 'leads' ? entry.id : contact?.data.leadId,
      companyId: entry.type === 'company' ? entry.id : contact?.data.companyId, ownerId: entry.ownerId || entry.data.ownerId,
      amount: entry.data.forecastAmount, currency: entry.data.forecastCurrency, expectedClose: entry.data.forecastDate,
    } })
  }
  const messageSettings = user.role === 'ADMIN' ? () => openIntegrations('Messaging') : undefined
  let content: ReactNode
  if (page === 'dashboard') content = <Dashboard entries={entries} user={user} onPage={go} onAddLead={() => add(leads)} onOpen={open} canAddLead={isStaffCaller} />
  else if (page === 'leads' && activeTab === 'Customers') content = <Customers entries={entries} people={people} token={token} onOpen={open} onAdd={type => add(registerByType[type])} onSave={save} onLink={linkLead} canWrite={canWrite(registers.customers[0])} />
  else if (page === 'leads' && activeTab === 'Lists') content = <LeadLists register={leads} entries={entries} people={people} user={user} token={token} onOpen={open} onSave={save}
    onAdd={pipelineId => setEditor({ definition: leads, defaults: pipelineId === undefined ? undefined : { pipelineId } })} />
  else if (user.role === 'PARTNER' && page === 'partners') content = activeTab === 'Commissions' ? <PartnerCommissions token={token} />
    : activeTab === 'Sub-partners' ? <SubpartnerInvitations token={token} /> : <PartnerPortal token={token} />
  else if (page === 'partners' && activeTab === 'Invitation email') content = <PartnerInvitationTemplate token={token} />
  else if (page === 'documents') content = <Documents key={documentStudent} tab={activeTab} token={token} entries={entries} user={user} onNotice={notify} initialStudent={documentStudent} />
  else if (page === 'ai' && activeTab === 'Assistant') content = <AiTools entries={entries} token={token} />
  else if (page === 'ai' && activeTab === 'Activity') content = <AgentActivity token={token} entries={entries} />
  else if (page === 'ai' && activeTab !== 'Knowledge') content = <AgentWorkspace tab={activeTab} entries={entries} token={token} onAdd={defaults => setEditor({ definition: registers.ai[0], defaults })} onOpen={open} onSave={save} canWrite={canWrite(registers.ai[0])} />
  else if (demo && page === 'voice' && activeTab === 'Simulate call') content = <DemoCall entries={entries} />
  else if (page === 'voice') content = <Voice tab={activeTab} entries={entries} token={token} onQueue={queue} onRefresh={refresh} onNotice={notify} onPage={go} onSimulate={demo ? () => setTab('Simulate call') : undefined} />
  else if (page === 'inbox') content = <Inbox key="email" entries={entries} token={token} channel="email" onRefresh={refresh} onSave={save} onNotice={notify} onSettings={messageSettings} />
  else if (page === 'chat' && activeTab === 'Email sequences') content = <EmailSequences token={token} entries={entries} onSettings={user.role === 'ADMIN' ? () => openIntegrations('Email') : undefined} />
  else if (page === 'chat' && activeTab === 'Conversations') content = <>
    <Tabs items={chatChannels.map(channel => conversationLabels[channel])} selected={conversationLabels[chatChannel]} onChange={label => {
      const selected = chatChannels.find(channel => conversationLabels[channel] === label)
      if (selected) setChatChannel(selected)
    }} label="Chat channels" />
    <Inbox key={chatChannel} entries={entries} token={token} channel={chatChannel} onRefresh={refresh} onSave={save} onNotice={notify} onSettings={messageSettings} />
  </>
  else if (page === 'settings' && activeTab === 'Integrations') content = <ProviderSettings key={integrationCategory} token={token} onNotice={notify} initialCategory={integrationCategory} onWebsite={() => setTab('Website')} />
  else if (page === 'settings' && activeTab === 'Website') content = <WebsiteSettings token={token} people={people} onNotice={notify} />
  else if (page === 'settings' && activeTab === 'Customer portal') content = <LeadPortalSettings token={token} entries={entries} />
  else if (page === 'settings' && activeTab === 'Billing documents') content = <BillingProfile token={token} notice={notify} />
  else if (page === 'settings' && activeTab === 'Work week') content = <AttendancePolicySettings token={token} entries={entries} />
  else if (page === 'settings' && (activeTab === 'Business profile' || activeTab === 'Notifications')) content = <WorkspaceSettings key={activeTab} tab={activeTab} token={token} />
  else if (page === 'hr' && activeTab === 'Corrections') content = <AttendanceCorrections token={token} />
  else if ((page === 'users' || page === 'settings') && !selectedRegister) content = <Admin tab={activeTab} token={token} user={user} people={people} entries={entries} onNotice={notify} onSessionChange={onSessionChange} />
  else if (page === 'reports' && activeTab === 'Overview') content = <Reports entries={entries} people={people} user={user} token={token} onSave={save} />
  else if (page === 'reports' && activeTab === 'Report builder') content = <ReportBuilder entries={entries} people={people} user={user} onSave={save} />
  else if (page === 'reports' && activeTab === 'Dashboards') content = <ReportDashboards key={dashboardId} selectedId={dashboardId} demo={demo} entries={entries} people={people} user={user} onSave={save} />
  else if (page === 'reports' && activeTab === 'Forecast') content = <Forecast entries={entries} people={people} user={user} token={token} />
  else if (page === 'appointments' && activeTab === 'Calendar') content = <AppointmentCalendar entries={entries} people={people} user={user} onOpen={open}
    onAdd={canWrite(registers.appointments[0]) ? start => setEditor({ definition: registers.appointments[0], ...(start ? { defaults: { due: start.toISOString() } } : {}) }) : undefined}
    onSettings={() => setTab('Booking pages')} onGoogle={user.role === 'ADMIN' ? () => openIntegrations('Calendar') : undefined} />
  else if (page === 'appointments' && activeTab === 'Booking pages') content = <BookingSettings token={token} user={user} people={people} onNotice={notify} onGoogle={user.role === 'ADMIN' ? () => openIntegrations('Calendar') : undefined} />
  else if (page === 'tasks') content = <TaskWorkspace entries={entries} people={people} user={user} canWrite={canWrite(registers.tasks[0])} onOpen={open} onAdd={addBoardTask} onSave={save} />
  else if (page === 'automations' && activeTab !== 'Runs') content = <AutomationWorkspace entries={entries} people={people} onOpen={open} onAdd={() => add(registers.automations[0])} onSave={save} canWrite={canWrite(registers.automations[0])} onConnections={user.role === 'ADMIN' ? () => openIntegrations('Automations') : undefined} />
  else if (selectedRegister) content = <RegisterView key={`${selectedRegister.type}:${activeTab}`} register={selectedRegister} entries={entries} people={people} onOpen={open}
    onAdd={pipelineId => setEditor({ definition: selectedRegister, defaults: pipelineId === undefined ? undefined : { pipelineId } })} onSave={save} token={token} canWrite={canWrite(selectedRegister)}
    onLeadSources={activeTab === 'All leads' && user.role === 'ADMIN' ? () => openIntegrations('Lead sources') : undefined} initialView={page === 'leads' && activeTab === 'Follow-ups' ? { followUp: 'scheduled', columns: ['phone', 'source', 'ownerId', 'due'] } : undefined} />
  const visibleGroups = groups.map(group => ({ ...group, items: group.items.filter(item => visiblePage(item.id, user.role, user.accessRestrictions)) }))
  return <div className={`shell ${collapsed ? 'shell-collapsed' : ''}`}>
    {mobileNav && <button className="mobile-shade" onClick={() => setMobileNav(false)} aria-label="Close navigation" />}
    <aside className={`sidebar ${mobileNav ? 'mobile-open' : ''}`}>
      <div className="sidebar-brand"><button className="brand-home" onClick={() => go(defaultPage(user))} aria-label="CRM home"><Brand /></button><button className="icon-button sidebar-collapse" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(value => !value)}><PanelLeft size={17} /></button><button className="icon-button mobile-close" aria-label="Close sidebar" onClick={() => setMobileNav(false)}><X size={18} /></button></div>
      <div className="workspace-identity"><span className="workspace-symbol"><Command size={17} /></span><span><b>{user.company || 'Admissions workspace'}</b><small>{demo ? 'Demo workspace' : 'Admissions CRM'}</small></span></div>
      <nav aria-label="Workspace navigation">{visibleGroups.map(group => group.items.length ? <div className="nav-group" key={group.label}><h2>{group.label}</h2>{group.items.map(({ id, icon: NavIcon, label }) => <button type="button" key={id} aria-current={page === id ? 'page' : undefined} title={collapsed ? label : undefined} className={`nav-item ${page === id ? 'active' : ''}`} onClick={() => go(id)}><NavIcon size={17} strokeWidth={1.75} /><span>{label}</span>{(id === 'inbox' || id === 'chat') && entries.some(entry => entry.type === 'communications' && entry.data.direction === 'inbound' && (id === 'inbox' ? entry.data.channel === 'email' : chatChannels.some(channel => entry.data.channel === channel))) && <i className="nav-unread" />}</button>)}</div> : null)}</nav>
      <div className="sidebar-foot"><button className={`nav-item ${page === 'settings' ? 'active' : ''}`} onClick={() => go('settings')} title={collapsed ? 'Settings' : undefined}><Settings2 size={17} /><span>Settings</span></button><div className="account-wrap">{account && <div className="account-menu glass-card"><div><b>{user.name}</b><small>{user.email}</small></div><button onClick={() => go('settings')}><Settings2 size={16} /> Account settings</button><button onClick={onLogout}><LogOut size={16} />{demo ? 'Exit demo' : 'Sign out'}</button></div>}<button className="account" onClick={() => showAccount(open => !open)} aria-expanded={account} aria-label="Account menu"><Avatar name={user.name} tint={1} /><span><b>{user.name}</b><small>{roleLabels[user.role]}</small></span><ChevronsUpDown size={15} /></button></div></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="top-context"><button className="icon-button mobile-menu" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={20} /></button>{collapsed && <button className="icon-button desktop-expand" onClick={() => setCollapsed(false)} aria-label="Expand sidebar"><PanelLeft size={17} /></button>}<span className="breadcrumb"><span>Workspace</span><ChevronDown size={13} /><b><Icon size={16} />{definition.label}</b></span></div><div className="top-actions"><button className="top-search" aria-label="Search workspace" onClick={() => { setQuery(''); setSearch(true) }}><Search size={17} /><span>Search workspace</span></button>{visiblePage('ai', user.role, user.accessRestrictions) && <button className="icon-button" type="button" onClick={() => setAssistant(true)} aria-label="Ask the AI assistant" title="Ask the AI assistant"><Sparkles size={18} /></button>}<button className="icon-button bell" onClick={() => setNotifications(true)} aria-label="Notifications"><Bell size={18} />{attention.length > 0 && <i />}</button>{isStaffCaller && <button className="button primary top-add" onClick={() => add(leads)}><Plus size={17} /> <span>Add lead</span></button>}</div></header>
      <div className={`content ${inputType(page) ? 'content-register' : ['inbox', 'chat', 'voice'].includes(page) ? 'communication-content' : ''}`}>
        {page !== 'dashboard' && <div className="page-title"><span className="section-icon lemon"><Icon size={22} strokeWidth={1.7} /></span><div><h1>{definition.label}<span>.</span></h1><p className="subtitle">{descriptions[page]}</p></div></div>}
        {page === 'settings' && <SettingsFinder tabs={tabs} onSelect={(next, category) => {
          if (category) setIntegrationCategory(category)
          setTab(next)
        }} />}
        {tabs.length > 0 && <Tabs items={tabs} selected={activeTab} onChange={setTab} />}
        {!demo && data.isError && <div className="notice" role="alert">Could not load workspace records. <button className="text-button" onClick={() => void refresh()}>Retry</button></div>}
        {!demo && data.isPending && user.role !== 'PARTNER' ? <div className="glass-card loading-records">Loading workspace records…</div> : <Suspense fallback={<p className="loading-records" role="status">Loading this section…</p>}>{content}</Suspense>}
        <footer className="page-footer"><span>CRM workspace</span><span>{demo ? 'Demo data' : user.company || 'Admissions CRM'}</span></footer>
      </div>
    </main>
    {editor && <RecordEditor key={editor.id || editor.definition.type} entry={entries.find(entry => entry.id === editor.id)} definition={editor.definition} defaults={editor.defaults} entries={entries} people={people} token={token} user={user} onRefresh={refresh} onClose={() => setEditor(undefined)} onSave={save} onConvert={convert} onQueue={queue} canWrite={canWrite(editor.definition)} onDocuments={visiblePage('documents', user.role, user.accessRestrictions) ? openStudentDocuments : undefined} onFollowUp={visiblePage('tasks', user.role, user.accessRestrictions) && canWrite(registers.tasks[0]) ? scheduleLeadFollowUp : undefined}
      onAppointment={visiblePage('appointments', user.role, user.accessRestrictions) && canWrite(registers.appointments[0]) ? bookForContact : undefined}
      onOpportunity={visiblePage('leads', user.role, user.accessRestrictions) && canWrite(registers.opportunities[0]) ? createOpportunity : undefined} />}
    {search && <Dialog title="Search workspace" onClose={() => setSearch(false)}><div className="dialog-body search-modal"><SearchField value={query} onChange={setQuery} placeholder="Search pages, students, or leads" /><ul className="search-results">{foundPages.map(item => <li key={item.id}><button onClick={() => { go(item.id); setSearch(false) }}><item.icon size={18} /><b>{item.label}</b><ArrowRight size={15} /></button></li>)}{foundRecords.map(item => <li key={item.id}><button onClick={() => { open(item); setSearch(false) }}><Avatar name={item.title} /><b>{item.title}</b><small>{registerByType[item.type].singular}</small></button></li>)}</ul>{!foundPages.length && !foundRecords.length && <p className="quiet">No matching pages or records.</p>}</div></Dialog>}
    {notifications && <Dialog title="Notifications" onClose={() => setNotifications(false)}>{attention.length ? <div className="dialog-body"><ul className="timeline">{attention.map(item => <li key={item.id}><b>{item.title}</b><span>{item.data.detail}</span></li>)}</ul></div> : <Empty icon={<Bell size={22} />} title="You’re all caught up" description="New reminders will appear here." />}</Dialog>}
    {assistant && visiblePage('ai', user.role, user.accessRestrictions) && <Dialog title="AI assistant" onClose={() => setAssistant(false)} wide><AiTools entries={entries} token={token} embedded /></Dialog>}
    {toast && <div className="toast" role="status"><Check size={17} />{toast}<button className="icon-button" aria-label="Dismiss message" onClick={() => setToast('')}><X size={15} /></button></div>}
  </div>
}
