import { addDays, dayKey, type User } from './model'
import { sampleEntry } from './workspace'

export const demoUser: User = { id: 'demo', name: 'Vikas Kannan', email: 'demo@example.com', role: 'ADMIN', company: 'Admissions Workspace', branch: 'Chennai' }
const today = dayKey()
const yesterday = addDays(today, -1)
export const demoEntries = [
  sampleEntry('lead1', 'leads', 'Ishita Verma', { status: 'New enquiry', email: 'ishita@example.com', phone: '+919876543210', destination: 'Canada', course: 'MBA', source: 'Website', due: today }),
  sampleEntry('lead2', 'leads', 'Dev Malhotra', { status: 'Contacted', email: 'dev@example.com', course: 'MSc Finance', source: 'Referral', due: yesterday }, yesterday),
  sampleEntry('lead3', 'leads', 'Nisha Reddy', { status: 'Qualified', email: 'nisha@example.com', destination: 'Australia', source: 'Walk-in' }, yesterday),
  sampleEntry('star1', 'lead-favourite', 'Favourite lead', { leadId: 'lead1' }),
  sampleEntry('task1', 'tasks-workflows', 'Review Ishita’s course shortlist', { status: 'To do', priority: 'High', due: today, ownerId: demoUser.id }),
  sampleEntry('task2', 'tasks-workflows', 'Confirm Manchester intake', { status: 'In progress', priority: 'Normal', due: addDays(today, 1) }),
  sampleEntry('board1', 'task-board', 'Content', { stageIds: ['backlog', 'in-progress', 'review', 'completed'], stageNames: ['Backlog', 'In progress', 'In review', 'Done'], stageStatuses: ['To do', 'In progress', 'Approval needed', 'Completed'], startStage: 'backlog' }),
  sampleEntry('task3', 'tasks-workflows', 'Draft the September application checklist', { boardId: 'board1', taskLane: 'backlog', status: 'To do', ownerId: demoUser.id }),
  sampleEntry('appointment1', 'appointments', 'Course planning with Ishita', { status: 'Scheduled', due: today + 'T11:00:00+05:30', location: 'Chennai office', ownerId: demoUser.id }),
  sampleEntry('contact1', 'contact', 'Ishita Verma', { status: 'Active', email: 'ishita@example.com' }),
  sampleEntry('voice1', 'communications', 'Ishita Verma', { channel: 'call', status: 'Completed', message: 'Asked about Canadian MBA application deadlines.', leadId: 'lead1' }, yesterday),
  sampleEntry('message1', 'communications', 'Dev Malhotra', { channel: 'whatsapp', status: 'Received', message: 'Can you share the intake dates?', leadId: 'lead2' }, yesterday),
  sampleEntry('attendance1', 'hr-attendance', 'Vikas Kannan', { employeeId: demoUser.id, date: yesterday, checkIn: yesterday + 'T10:00:00+05:30', checkOut: yesterday + 'T18:00:00+05:30', status: 'Checked out' }, yesterday),
  sampleEntry('time1', 'timesheet', 'Daily entry', { employeeId: demoUser.id, start: yesterday, hours: 8, status: 'Draft' }, yesterday),
]
