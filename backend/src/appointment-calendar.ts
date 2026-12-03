import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

const managedFields = new Set([
  'googleCalendarStatus', 'googleCalendarError', 'googleCalendarUrl', 'googleMeetUrl',
  '_googleAccount', '_googleEvent', '_googleGeneration', '_googleLease', '_googleLeaseUntil', '_googleRevision',
]);

export function appointmentInput<T>(input: Record<string, T>) {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !managedFields.has(key) && !key.startsWith('booking')));
}

export const calendarStart = (value: unknown) => typeof value === 'string' ? new Date(value) : new Date(NaN);

export function validateAppointment(data: Record<string, unknown>) {
  const start = calendarStart(data.due);
  const end = calendarStart(data.endsAt);
  if (data.googleCalendar === true && data.status !== 'Cancelled' && !Number.isFinite(start.valueOf())) throw new BadRequestException('Enter a start date and time for Google Calendar');
  if (data.endsAt && (!Number.isFinite(start.valueOf()) || !Number.isFinite(end.valueOf()) || end <= start)) {
    throw new BadRequestException('The appointment must end after it starts');
  }
  if (data.guestEmail && !z.email().max(254).safeParse(data.guestEmail).success) throw new BadRequestException('Enter a valid guest email');
}
