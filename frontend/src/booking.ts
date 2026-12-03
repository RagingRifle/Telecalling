export const bookingModes = ['In person', 'Phone call', 'Online'] as const
export const bookingWeek = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
export const bookingQuestionKinds = [
  ['text', 'Short answer'], ['long', 'Long answer'], ['number', 'Number'], ['dropdown', 'Dropdown'],
  ['single', 'Choose one'], ['multiple', 'Choose several'], ['phone', 'Phone number'], ['email', 'Email address'],
  ['date', 'Date'], ['country', 'Country'], ['region', 'State or province'], ['district', 'District or county'],
] as const

export type BookingMode = typeof bookingModes[number]
export type BookingLocation = 'office' | 'guest'
export type QuestionKind = typeof bookingQuestionKinds[number][0]
export type TimeRange = { start: string; end: string }
export type BookingDay = TimeRange & { enabled: boolean; breaks: TimeRange[] }
export type BookingQuestion = { id: string; label: string; kind: QuestionKind; required: boolean; options: string[] }
export type BookingType = {
  id: string; name: string; enabled: boolean; duration: number; buffer: number; modes: BookingMode[]
  location: string; locationRule: BookingLocation | 'choice'; onlineLink: string; colour: string; questions: BookingQuestion[]
}
export type BookingProfile = {
  name: string; slug: string; enabled: boolean; hostIds: string[]; timeZone: string
  noticeHours: number; windowDays: number; days: BookingDay[]; types: BookingType[]
  syncGoogle: boolean; respectGoogleBusy: boolean; remindDay: boolean; remindHour: boolean; remindEmail: boolean
  whatsappTemplate: string; whatsappLanguage: string
}
export type BookingPage = BookingProfile & { id: string; revision: string }
export type PublicBookingPage = {
  accent?: string
  supportEmail?: string
  supportPhone?: string
  name: string; company?: string; timeZone: string; dates: { start: string; end: string }
  whatsappReminders: boolean
  types: Pick<BookingType, 'id' | 'name' | 'duration' | 'modes' | 'colour' | 'questions' | 'locationRule'>[]
}
export type BookingConfirmation = {
  reference: string; status: string; name: string; start: string; end: string
  mode: BookingMode; location: string; host: string; timeZone: string; meetingUrl?: string; manageKey?: string
}
export const hasBookingChoices = (kind: QuestionKind) => ['dropdown', 'single', 'multiple'].includes(kind)
export const bookingPagePath = (item: { id: string; slug: string }) => `/booking/${encodeURIComponent(item.id)}/${encodeURIComponent(item.slug)}`

export function newBookingType(): BookingType {
  return { id: crypto.randomUUID(), name: 'Consultation', enabled: true, duration: 30, buffer: 0, modes: ['In person'],
    location: '', locationRule: 'office', onlineLink: '', colour: '#64713b', questions: [] }
}

export function newBookingProfile(userId: string): BookingProfile {
  return {
    name: 'Admissions appointments', slug: 'admissions', enabled: false, hostIds: [userId],
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata',
    noticeHours: 2, windowDays: 30, syncGoogle: false, respectGoogleBusy: false, remindDay: false, remindHour: false,
    remindEmail: true, whatsappTemplate: '', whatsappLanguage: 'en',
    days: bookingWeek.map((_, index) => ({ enabled: index < 5, start: '09:00', end: '17:00', breaks: [] })),
    types: [newBookingType()],
  }
}
