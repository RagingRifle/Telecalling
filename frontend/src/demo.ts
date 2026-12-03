import type { Data, Entry, User } from './workspace'

export const demoUser: User = { id: 'demo', name: 'Vikas Kannan', email: 'demo@example.com', role: 'ADMIN', company: 'Admissions workspace', branch: 'Chennai' }
export const demoTeam: User[] = [demoUser, { id: 'priya', name: 'Priya Nair', email: 'priya@example.com', role: 'CALLER', branch: 'Chennai' }, { id: 'arjun', name: 'Arjun Rao', email: 'arjun@example.com', role: 'CALLER', branch: 'Bengaluru' }, { id: 'ananya', name: 'Ananya Menon', email: 'ananya@example.com', role: 'MANAGER', branch: 'Chennai' }]
const day = (offset: number) => { const date = new Date(); date.setDate(date.getDate() + offset); return date.toISOString() }
const meeting = (offset: number, time: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date(day(offset))) + 'T' + time + ':00+05:30'
function demo(id: string, type: string, title: string, data: Data, offset = 0): Entry {
  return { id, type, title, data, createdAt: day(offset), updatedAt: day(offset) }
}
export const demoRecords: Entry[] = [
  demo('ld-1048', 'leads', 'Ishita Verma', { email: 'ishita@example.com', phone: '+919876543210', status: 'New enquiry', source: 'Meta Ads', destination: 'Canada', course: 'MBA', ownerId: 'priya', owner: 'Priya Nair', score: 82, callConsent: true, due: day(0) }),
  demo('ld-1047', 'leads', 'Dev Malhotra', { email: 'dev@example.com', phone: '+919876543211', status: 'Contacted', source: 'Website', destination: 'United Kingdom', course: 'MSc Finance', ownerId: 'arjun', owner: 'Arjun Rao', score: 74, callConsent: true }, -1),
  demo('ld-1046', 'leads', 'Nisha Reddy', { email: 'nisha@example.com', status: 'Counselling', source: 'Referral', destination: 'Australia', course: 'Nursing', ownerId: 'priya', owner: 'Priya Nair', score: 91 }, -2),
  demo('ld-1045', 'leads', 'Kabir Singh', { email: 'kabir@example.com', status: 'Qualified', source: 'WhatsApp', destination: 'Ireland', course: 'MSc Finance', ownerId: 'ananya', owner: 'Ananya Menon', score: 95 }, -3),
  demo('ld-1044', 'leads', 'Riya Thomas', { email: 'riya@example.com', status: 'New enquiry', source: 'Website', destination: 'United States', course: 'MS Data Science', ownerId: 'arjun', owner: 'Arjun Rao', score: 67 }, -5),
  demo('ld-1043', 'leads', 'Rohan Patel', { email: 'rohan@example.com', status: 'Converted', source: 'Website', destination: 'Australia', course: 'Master of Data Science', ownerId: 'priya', owner: 'Priya Nair', score: 92 }, -7),
  demo('ld-1049', 'leads', 'Kavya Raman', { email: 'kavya@example.com', status: 'New enquiry', source: 'Google Ads', course: 'MSc Finance', sourceFormId: '208239', sourceCampaignId: '104930', sourceSubmissionId: 'sample-google-lead' }),
  demo('ld-1050', 'leads', 'Rohit Menon', { email: 'rohit@example.com', status: 'New enquiry', source: 'External form', destination: 'Ireland', sourceFormId: 'admissions', sourceSubmissionId: 'sample-form-lead' }),
  demo('stu-2401', 'student', 'Aarav Sharma', { email: 'aarav@example.com', status: 'Application ready', ownerId: 'priya', owner: 'Priya Nair', destination: 'United Kingdom', course: 'MSc Computer Science', due: day(1) }, -3),
  demo('stu-2402', 'student', 'Meera Krishnan', { email: 'meera@example.com', status: 'Offer received', ownerId: 'arjun', owner: 'Arjun Rao', destination: 'Canada', course: 'MS Information Systems' }, -8),
  demo('stu-2403', 'student', 'Ananya Iyer', { email: 'ananya.iyer@example.com', status: 'Documents pending', ownerId: 'priya', owner: 'Priya Nair', destination: 'Australia', course: 'MBA' }, -10),
  demo('university-1', 'universities', 'University of Manchester', { destination: 'United Kingdom', location: 'Manchester', status: 'Active' }, -5),
  demo('university-2', 'universities', 'University of Toronto', { destination: 'Canada', location: 'Toronto', status: 'Active' }, -10),
  demo('course-1', 'courses', 'MSc Computer Science', { universityId: 'university-1', status: 'Open', intake: 'September', currency: 'GBP', amount: 32000 }),
  demo('app-1', 'applications', 'Manchester · MSc Computer Science', { studentId: 'stu-2401', universityId: 'university-1', courseId: 'course-1', status: 'Documents ready', owner: 'Priya Nair', due: day(3) }, -3),
  demo('app-2', 'applications', 'Toronto · MS Information Systems', { studentId: 'stu-2402', universityId: 'university-2', status: 'Conditional offer', owner: 'Arjun Rao', due: day(9) }, -9),
  demo('t1', 'tasks-workflows', 'Review Aarav’s transcripts', { status: 'To do', priority: 'High', studentId: 'stu-2401', owner: 'Priya Nair', due: day(0) }),
  demo('t2', 'tasks-workflows', 'Confirm Manchester intake', { status: 'In progress', priority: 'Normal', owner: 'Arjun Rao', due: day(1) }, -2),
  demo('t3', 'tasks-workflows', 'Follow up with Nisha', { status: 'To do', priority: 'Normal', owner: 'Priya Nair', due: day(2) }, -3),
  demo('appt-1', 'appointments', 'Counselling with Aarav', { status: 'Scheduled', studentId: 'stu-2401', due: meeting(0, '10:30'), endsAt: meeting(0, '11:00'), ownerId: 'priya', googleCalendar: true, googleMeet: true, googleCalendarStatus: 'Demo calendar sync' }),
  demo('appt-2', 'appointments', 'Application checklist review', { status: 'Scheduled', studentId: 'stu-2402', due: meeting(1, '14:00'), location: 'Chennai office', ownerId: 'arjun' }),
  demo('agent1', 'ai-agent', 'New lead welcome', { purpose: 'First caller', status: 'Paused', instructions: 'Review a new enquiry, confirm the student’s destination and course interests, then recommend a follow-up.', review: true }, -2),
  demo('agent2', 'ai-agent', 'Call reviewer', { purpose: 'Call reviewer', status: 'Paused', instructions: 'Summarize the call and identify next steps for the counsellor.', review: true }, -2),
  demo('agent3', 'ai-agent', 'Chat receptionist', { purpose: 'Chat receptionist', status: 'Paused', instructions: 'Draft replies from published admissions knowledge.', review: true }, -2),
  demo('rule1', 'automation', 'Welcome new enquiries', { trigger: 'Lead created', action: 'Create follow-up task', delay: 5, status: 'Paused' }, -4),
  demo('m1', 'communications', 'Ishita Verma', { channel: 'whatsapp', direction: 'inbound', recipient: '+919876543210', message: 'Hi! Do you have a list of Canadian MBA programmes for the September intake?', status: 'Received' }),
  demo('m2', 'communications', 'Meera Krishnan', { channel: 'email', direction: 'inbound', recipient: 'meera@example.com', subject: 'Toronto offer', message: 'I received a conditional offer today. Can we talk about next steps?', status: 'Received' }, -1),
  demo('m3', 'communications', 'Kavya Raman', { channel: 'messenger', direction: 'inbound', recipient: '11382941', message: 'Can someone help me compare finance programmes?', status: 'Received' }),
  demo('m4', 'communications', 'Rohit Menon', { channel: 'instagram', direction: 'inbound', recipient: '78509211', message: 'When is the next intake for Ireland?', status: 'Received' }, -1),
  demo('m5', 'communications', '+919876543210', { channel: 'sms', direction: 'outbound', recipient: '+919876543210', message: 'Demo admissions reminder for Ishita', status: 'Submitted', provider: 'MSG91' }, -1),
  demo('call-1', 'call-job', 'Ishita Verma', { status: 'Queued', leadId: 'ld-1048', due: day(0) }),
  demo('call-2', 'communications', 'Dev Malhotra', { channel: 'call', recipient: '+919876543211', status: 'Completed', message: 'Requested a callback about eligibility and available finance programmes.' }, -1),
  demo('visa-1', 'visa-tracker', 'Meera Krishnan', { studentId: 'stu-2402', destination: 'Canada', status: 'Preparing', visaType: 'Study permit' }),
  demo('partner-1', 'partners', 'Global Admissions Network', { kind: 'Vendor', status: 'Active', commission: 10 }),
  demo('inv-1', 'sales-finance', 'Application package', { studentId: 'stu-2401', status: 'Partially paid', amount: 45000, currency: 'INR', due: day(5) }),
  demo('payment-1', 'payment', 'Application package deposit', { invoiceId: 'inv-1', status: 'Received', amount: 25000, currency: 'INR' }),
]

