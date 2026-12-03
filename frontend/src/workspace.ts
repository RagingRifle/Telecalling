import { Activity, AudioLines, Bot, Building2, CalendarDays, ChartNoAxesCombined, CircleDollarSign, ClipboardCheck, FileCheck2, FolderOpen, GraduationCap, Handshake, LayoutDashboard, Mail, MessageSquare, Settings2, ShieldCheck, Users, Workflow } from 'lucide-react'
import { automationDestinations } from './automation'

export type Role = 'ADMIN' | 'MANAGER' | 'CALLER' | 'HR' | 'PARTNER'
export type User = { id: string; name: string; email: string; role: Role; branch?: string; department?: string; company?: string; mfaEnabled?: boolean; mfaManaged?: boolean; mfaSetupRequired?: boolean; accessRestrictions?: string[] }
export type Entry = { id: string; type: string; title: string; data: Data; branch?: string; ownerId?: string | null; createdAt: string; updatedAt: string }
export type Data = { [key: string]: string | number | boolean | string[] | undefined }
export const conversationLabels = { email: 'Email', whatsapp: 'WhatsApp', messenger: 'Facebook Messenger', instagram: 'Instagram Direct', sms: 'SMS', website: 'Website', internal: 'Team chat' } as const
export type ConversationChannel = keyof typeof conversationLabels
type Field = { key: string; label: string; kind?: 'email' | 'tel' | 'date' | 'datetime-local' | 'number' | 'textarea' | 'select' | 'relation' | 'checkbox'; options?: string[]; relation?: string; required?: boolean }
export type Register = { type: string; label: string; singular: string; states: string[]; fields: Field[]; title?: string }

export const groups = [
  { label: 'Workspace', items: [{ id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard }, { id: 'leads', label: 'Leads', icon: Users }, { id: 'students', label: 'Students', icon: GraduationCap }, { id: 'applications', label: 'Applications', icon: FileCheck2 }, { id: 'documents', label: 'Documents', icon: FolderOpen }] },
  { label: 'Operations', items: [{ id: 'voice', label: 'Voice', icon: AudioLines }, { id: 'inbox', label: 'Inbox', icon: Mail }, { id: 'chat', label: 'Chat', icon: MessageSquare }, { id: 'appointments', label: 'Appointments', icon: CalendarDays }, { id: 'tasks', label: 'Tasks', icon: ClipboardCheck }, { id: 'automations', label: 'Automations', icon: Workflow }, { id: 'ai', label: 'AI team', icon: Bot }] },
  { label: 'Business', items: [{ id: 'catalogue', label: 'Universities', icon: Building2 }, { id: 'visa', label: 'Visa tracker', icon: ShieldCheck }, { id: 'finance', label: 'Money', icon: CircleDollarSign }, { id: 'partners', label: 'Partners', icon: Handshake }, { id: 'reports', label: 'Reports', icon: ChartNoAxesCombined }, { id: 'hr', label: 'HR', icon: Activity }, { id: 'users', label: 'Users', icon: Users }] },
]
export const navigation = [...groups.flatMap(group => group.items), { id: 'settings', label: 'Settings', icon: Settings2 }]
export const roleLabels: Record<Role, string> = { ADMIN: 'Admin', MANAGER: 'Manager', CALLER: 'Counsellor', HR: 'Human resources', PARTNER: 'Partner' }
export const accessAreas = Object.fromEntries<string>(groups.flatMap(group => group.items).filter(item => !['dashboard', 'inbox', 'chat', 'users'].includes(item.id)).map(item => [item.id, item.label] as const).concat([['communications', 'Communications']]))
export function visiblePage(page: string, role: Role, restricted?: string[]) {
  if (role === 'ADMIN') return true
  if (restricted?.includes(['inbox', 'chat'].includes(page) ? 'communications' : page)) return false
  if (role === 'PARTNER') return ['partners', 'settings'].includes(page)
  if (role === 'HR') return ['dashboard', 'hr', 'users', 'settings', 'tasks', 'reports'].includes(page)
  return role === 'MANAGER' ? page !== 'hr' : !['finance', 'partners', 'hr', 'users', 'automations'].includes(page)
}
const field = (key: string, label: string, kind?: Field['kind'], required = false): Field => ({ key, label, kind, required })
const select = (key: string, label: string, options: string[]): Field => ({ key, label, kind: 'select', options })
const link = (key: string, label: string, relation: string, required = false): Field => ({ key, label, kind: 'relation', relation, required })
const note = field('notes', 'Notes', 'textarea')
const details = field('detail', 'Details', 'textarea')
const due = field('due', 'Due date', 'date')
const owner = link('ownerId', 'Assigned to', 'user')
const student = link('studentId', 'Student', 'student', true)
const application = link('applicationId', 'Application', 'applications')
export const currencies = ['INR', 'USD', 'GBP', 'EUR', 'AUD', 'CAD', 'NZD', 'AED', 'SGD']
const currency = select('currency', 'Currency', currencies)
const amount = field('amount', 'Amount', 'number')
const checklist = field('checklist', 'Required document categories (one per line)', 'textarea')
const priority = select('priority', 'Priority', ['Low', 'Normal', 'High', 'Urgent'])
const billTo = [
  link('studentId', 'Student', 'student'), link('leadId', 'Lead', 'leads'),
  field('billingName', 'Billing name'), field('billingEmail', 'Billing email', 'email'), field('billingPhone', 'Billing phone', 'tel'),
  field('billingCountry', 'Billing country'), field('billingAddress', 'Billing address', 'textarea'), field('billingDate', 'Document date', 'date'),
]

export const leadStages = ['New enquiry', 'Contacted', 'Counselling', 'Qualified', 'Converted', 'Lost']
export const opportunityStages = ['New', 'Discovery', 'Proposal', 'Negotiation', 'Won', 'Lost']
export const customerPhases = ['New customer', 'Existing customer', 'Returning customer']
export const leadSources = ['Website', 'External form', 'Meta Ads', 'Google Ads', 'WhatsApp', 'Referral', 'Walk-in', 'Phone', 'Other']
export const registers: Record<string, Register[]> = {
  settings: [{
    type: 'lead-stage', label: 'Lead stages', singular: 'lead stage', title: 'Stage name',
    states: ['Active', 'Archived'], fields: [field('position', 'Display order', 'number')],
  }, {
    type: 'lead-tag', label: 'Lead tags', singular: 'lead tag', title: 'Tag name', states: ['Active', 'Archived'], fields: [],
  }, {
    type: 'lead-routing', label: 'Lead routing', singular: 'routing rule', title: 'Rule name', states: ['Paused', 'Active'],
    fields: [select('source', 'Intake source', leadSources.slice(0, 5))],
  }, {
    type: 'sales-pipeline', label: 'Pipelines', singular: 'pipeline', title: 'Pipeline name', states: ['Active', 'Archived'],
    fields: [select('holds', 'Holds', ['Leads', 'Opportunities']), field('stageNames', 'Stages in order (one per line)', 'textarea', true), field('defaultForNew', 'Default for new records', 'checkbox')],
  }, {
    type: 'lead-field', label: 'Lead fields', singular: 'lead field', title: 'Field label', states: ['Active', 'Archived'],
    fields: [select('kind', 'Field type', ['Short text', 'Long text', 'Number', 'Date', 'Dropdown', 'Yes or no']), field('options', 'Dropdown choices (one per line)', 'textarea'),
      field('order', 'Display order', 'number'), field('requiredCreate', 'Required when adding a lead', 'checkbox'), field('requiredEdit', 'Required when editing a lead', 'checkbox'),
      select('visibilityField', 'Show only when', ['Stage', 'Priority', 'Source']), field('visibilityValue', 'Field equals')],
  }],
  users: [
    { type: 'org-branch', label: 'Branches', singular: 'branch', states: ['Active', 'Archived'], fields: [field('code', 'Branch code'), field('location', 'Location'), note] },
    { type: 'org-department', label: 'Departments', singular: 'department', states: ['Active', 'Archived'], fields: [field('code', 'Department code'), note] },
  ],
  leads: [{
    type: 'leads', label: 'All leads', singular: 'lead', title: 'Full name', states: leadStages,
    fields: [
      field('email', 'Email', 'email'), field('phone', 'Phone', 'tel'),
      select('source', 'Source', leadSources), owner,
      field('birthDate', 'Date of birth', 'date'), select('gender', 'Gender', ['Female', 'Male', 'Non-binary', 'Prefer not to say', 'Other']),
      field('address', 'Address line 1'), field('addressLine2', 'Address line 2'), field('city', 'City'),
      field('state', 'State or region'), field('postalCode', 'Postal code'),
      field('destination', 'Preferred country'), field('course', 'Course interest'), priority,
      field('score', 'Score (0–100)', 'number'), field('due', 'Follow-up at', 'datetime-local'), field('lostReason', 'Lost reason'),
      field('forecastAmount', 'Expected value', 'number'), select('forecastCurrency', 'Currency', currencies), field('forecastDate', 'Expected close', 'date'),
      field('callConsent', 'Consented to phone contact', 'checkbox'),
      field('aiCallConsent', 'Consented to AI-assisted, transcribed calls', 'checkbox'),
      field('emailOptIn', 'Opted in to email notifications', 'checkbox'),
      field('whatsappOptIn', 'Opted in to WhatsApp notifications', 'checkbox'), note,
    ],
  }],
  customers: [
    { type: 'contact', label: 'Contacts', singular: 'contact', states: ['Active', 'Archived'], fields: [field('email', 'Email', 'email'), field('phone', 'Phone', 'tel'), link('companyId', 'Company', 'company'), owner, link('leadId', 'Linked lead', 'leads'), note] },
    { type: 'company', label: 'Companies', singular: 'company', states: ['Active', 'Archived'], fields: [field('website', 'Website'), field('email', 'Email', 'email'), field('phone', 'Phone', 'tel'), owner, note] },
  ],
  opportunities: [{
    type: 'opportunity', label: 'Opportunities', singular: 'opportunity', title: 'Opportunity name', states: opportunityStages,
    fields: [link('contactId', 'Contact', 'contact'), link('companyId', 'Company', 'company'), link('leadId', 'Linked lead', 'leads'), field('amount', 'Value', 'number'), currency, owner,
      field('expectedClose', 'Expected close', 'date'), field('nextReview', 'Next review', 'date'), select('customerPhase', 'Customer phase', customerPhases), note],
  }],
  students: [{ type: 'student', label: 'All students', singular: 'student', title: 'Full name', states: ['New lead', 'Counselling', 'Documents pending', 'Application ready', 'Offer received', 'Enrolled', 'Archived'], fields: [field('email', 'Email', 'email'), field('phone', 'Phone'), field('emailOptIn', 'Opted in to email notifications', 'checkbox'), field('whatsappOptIn', 'Opted in to WhatsApp notifications', 'checkbox'), field('birthDate', 'Date of birth', 'date'), field('address', 'Address'), field('guardian', 'Parent or guardian'), field('guardianPhone', 'Guardian phone'), field('passport', 'Passport number'), field('passportExpiry', 'Passport expires', 'date'), field('education', 'Education', 'textarea'), field('workExperience', 'Work experience', 'textarea'), field('english', 'Language proficiency'), field('budget', 'Financial background'), field('destination', 'Preferred country'), field('course', 'Preferred course'), link('universityId', 'Preferred university', 'universities'), owner, field('due', 'Follow-up at', 'datetime-local'), note] }],
  applications: [{ type: 'applications', label: 'Applications', singular: 'application', states: ['Draft', 'Documents ready', 'Submitted', 'Conditional offer', 'Unconditional offer', 'Admitted', 'Cancelled'], fields: [student, link('universityId', 'University', 'universities', true), link('courseId', 'Course', 'courses'), field('destination', 'Country'), field('intake', 'Intake'), field('submission', 'Submitted on', 'date'), due, field('amount', 'Application fee', 'number'), currency, select('feeStatus', 'Application fee status', ['Not due', 'Pending', 'Paid', 'Waived']), field('offerDate', 'Offer received on', 'date'), field('admissionDate', 'Admission confirmed on', 'date'), field('cancellationReason', 'Cancellation reason'), owner, checklist, note] }],
  appointments: [{ type: 'appointments', label: 'Appointments', singular: 'appointment', states: ['Scheduled', 'Completed', 'No show', 'Cancelled'], fields: [
    link('studentId', 'Student', 'student'), link('leadId', 'Lead', 'leads'), field('due', 'Starts at', 'datetime-local', true), field('endsAt', 'Ends at', 'datetime-local'),
    select('meetingMode', 'Meeting method', ['In person', 'Phone call', 'Online']), field('location', 'Location or meeting link'), owner, field('googleCalendar', 'Sync to Google Calendar', 'checkbox'),
    field('googleMeet', 'Create a Google Meet link', 'checkbox'), field('guestEmail', 'Guest email for calendar invitation', 'email'), note,
  ] }],
  catalogue: [
    { type: 'universities', label: 'Universities', singular: 'university', states: ['Active', 'Archived'], fields: [link('countryId', 'Country', 'countries'), field('destination', 'Country name'), field('location', 'Location'), field('website', 'Website'), field('email', 'Admissions email', 'email'), field('phone', 'Phone'), field('commission', 'Commission (%)', 'number'), field('admissionsContact', 'Admissions contact'), field('profile', 'University profile', 'textarea'), field('requirements', 'General requirements', 'textarea'), field('verified', 'Requirements verified', 'checkbox')] },
    { type: 'courses', label: 'Courses', singular: 'course', states: ['Open', 'Closed'], fields: [link('universityId', 'University', 'universities', true), field('duration', 'Duration'), field('amount', 'Tuition fee', 'number'), currency, field('english', 'English requirements'), field('requirements', 'Eligibility', 'textarea'), field('intake', 'Intake'), due] },
    { type: 'countries', label: 'Countries', singular: 'country', states: ['Active', 'Archived'], fields: [field('code', 'Country code'), currency, field('requirements', 'Admission requirements', 'textarea'), note] },
  ],
  visa: [{ type: 'visa-tracker', label: 'Visa cases', singular: 'visa case', states: ['Preparing', 'Appointment booked', 'Submitted', 'Approved', 'Rejected', 'Expired'], fields: [student, application, field('destination', 'Destination'), field('visaType', 'Visa category'), field('appointment', 'Appointment at', 'datetime-local'), field('location', 'Interview details'), field('submission', 'Submitted on', 'date'), field('expires', 'Visa expiry', 'date'), amount, currency, checklist, select('financial', 'Financial evidence', ['Missing', 'Received', 'Verified']), select('medical', 'Medical or insurance evidence', ['Missing', 'Received', 'Verified']), note] }],
  tasks: [{ type: 'tasks-workflows', label: 'All tasks', singular: 'task', states: ['To do', 'In progress', 'Approval needed', 'Completed', 'Cancelled'], fields: [owner, priority, field('due', 'Due at', 'datetime-local'), select('recurrence', 'Repeat', ['Never', 'Daily', 'Weekly', 'Monthly']), field('remind', 'Remind assignee', 'checkbox'), field('escalate', 'Escalate one day after the deadline', 'checkbox'), link('approverId', 'Approver', 'user'), link('studentId', 'Student', 'student'), application, link('leadId', 'Lead', 'leads'), select('followUpChannel', 'Contact method', ['Call', 'WhatsApp', 'Email', 'Meeting', 'Other']), details, note] }],
  automations: [
    { type: 'automation', label: 'Automations', singular: 'automation', states: ['Paused', 'Active'], fields: [
      select('trigger', 'Trigger', ['Lead created', 'Call answered', 'Call missed', 'Task overdue', 'Application deadline', 'Invoice paid']),
      select('action', 'Action', ['Create follow-up task', 'Queue a call', 'Qualify the lead', 'Change the linked lead stage', 'Create a notification', ...automationDestinations.map(item => item.action)]),
      select('targetLeadStage', 'New lead stage', []),
      field('delay', 'Delay in minutes', 'number'), owner, details,
    ] },
    { type: 'automation-run', label: 'Runs', singular: 'run', states: ['Waiting', 'Processing', 'Completed', 'Skipped', 'Failed', 'Needs review'], fields: [details] },
  ],
  ai: [
    { type: 'ai-agent', label: 'Agents', singular: 'agent', states: ['Paused', 'Active'], fields: [select('purpose', 'Agent role', ['First caller', 'Call reviewer', 'Chat receptionist', 'Follow-up coordinator', 'Student advisor', 'Document reviewer']), select('accessMode', 'Who can use this agent', ['All AI-enabled staff', 'Admins and managers', 'Admins only']), field('instructions', 'Instructions', 'textarea', true), field('review', 'Send generated drafts for approval', 'checkbox')] },
    { type: 'ai-knowledge', label: 'Knowledge', singular: 'knowledge item', states: ['Draft', 'Published'], fields: [field('content', 'Knowledge', 'textarea', true)] },
  ],
  finance: [
    { type: 'service', label: 'Services', singular: 'service', states: ['Active', 'Archived'], fields: [select('kind', 'Service type', ['Counselling', 'Application', 'Visa', 'Package', 'Other']), amount, currency, field('included', 'Package inclusions', 'textarea'), details] },
    { type: 'quote', label: 'Quotes', singular: 'quote', states: ['Draft', 'Sent', 'Accepted', 'Declined'], fields: [...billTo, link('serviceId', 'Service', 'service'), amount, currency, field('due', 'Valid until', 'date'), note, field('terms', 'Terms', 'textarea')] },
    { type: 'sales-finance', label: 'Invoices', singular: 'invoice', states: ['Draft', 'Issued', 'Partially paid', 'Paid', 'Void'], fields: [...billTo, link('serviceId', 'Service', 'service'), link('partnerId', 'Referring partner', 'partners'), amount, currency, due, field('paymentLink', 'Hosted payment URL'), note, field('terms', 'Terms', 'textarea')] },
    { type: 'payment', label: 'Payments', singular: 'payment', states: ['Received', 'Pending', 'Refunded'], fields: [link('invoiceId', 'Invoice', 'sales-finance', true), amount, currency, field('paymentDate', 'Payment date', 'date'), select('paymentMethod', 'Payment method', ['Payment link', 'Cash', 'UPI', 'Bank transfer', 'Card', 'Cheque', 'Other']), field('reference', 'Transaction reference'), note] },
    { type: 'expense', label: 'Expenses', singular: 'expense', states: ['Pending', 'Approved', 'Paid'], fields: [amount, currency, field('paymentDate', 'Expense date', 'date'), note] },
  ],
  partners: [
    { type: 'partners', label: 'Directory', singular: 'partner', states: ['Active', 'Inactive', 'Invited'], fields: [select('kind', 'Partner type', ['University', 'Vendor', 'Sub-partner']), link('parentId', 'Parent partner', 'partners'), link('partnerUserId', 'Portal account', 'user'), field('email', 'Contact email', 'email'), field('phone', 'Phone'), field('allowSubpartners', 'Allow sub-partner invitations', 'checkbox'), field('commission', 'Commission (%)', 'number'), note] },
    { type: 'partner-assignment', label: 'Assignments', singular: 'assignment', states: ['Shared', 'Shortlisted', 'Accepted', 'Declined'], fields: [link('partnerId', 'Partner', 'partners', true), student, application, field('expires', 'Access expiry', 'date'), details] },
    { type: 'commission', label: 'Commissions', singular: 'commission', states: ['Pending', 'Approved', 'Paid'], fields: [link('partnerId', 'Partner', 'partners', true), link('invoiceId', 'Invoice', 'sales-finance'), amount, currency, due, note] },
  ],
  hr: [
    { type: 'hr-attendance', label: 'Attendance', singular: 'attendance record', states: ['Checked in', 'Checked out', 'Absent'], fields: [link('employeeId', 'Employee', 'user'), field('checkIn', 'Check-in', 'datetime-local'), field('checkOut', 'Check-out', 'datetime-local'), note] },
    { type: 'leave', label: 'Leave', singular: 'leave request', states: ['Requested', 'Approved', 'Declined'], fields: [link('employeeId', 'Employee', 'user'), field('start', 'Starts', 'date'), field('end', 'Ends', 'date'), select('kind', 'Leave type', ['Annual', 'Sick', 'Unpaid', 'Other']), note] },
    { type: 'payroll', label: 'Payroll', singular: 'payroll entry', states: ['Draft', 'Approved', 'Paid'], fields: [link('employeeId', 'Employee', 'user'), field('period', 'Pay period'), amount, currency, field('deductions', 'Deductions', 'number'), field('incentive', 'Incentive', 'number'), note] },
    { type: 'shift', label: 'Shifts & holidays', singular: 'shift or holiday', states: ['Scheduled', 'Cancelled'], fields: [select('kind', 'Type', ['Shift', 'Holiday']), link('employeeId', 'Employee', 'user'), field('start', 'Starts at', 'datetime-local'), field('end', 'Ends at', 'datetime-local'), note] },
    { type: 'performance', label: 'Performance', singular: 'review', states: ['Draft', 'Reviewed'], fields: [link('employeeId', 'Employee', 'user'), field('target', 'Target'), field('score', 'Performance score', 'number'), field('incentive', 'Incentive', 'number'), note] },
    { type: 'timesheet', label: 'Timesheets', singular: 'timesheet', states: ['Draft', 'Submitted', 'Approved'], fields: [link('employeeId', 'Employee', 'user'), field('start', 'Date', 'date'), field('hours', 'Hours', 'number'), note] },
    { type: 'employee-expense', label: 'Expenses', singular: 'employee expense', states: ['Pending', 'Approved', 'Paid'], fields: [link('employeeId', 'Employee', 'user'), amount, currency, note] },
  ],
  chat: [
    { type: 'message-template', label: 'Templates', singular: 'template', states: ['Draft', 'Active'], fields: [select('channel', 'Channel', ['WhatsApp', 'Email', 'Internal']), field('subject', 'Subject'), field('message', 'Message', 'textarea', true)] },
    { type: 'broadcast', label: 'Broadcasts', singular: 'broadcast', states: ['Draft', 'Ready for review'], fields: [select('channel', 'Channel', ['WhatsApp', 'Email']), select('audience', 'Audience', ['Opted-in students', 'Opted-in leads']), field('due', 'Scheduled at', 'datetime-local'), field('subject', 'Email subject'), field('message', 'Email message', 'textarea'), field('templateName', 'Approved WhatsApp template'), field('templateLanguage', 'WhatsApp template language code')] },
    { type: 'auto-reply', label: 'Automated replies', singular: 'reply rule', states: ['Paused', 'Active'], fields: [select('channel', 'Channel', ['WhatsApp', 'Email', 'Website']), field('keyword', 'Keyword'), field('message', 'Reply', 'textarea', true)] },
  ],
  reports: [{ type: 'scheduled-report', label: 'Schedules', singular: 'report schedule', states: ['Paused', 'Active'], fields: [field('email', 'Recipient email', 'email', true), select('recurrence', 'Frequency', ['Daily', 'Weekly', 'Monthly']), field('due', 'Next delivery', 'datetime-local')] }],
}
export const registerByType = Object.fromEntries(Object.values(registers).flat().map(register => [register.type, register]))

export function leadRegister(entries: Entry[]): Register {
  const definition = registers.leads[0]
  const configured = entries.filter(entry => entry.type === 'lead-stage' && entry.data.status === 'Active')
    .sort((a, b) => Number(a.data.position || 0) - Number(b.data.position || 0) || a.title.localeCompare(b.title))
  if (!configured.length) return definition
  const stages = new Set([...definition.states.filter(stage => !['Converted', 'Lost'].includes(stage)), ...configured.map(stage => stage.title), 'Converted', 'Lost'])
  return { ...definition, states: [...stages] }
}
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase()
export const labelDate = (value: string) => { const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date) }
export const asString = (value: Data[string]) => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
