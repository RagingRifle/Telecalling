import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { calendarStart } from './appointment-calendar.js';

const minute = 60_000;
const day = 86_400_000;
const interval = z.object({ start: z.iso.time({ precision: -1 }), end: z.iso.time({ precision: -1 }) }).refine(item => item.start < item.end, 'End time must follow start time');
const weeklyDay = z.object({ enabled: z.boolean(), start: z.iso.time({ precision: -1 }), end: z.iso.time({ precision: -1 }), breaks: z.array(interval).max(5) }).refine(item => {
  if (!item.enabled) return true;
  let end = item.start;
  for (const gap of [...item.breaks].sort((a, b) => a.start.localeCompare(b.start))) {
    if (gap.start < end || gap.end > item.end) return false;
    end = gap.end;
  }
  return item.start < item.end;
}, 'Working hours must be in order with non-overlapping breaks within the day');

export const bookingModes = ['In person', 'Phone call', 'Online'] as const;
const kinds = ['text', 'long', 'number', 'dropdown', 'single', 'multiple', 'phone', 'email', 'date', 'country', 'region', 'district'] as const;
const identifier = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/);
const question = z.object({
  id: identifier, label: z.string().trim().min(1).max(100), kind: z.enum(kinds), required: z.boolean(),
  options: z.array(z.string().trim().min(1).max(80)).max(30),
}).refine(item => !['dropdown', 'single', 'multiple'].includes(item.kind) || (item.options.length > 0 && new Set(item.options).size === item.options.length), 'Add distinct choices to the question');
const appointmentType = z.object({
  id: identifier, name: z.string().trim().min(1).max(80), enabled: z.boolean(),
  duration: z.number().int().min(5).max(240), buffer: z.number().int().min(0).max(120),
  modes: z.array(z.enum(bookingModes)).min(1).max(3).refine(items => new Set(items).size === items.length),
  location: z.string().trim().max(240), locationRule: z.enum(['office', 'guest', 'choice']).default('office'),
  onlineLink: z.string().trim().max(400).refine(value => {
    if (!value) return true;
    const url = URL.parse(value);
    return url?.protocol === 'https:' && !url.username && !url.password;
  }, 'Use an HTTPS meeting link').default(''),
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  questions: z.array(question).max(15).refine(items => new Set(items.map(item => item.id)).size === items.length),
});

export const bookingProfile = z.object({
  name: z.string().trim().min(1).max(100), slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(60),
  enabled: z.boolean(), hostIds: z.array(identifier).min(1).max(12).refine(ids => new Set(ids).size === ids.length),
  timeZone: z.string().max(80).refine(value => {
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; }
  }, 'Choose a valid time zone'),
  noticeHours: z.number().int().min(0).max(168), windowDays: z.number().int().min(1).max(120),
  days: z.array(weeklyDay).length(7), types: z.array(appointmentType).max(12).refine(items => new Set(items.map(item => item.id)).size === items.length),
  syncGoogle: z.boolean(), respectGoogleBusy: z.boolean().default(false), remindDay: z.boolean(), remindHour: z.boolean(),
  remindEmail: z.boolean().default(true),
  whatsappTemplate: z.string().trim().regex(/^(?:[a-z0-9_]{1,100})?$/).default(''),
  whatsappLanguage: z.string().trim().regex(/^[a-z]{2,3}(?:_[A-Z]{2})?$/).default('en'),
}).refine(item => !item.enabled || (item.days.some(hours => hours.enabled) && item.types.some(type => type.enabled)), 'Enable a working day and an appointment type before publishing');
export type BookingProfile = z.infer<typeof bookingProfile>;
export type AppointmentType = BookingProfile['types'][number];
export type BookingQuestion = AppointmentType['questions'][number];

const clockMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const dateAtUtc = (date: string) => Date.parse(date + 'T00:00:00Z');
const isoDate = (time: number) => new Date(time).toISOString().slice(0, 10);

function zonedClock(timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23',
  });
  return (stamp: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(stamp).map(part => [part.type, part.value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const minutes = Number(parts.hour) * 60 + Number(parts.minute);
    return { date, minutes, wallTime: dateAtUtc(date) + minutes * minute };
  };
}

export function bookingDates(profile: BookingProfile, now: number) {
  const start = zonedClock(profile.timeZone)(now).date;
  return { start, end: isoDate(dateAtUtc(start) + profile.windowDays * day) };
}

export function bookingSlots(profile: BookingProfile, type: AppointmentType, date: string, now: number) {
  const clock = zonedClock(profile.timeZone);
  const edge = bookingDates(profile, now);
  if (date < edge.start || date > edge.end) return [];
  const midnight = dateAtUtc(date);
  const availability = profile.days[(new Date(midnight).getUTCDay() + 6) % 7];
  if (!availability.enabled) return [];
  const offsets = [...new Set([-day, 0, day].map(offset => {
    const stamp = midnight + offset;
    return clock(stamp).wallTime - stamp;
  }))];
  const end = clockMinutes(availability.end);
  const breaks = availability.breaks.map(gap => [clockMinutes(gap.start), clockMinutes(gap.end)]);
  const length = type.duration + type.buffer;
  const earliest = now + profile.noticeHours * 60 * minute;
  const result = [];
  for (let start = clockMinutes(availability.start); start + length <= end; start += 15) {
    if (breaks.some(([from, until]) => start < until && start + length > from)) continue;
    for (const offset of offsets) {
      const stamp = midnight + start * minute - offset;
      const local = clock(stamp);
      const finish = clock(stamp + length * minute);
      if (stamp <= now || stamp < earliest || local.date !== date || local.minutes !== start ||
          finish.date !== date || finish.minutes !== start + length) continue;
      result.push({ start: stamp, end: stamp + type.duration * minute, busyUntil: stamp + length * minute });
    }
  }
  return result.sort((a, b) => a.start - b.start);
}

export function appointmentTime(data: Record<string, unknown>) {
  const start = calendarStart(data.due).getTime();
  const end = calendarStart(data.endsAt).getTime();
  const buffer = typeof data.bookingBuffer === 'number' ? Math.max(0, Math.min(120, data.bookingBuffer)) : 0;
  return { start, busyUntil: (end > start ? end : start + 30 * minute) + buffer * minute };
}

export const overlaps = (left: { start: number; busyUntil: number }, right: { start: number; busyUntil: number }) =>
  left.start < right.busyUntil && right.start < left.busyUntil;

export async function lockAppointmentSchedule(tx: Prisma.TransactionClient, tenantId: string) {
  await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${'appointment-booking:' + tenantId}, 0))`;
}

export async function occupiedAppointments(tx: Prisma.TransactionClient, tenantId: string, hostIds: string[]) {
  const rows = await tx.crmRecord.findMany({ where: { tenantId, type: 'appointments', ownerId: { in: hostIds } }, select: { id: true, ownerId: true, data: true } });
  return rows.flatMap(row => {
    const data = row.data as Record<string, unknown>;
    const time = appointmentTime(data);
    return ['Cancelled', 'No show'].includes(String(data.status)) || !Number.isFinite(time.start) ? [] : [{ id: row.id, ownerId: row.ownerId, publicBooking: Boolean(data.bookingPageId), ...time }];
  });
}

export async function protectPublicBookings(tx: Prisma.TransactionClient, tenantId: string, ownerId: string | null, data: Record<string, unknown>, id?: string) {
  await lockAppointmentSchedule(tx, tenantId);
  if (!ownerId || ['Cancelled', 'No show'].includes(String(data.status)) || !Number.isFinite(calendarStart(data.due).getTime())) return;
  const requested = appointmentTime(data);
  const existing = await occupiedAppointments(tx, tenantId, [ownerId]);
  if (existing.some(slot => slot.id !== id && (slot.publicBooking || Boolean(data.bookingPageId)) && overlaps(requested, slot))) {
    throw new ConflictException('The appointment overlaps with a confirmed booking');
  }
}
