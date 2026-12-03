import { BadGatewayException, ConflictException, ForbiddenException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { CrmRecord, Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { calendarStart } from './appointment-calendar.js';
import type { SessionUser } from './auth.js';
import { GoogleCalendarConnection } from './google-calendar-connection.js';
import { PrismaService } from './prisma.service.js';
import { recordScope } from './records.service.js';
import { WorkspaceEvents } from './workspace-events.js';

type Data = Prisma.InputJsonObject;
const dataOf = (record: CrmRecord) => record.data as Data;
const string = (value: unknown) => typeof value === 'string' ? value : '';
const hash = (...items: unknown[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex');
const revision = (record: CrmRecord) => {
  const { due, endsAt, location, guestEmail, googleCalendar, googleMeet, status } = dataOf(record);
  return hash(record.title, due, endsAt, location, guestEmail, googleCalendar === true, googleMeet === true, status === 'Cancelled');
};
const wantsEvent = (data: Data) => data.googleCalendar === true && data.status !== 'Cancelled';
const eventPayload = z.object({
  id: z.string().optional(), htmlLink: z.string().optional(), hangoutLink: z.string().optional(), status: z.string().optional(),
  attendees: z.array(z.object({ email: z.string(), displayName: z.string().optional(), optional: z.boolean().optional(), responseStatus: z.string().optional() })).optional(),
  extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).optional(),
  conferenceData: z.object({
    createRequest: z.object({ status: z.object({ statusCode: z.string().optional() }).optional() }).optional(),
    entryPoints: z.array(z.object({ entryPointType: z.string(), uri: z.string().optional() })).optional(),
  }).optional(),
});
type EventData = z.infer<typeof eventPayload>;

function safeLink(value: string | undefined, kind: 'calendar' | 'meet') {
  const url = value && URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  if (kind === 'meet') return url.hostname === 'meet.google.com' ? url.href : '';
  return (url.hostname === 'calendar.google.com' || url.hostname === 'www.google.com' && url.pathname.startsWith('/calendar/')) ? url.href : '';
}

class CalendarEvents {
  private readonly base: string;
  constructor(account: string, private readonly token: string) {
    this.base = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(account) + '/events';
  }

  async request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', eventId: string, body?: object, notify = false) {
    const path = this.base + (eventId ? '/' + eventId : '');
    const query = method === 'DELETE' ? '?sendUpdates=' : '?conferenceDataVersion=1&sendUpdates=';
    const url = method === 'GET' ? path : path + query + (notify ? 'all' : 'none');
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: { Authorization: 'Bearer ' + this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => { throw new BadGatewayException('Google Calendar did not respond. Retry the sync.'); });
    if ((method === 'GET' || method === 'DELETE') && (response.status === 404 || response.status === 410) || method === 'POST' && response.status === 409) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new BadGatewayException(response.status === 401 || response.status === 403
        ? 'Google Calendar denied access. Reconnect the calendar and check its permissions.' : 'Google Calendar could not apply the change. Retry the sync.');
    }
    if (method === 'DELETE') return undefined;
    const event = eventPayload.safeParse(await response.json().catch(() => null));
    if (!event.success || !event.data.id) throw new BadGatewayException('Google Calendar returned an incomplete event.');
    return event.data;
  }
}

function assertOwned(event: EventData, appointmentId: string) {
  if (event.extendedProperties?.private?.folioAppointment !== appointmentId) throw new ConflictException('An unrelated Google event uses this ID.');
}

const conferenceStatus = (event: EventData) => event.conferenceData?.createRequest?.status?.statusCode;
const meetLink = (event: EventData) => safeLink(event.hangoutLink || event.conferenceData?.entryPoints?.find(point => point.entryPointType === 'video')?.uri, 'meet');

@Injectable()
export class GoogleAppointmentSync {
  constructor(private readonly db: PrismaService, private readonly connection: GoogleCalendarConnection, private readonly events: WorkspaceEvents) {}

  async retry(user: SessionUser, id: string) {
    if (!['ADMIN', 'MANAGER', 'CALLER'].includes(user.role)) throw new ForbiddenException();
    const record = await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'appointments' }] } });
    if (!record) throw new NotFoundException('Appointment not found');
    return this.sync(record, true);
  }

  async sync(record: CrmRecord, force = false, remaining = 2): Promise<CrmRecord> {
    if (record.type !== 'appointments') return record;
    const current = await this.db.crmRecord.findUniqueOrThrow({ where: { id: record.id } });
    const data = dataOf(current);
    const desired = wantsEvent(data);
    if (!desired && !data._googleEvent && !['Sync needed', 'Syncing'].includes(string(data.googleCalendarStatus))) return current;
    const version = revision(current);
    if (!force && desired && data._googleRevision === version && data.googleCalendarStatus === 'Synced') return current;
    if (typeof data._googleLeaseUntil === 'number' && data._googleLeaseUntil > Date.now()) return current;
    const lease = randomUUID();
    const claimed = await this.db.crmRecord.updateMany({
      where: { id: current.id, updatedAt: current.updatedAt },
      data: { data: { ...data, _googleLease: lease, _googleLeaseUntil: Date.now() + 120_000, googleCalendarStatus: 'Syncing', googleCalendarError: '' } },
    });
    if (!claimed.count) return remaining ? this.sync(current, force, remaining - 1) : this.db.crmRecord.findUniqueOrThrow({ where: { id: current.id } });

    let changes: Data;
    try {
      changes = await this.deliver(current, lease, desired, version);
    } catch (cause) {
      changes = { googleCalendarStatus: 'Sync needed', googleCalendarError: cause instanceof HttpException ? cause.message : 'The calendar sync could not finish. Retry it from the appointment.' };
    }
    const finished = await this.merge(current.id, lease, latest => {
      const stale = revision(latest) !== version;
      return { ...changes, _googleLease: '', _googleLeaseUntil: 0, ...(stale ? { googleCalendarStatus: 'Sync needed', googleCalendarError: '' } : {}) };
    });
    this.events.changed(current.tenantId);
    return revision(finished) !== version && remaining ? this.sync(finished, false, remaining - 1) : finished;
  }

  private async merge(id: string, lease: string, delta: (record: CrmRecord) => Data) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await this.db.crmRecord.findUniqueOrThrow({ where: { id } });
      const data = dataOf(current);
      if (data._googleLease !== lease) return current;
      const updated = await this.db.crmRecord.updateMany({ where: { id, updatedAt: current.updatedAt }, data: { data: { ...data, ...delta(current) } } });
      if (updated.count) return this.db.crmRecord.findUniqueOrThrow({ where: { id } });
    }
    throw new ConflictException('The appointment is being edited. Retry the calendar sync.');
  }

  private async deliver(record: CrmRecord, lease: string, desired: boolean, version: string): Promise<Data> {
    const data = dataOf(record);
    const generation = Number(data._googleGeneration || 0);
    const assignedId = string(data._googleEvent);
    const cleared = { _googleAccount: '', _googleEvent: '', _googleRevision: '', googleCalendarUrl: '', googleMeetUrl: '' };
    if (!desired && !assignedId) return { ...cleared, googleCalendarStatus: '' };
    const account = await this.connection.account(record.tenantId);
    const accountKey = hash(account.id);
    if (data._googleAccount && accountKey !== data._googleAccount) {
      throw new ConflictException('Reconnect the calendar that originally hosted this appointment to sync it.');
    }
    const wantMeet = data.googleMeet === true;
    if (desired && wantMeet && !account.supportsMeet) throw new ConflictException('This Google Calendar does not support Google Meet. Use a Meet-enabled account or clear the Meet option.');
    const events = new CalendarEvents(account.id, await account.authorize());
    const eventId = assignedId || hash(record.tenantId, record.id, generation);
    if (!assignedId) {
      const reserved = await this.merge(record.id, lease, () => ({ _googleEvent: eventId, _googleAccount: accountKey }));
      if (dataOf(reserved)._googleLease !== lease) throw new ConflictException('The appointment changed. Retry the calendar sync.');
    }
    let event = assignedId ? await events.request('GET', eventId) : undefined;
    if (!desired) {
      if (event && event.status !== 'cancelled') {
        assertOwned(event, record.id);
        await events.request('DELETE', eventId, undefined, true);
      }
      return { ...cleared, _googleGeneration: generation + 1, googleCalendarStatus: 'Removed from Google' };
    }
    if (event?.status === 'cancelled') {
      // Google keeps a tombstone for deleted event IDs. Reserve a fresh ID before retrying.
      await this.merge(record.id, lease, () => ({ ...cleared, _googleGeneration: generation + 1 }));
      throw new ConflictException('The Google event was deleted. Retry to create a new event.');
    }

    if (!event) {
      event = await events.request('POST', '', { id: eventId, ...this.eventBody(record, wantMeet) }, Boolean(data.guestEmail));
      if (!event) event = await events.request('GET', eventId);
    }
    if (!event) throw new ConflictException('The Google event could not be recovered. Retry the sync.');
    assertOwned(event, record.id);
    const previous = event.extendedProperties?.private;
    const pending = conferenceStatus(event) === 'pending';
    if (previous?.folioRevision !== version || (wantMeet && !meetLink(event) && !pending)) {
      const update = await events.request('PATCH', eventId, this.eventBody(record, wantMeet, event), Boolean(data.guestEmail || event.attendees?.length));
      if (!update) throw new BadGatewayException('Google Calendar could not update the event.');
      event = update;
    }
    for (const wait of [400, 800]) {
      if (!wantMeet || meetLink(event) || conferenceStatus(event) !== 'pending') break;
      await delay(wait);
      event = await events.request('GET', eventId) || event;
    }
    const link = wantMeet ? meetLink(event) : '';
    const waiting = wantMeet && !link && conferenceStatus(event) === 'pending';
    return {
      _googleRevision: version, googleCalendarUrl: safeLink(event.htmlLink, 'calendar'), googleMeetUrl: link,
      googleCalendarStatus: waiting ? 'Meet link pending' : wantMeet && !link ? 'Sync needed' : 'Synced',
      ...(wantMeet && !link && !waiting ? { googleCalendarError: 'The calendar event is saved. Retry to request a new Meet link.' } : {}),
    };
  }

  private eventBody(record: CrmRecord, wantMeet: boolean, event?: EventData) {
    const data = dataOf(record);
    const start = calendarStart(data.due);
    if (!Number.isFinite(start.valueOf())) throw new ConflictException('Enter a valid appointment start time.');
    const end = calendarStart(data.endsAt);
    const previous = event?.extendedProperties?.private;
    const guest = string(data.guestEmail).trim().toLowerCase();
    const attendees = (event?.attendees || []).filter(attendee => attendee.email.toLowerCase() !== previous?.folioGuest || attendee.email.toLowerCase() === guest);
    if (guest && !attendees.some(attendee => attendee.email.toLowerCase() === guest)) attendees.push({ email: guest });
    const conference = wantMeet && (!event || !meetLink(event) && conferenceStatus(event) !== 'pending')
      ? { conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: 'hangoutsMeet' } } } }
      : !wantMeet && previous?.folioMeet === 'true' ? { conferenceData: null } : {};
    return {
      summary: record.title, location: string(data.location),
      start: { dateTime: start.toISOString() }, end: { dateTime: (end > start ? end : new Date(start.valueOf() + 30 * 60_000)).toISOString() },
      ...(guest !== (previous?.folioGuest || '') ? { attendees } : {}),
      extendedProperties: { private: { ...previous, folioAppointment: record.id, folioRevision: revision(record), folioGuest: guest, folioMeet: String(wantMeet) } },
      ...conference,
    };
  }
}
