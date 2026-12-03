import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Injectable, NotFoundException, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma, type CrmRecord } from '@prisma/client';
import { z } from 'zod';
import { AuthGuard, CurrentUser, StaffGuard, type SessionUser } from './auth.js';
import { requireArea } from './access-policy.js';
import { type AppointmentType, type BookingProfile, bookingDates, bookingModes, bookingProfile, bookingSlots, lockAppointmentSchedule, occupiedAppointments, overlaps } from './booking-availability.js';
import { GoogleAppointmentSync } from './google-appointment-sync.js';
import { GoogleCalendarConnection } from './google-calendar-connection.js';
import { bookingKey, validBookingKey } from './booking-link.js';
import { PrismaService } from './prisma.service.js';
import { bookingBrand } from './workspace-settings.js';
import { WorkspaceEvents } from './workspace-events.js';

const pageType = 'booking-page';
const roles = ['ADMIN', 'MANAGER', 'CALLER'] as const;
const bookingUpdate = z.object({ revision: z.iso.datetime(), profile: bookingProfile });
const slotQuery = z.object({ date: z.iso.date(), typeId: z.string().min(1).max(80) });
const guestSlots = z.object({ date: z.iso.date() });
const guestChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('cancel') }),
  guestSlots.extend({ action: z.literal('reschedule'), start: z.iso.datetime() }),
]);
const phoneFormat = /^\+?[\d() .-]{7,28}$/;
const bookingRequest = z.object({
  requestId: z.uuid(), typeId: z.string().min(1).max(80), date: z.iso.date(), start: z.iso.datetime(),
  mode: z.enum(bookingModes), name: z.string().trim().min(1).max(120),
  email: z.email().max(254).transform(value => value.toLowerCase()),
  phone: z.string().trim().max(28).refine(value => !value || phoneFormat.test(value)),
  locationChoice: z.enum(['office', 'guest']).default('office'),
  address: z.string().trim().max(240).default(''),
  whatsappConsent: z.boolean().default(false),
  answers: z.record(z.string().regex(/^[a-zA-Z0-9-]{1,80}$/), z.union([z.string().trim().max(2000), z.array(z.string().trim().max(80)).max(30)])),
});
type BookingRequest = z.infer<typeof bookingRequest>;
const calendarRoles = () => ({ in: [...roles] });
const eligibleHosts = (tenantId: string, hostIds: string[]) => ({
  tenantId, id: { in: hostIds }, isActive: true, role: calendarRoles(),
  OR: [{ role: 'ADMIN' as const }, { NOT: { accessRestrictions: { has: 'appointments' } } }],
});

const summary = (record: CrmRecord) => ({ id: record.id, revision: record.updatedAt.toISOString(), ...bookingProfile.parse(record.data) });

function confirmation(record: CrmRecord) {
  const data = record.data as Prisma.JsonObject;
  return {
    reference: record.id, status: data.status, name: data.bookingTypeName, start: data.due, end: data.endsAt,
    mode: data.meetingMode, location: data.location, host: data.owner, timeZone: data.bookingTimeZone,
    meetingUrl: data.googleMeetUrl || (data.meetingMode === 'Online' && typeof data.location === 'string' && data.location.startsWith('https://') ? data.location : undefined),
  };
}

const canChange = (data: Prisma.JsonObject) => data.status === 'Scheduled' && Date.parse(String(data.due)) > Date.now();

function validateAnswers(type: AppointmentType, input: BookingRequest['answers']) {
  if (Object.keys(input).some(id => !type.questions.some(question => question.id === id))) {
    throw new BadRequestException('The booking questions changed. Reload the form and try again.');
  }
  return type.questions.flatMap(question => {
    const answer = input[question.id];
    if (!answer?.length) {
      if (question.required) throw new BadRequestException(`Answer “${question.label}”`);
      return [];
    }
    const wrongShape = question.kind === 'multiple' ? !Array.isArray(answer) : typeof answer !== 'string';
    const answers = Array.isArray(answer) ? answer : [answer];
    const invalidChoice = ['dropdown', 'single', 'multiple'].includes(question.kind) &&
      (answers.some(value => !question.options.includes(value)) || new Set(answers).size !== answers.length);
    const invalidValue = question.kind === 'email' && !z.email().safeParse(answer).success ||
      question.kind === 'phone' && !phoneFormat.test(String(answer)) ||
      question.kind === 'date' && !z.iso.date().safeParse(answer).success ||
      question.kind === 'number' && !Number.isFinite(Number(answer));
    if (wrongShape || invalidChoice || invalidValue) throw new BadRequestException(`Check your answer to “${question.label}”`);
    return [`${question.label}: ${answers.join(', ')}`];
  });
}

@Injectable()
export class Bookings {
  constructor(private readonly db: PrismaService, private readonly events: WorkspaceEvents, private readonly calendar: GoogleAppointmentSync, private readonly google: GoogleCalendarConnection) {}

  private authorize(user: SessionUser) {
    requireArea(user, 'appointments');
    if (!roles.some(role => role === user.role)) throw new ForbiddenException();
  }

  async list(user: SessionUser) {
    this.authorize(user);
    const records = await this.db.crmRecord.findMany({
      where: { tenantId: user.tenantId, type: pageType, ...(user.role === 'ADMIN' ? {} : { ownerId: user.id }) },
      orderBy: [{ title: 'asc' }, { id: 'asc' }],
    });
    return records.map(summary);
  }

  async save(user: SessionUser, profile: BookingProfile, id?: string, revision?: string) {
    this.authorize(user);
    if (profile.respectGoogleBusy && profile.enabled) {
      const calendar = await this.google.status(user);
      if (!calendar.connected || !calendar.supportsFreeBusy) throw new BadRequestException('Connect Google Calendar and allow availability access before enabling this page');
    }
    if (profile.whatsappTemplate) requireArea(user, 'communications');
    if (user.role !== 'ADMIN' && (profile.hostIds.length !== 1 || profile.hostIds[0] !== user.id)) {
      throw new ForbiddenException('Only administrators can manage a booking page for another host or team');
    }
    try {
      const result = await this.db.$transaction(async tx => {
        await lockAppointmentSchedule(tx, user.tenantId);
        const hosts = await tx.user.findMany({ where: eligibleHosts(user.tenantId, profile.hostIds), select: { id: true } });
        if (hosts.length !== profile.hostIds.length) throw new BadRequestException('Choose active staff with access to appointments');
        const existing = id ? await tx.crmRecord.findFirst({
          where: { id, tenantId: user.tenantId, type: pageType, ...(user.role === 'ADMIN' ? {} : { ownerId: user.id }) },
        }) : null;
        if (id && !existing) throw new NotFoundException('Booking page not found');
        if (existing && existing.updatedAt.toISOString() !== revision) throw new ConflictException('The booking page changed. Reopen it before saving.');
        const values = { title: profile.name, identity: profile.slug, ownerId: profile.hostIds.length === 1 ? profile.hostIds[0] : user.id, data: profile };
        const record = existing
          ? await tx.crmRecord.update({ where: { id: existing.id }, data: values })
          : await tx.crmRecord.create({ data: { ...values, tenantId: user.tenantId, type: pageType } });
        await tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, resource: pageType, resourceId: record.id, action: existing ? 'update' : 'create' } });
        return summary(record);
      });
      this.events.changed(user.tenantId);
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('This booking address is already in use');
      throw error;
    }
  }

  private async published(tx: Prisma.TransactionClient, id: string, slug: string) {
    const page = await tx.crmRecord.findFirst({ where: { id, type: pageType, identity: slug } });
    if (!page) throw new NotFoundException('This booking page is unavailable');
    const profile = bookingProfile.parse(page.data);
    if (!profile.enabled) throw new NotFoundException('This booking page is unavailable');
    return { page, profile };
  }

  async publicPage(id: string, slug: string) {
    const { page, profile } = await this.published(this.db, id, slug);
    const [company, brand] = await Promise.all([this.db.tenant.findUnique({ where: { id: page.tenantId }, select: { name: true } }), bookingBrand(this.db, page.tenantId)]);
    return {
      name: profile.name, company: brand?.publicName || company?.name, timeZone: profile.timeZone, dates: bookingDates(profile, Date.now()),
      ...(brand ? { accent: brand.accent, supportEmail: brand.supportEmail, supportPhone: brand.supportPhone } : {}),
      whatsappReminders: Boolean(profile.whatsappTemplate && (profile.remindDay || profile.remindHour)),
      types: profile.types.filter(type => type.enabled).map(({ id, name, duration, modes, colour, questions, locationRule }) => ({ id, name, duration, modes, colour, questions, locationRule })),
    };
  }

  async availability(id: string, slug: string, { date, typeId }: z.infer<typeof slotQuery>) {
    const { page, profile } = await this.published(this.db, id, slug);
    const type = profile.types.find(item => item.id === typeId && item.enabled);
    if (!type) throw new NotFoundException('This appointment type is unavailable');
    return this.availableSlots(page.tenantId, profile, type, date);
  }

  private async availableSlots(tenantId: string, profile: BookingProfile, type: AppointmentType, date: string, exclude?: string) {
    const slots = bookingSlots(profile, type, date, Date.now());
    if (!slots.length) return [];
    const hosts = await this.db.user.findMany({ where: eligibleHosts(tenantId, profile.hostIds), select: { id: true } });
    const [busy, external] = await Promise.all([
      occupiedAppointments(this.db, tenantId, hosts.map(host => host.id)),
      profile.respectGoogleBusy ? this.google.busy(tenantId, slots[0].start, slots.at(-1)!.busyUntil) : [],
    ]);
    return slots
      .filter(slot => !external.some(event => overlaps(event, slot)) && hosts.some(host => !busy.some(event => event.id !== exclude && event.ownerId === host.id && overlaps(event, slot))))
      .map(slot => new Date(slot.start).toISOString());
  }

  private async bookableSlot(tx: Prisma.TransactionClient, tenantId: string, profile: BookingProfile, type: AppointmentType, date: string, start: string, exclude?: string) {
    const slot = bookingSlots(profile, type, date, Date.now()).find(item => item.start === Date.parse(start));
    if (!slot || profile.respectGoogleBusy && (await this.google.busy(tenantId, slot.start, slot.busyUntil)).some(event => overlaps(event, slot))) {
      throw new ConflictException('This time is no longer available. Choose another slot.');
    }
    const hosts = await tx.user.findMany({ where: eligibleHosts(tenantId, profile.hostIds), select: { id: true, branch: true, name: true } });
    const busy = await occupiedAppointments(tx, tenantId, hosts.map(person => person.id));
    const owner = profile.hostIds.map(hostId => hosts.find(person => person.id === hostId))
      .find(person => person && !busy.some(event => event.id !== exclude && event.ownerId === person.id && overlaps(event, slot)));
    if (!owner) throw new ConflictException('This time was just booked. Choose another time.');
    return { owner, due: new Date(slot.start).toISOString(), endsAt: new Date(slot.end).toISOString() };
  }

  async book(id: string, slug: string, input: BookingRequest) {
    const initial = await this.published(this.db, id, slug);
    const hash = createHash('sha256').update(JSON.stringify({ ...input, answers: Object.entries(input.answers).sort(([a], [b]) => a.localeCompare(b)) })).digest('hex');
    const identity = `booking:${id}:${input.requestId}`;
    const record = await this.db.$transaction(async tx => {
      await lockAppointmentSchedule(tx, initial.page.tenantId);
      const { page, profile } = await this.published(tx, id, slug);
      const existing = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: page.tenantId, type: 'appointments', identity } } });
      if (existing) {
        if ((existing.data as Prisma.JsonObject).bookingRequestHash !== hash) throw new ConflictException('This booking request was already used');
        return existing;
      }
      const type = profile.types.find(item => item.enabled && item.id === input.typeId);
      if (!type || !type.modes.includes(input.mode)) throw new BadRequestException('Choose an available appointment type and meeting mode');
      if (input.mode === 'Phone call' && !input.phone) throw new BadRequestException('Enter a phone number for the call');
      if (input.mode === 'In person' && type.locationRule !== 'choice' && type.locationRule !== input.locationChoice) {
        throw new BadRequestException('Choose the meeting location offered for this appointment');
      }
      if (input.mode === 'In person' && input.locationChoice === 'guest' && !input.address) throw new BadRequestException('Enter the address for the appointment');
      const reminderPhone = input.phone.replace(/[() .-]/g, '');
      const optedIn = input.whatsappConsent && Boolean(profile.whatsappTemplate);
      if (optedIn && !/^\+[1-9]\d{7,14}$/.test(reminderPhone)) throw new BadRequestException('Enter a phone number with its country code for WhatsApp reminders');
      const answers = validateAnswers(type, input.answers);
      const { owner, due, endsAt } = await this.bookableSlot(tx, page.tenantId, profile, type, input.date, input.start);
      const booking = await tx.crmRecord.create({
        data: {
          tenantId: page.tenantId, type: 'appointments', title: `${type.name} with ${input.name}`, ownerId: owner.id, branch: owner.branch, identity,
          data: {
            status: 'Scheduled', ownerId: owner.id, owner: owner.name, due, endsAt,
            location: input.mode === 'In person' ? (input.locationChoice === 'guest' ? input.address : type.location) : input.mode === 'Online' ? type.onlineLink : '', meetingMode: input.mode,
            bookingPageId: page.id, bookingTypeId: type.id, bookingRequestHash: hash, bookingBuffer: type.buffer,
            bookingGuest: input.name, bookingEmail: input.email, bookingPhone: input.phone, bookingAnswers: answers,
            bookingTypeName: type.name, bookingColour: type.colour, bookingTimeZone: profile.timeZone, bookingRemindDay: profile.remindDay, bookingRemindHour: profile.remindHour,
            bookingRemindEmail: profile.remindEmail, bookingWhatsappPhone: optedIn ? reminderPhone : '', bookingWhatsappTemplate: optedIn ? profile.whatsappTemplate : '',
            bookingWhatsappLanguage: optedIn ? profile.whatsappLanguage : '',
            guestEmail: input.email, googleCalendar: profile.syncGoogle, googleMeet: profile.syncGoogle && input.mode === 'Online' && !type.onlineLink,
          },
        },
      });
      await tx.auditEvent.create({ data: { tenantId: page.tenantId, action: 'book', resource: 'appointments', resourceId: booking.id } });
      return booking;
    }, { timeout: 20_000 });
    this.events.changed(record.tenantId);
    const synced = (record.data as Prisma.JsonObject).googleCalendar === true ? await this.calendar.sync(record).catch(() => record) : record;
    return { ...confirmation(synced), manageKey: bookingKey(record.id) };
  }

  private async guestRecord(tx: Prisma.TransactionClient, id: string, authorization?: string) {
    if (!validBookingKey(id, authorization)) throw new NotFoundException('This booking is unavailable');
    const record = await tx.crmRecord.findFirst({ where: { id, type: 'appointments' } });
    const data = record?.data as Prisma.JsonObject | undefined;
    if (!record || typeof data?.bookingPageId !== 'string') throw new NotFoundException('This booking is unavailable');
    return { record, data };
  }

  private async reschedulePage(tx: Prisma.TransactionClient, tenantId: string, data: Prisma.JsonObject) {
    if (typeof data.bookingTypeId !== 'string' || !canChange(data)) return;
    const page = await tx.crmRecord.findFirst({ where: { id: String(data.bookingPageId), tenantId, type: pageType } });
    const profile = bookingProfile.safeParse(page?.data).data;
    const type = profile?.enabled && profile.types.find(item => item.enabled && item.id === data.bookingTypeId && item.modes.some(mode => mode === data.meetingMode));
    if (profile && type && profile.timeZone === data.bookingTimeZone) return { profile, type };
  }

  async manage(id: string, authorization?: string) {
    const { record, data } = await this.guestRecord(this.db, id, authorization);
    const booking = await this.reschedulePage(this.db, record.tenantId, data);
    return { ...confirmation(record), canCancel: canChange(data), dates: booking && bookingDates(booking.profile, Date.now()) };
  }

  async guestAvailability(id: string, date: string, authorization?: string) {
    const { record, data } = await this.guestRecord(this.db, id, authorization);
    const booking = await this.reschedulePage(this.db, record.tenantId, data);
    if (!booking) throw new ConflictException('This appointment cannot be rescheduled online');
    return (await this.availableSlots(record.tenantId, booking.profile, booking.type, date, id)).filter(start => start !== data.due);
  }

  async changeBooking(id: string, input: z.infer<typeof guestChange>, authorization?: string) {
    const { record: initial } = await this.guestRecord(this.db, id, authorization);
    const changed = await this.db.$transaction(async tx => {
      await lockAppointmentSchedule(tx, initial.tenantId);
      const { record, data } = await this.guestRecord(tx, id, authorization);
      if (input.action === 'cancel' && data.status === 'Cancelled' || input.action === 'reschedule' && data.status === 'Scheduled' && data.due === input.start) return record;
      if (!canChange(data)) throw new ConflictException('This appointment can no longer be changed');
      let values: Prisma.CrmRecordUpdateInput = { data: { ...data, status: 'Cancelled' } };
      if (input.action === 'reschedule') {
        const booking = await this.reschedulePage(tx, record.tenantId, data);
        if (!booking) throw new ConflictException('This appointment cannot be rescheduled online');
        const { owner, due, endsAt } = await this.bookableSlot(tx, record.tenantId, booking.profile, booking.type, input.date, input.start, record.id);
        values = { ownerId: owner.id, branch: owner.branch, data: { ...data, owner: owner.name, ownerId: owner.id, due, endsAt, bookingBuffer: booking.type.buffer } };
      }
      const updated = await tx.crmRecord.update({ where: { id, updatedAt: record.updatedAt }, data: values });
      await tx.auditEvent.create({ data: { tenantId: record.tenantId, action: input.action, resource: 'appointments', resourceId: id } });
      return updated;
    }, { timeout: 20_000 });
    this.events.changed(changed.tenantId);
    const synced = await this.calendar.sync(changed).catch(() => changed);
    const data = synced.data as Prisma.JsonObject;
    const booking = await this.reschedulePage(this.db, synced.tenantId, data);
    return { ...confirmation(synced), canCancel: canChange(data), dates: booking && bookingDates(booking.profile, Date.now()) };
  }
}

@Controller('api/booking-pages') @UseGuards(AuthGuard, StaffGuard)
export class BookingPagesController {
  constructor(private readonly bookings: Bookings) {}
  @Get() list(@CurrentUser() user: SessionUser) { return this.bookings.list(user); }
  @Post() create(@CurrentUser() user: SessionUser, @Body({ schema: bookingProfile }) profile: BookingProfile) { return this.bookings.save(user, profile); }
  @Put(':id') update(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body({ schema: bookingUpdate }) input: z.infer<typeof bookingUpdate>) {
    return this.bookings.save(user, input.profile, id, input.revision);
  }
}

@Controller('public/bookings/:id/:slug')
export class PublicBookingsController {
  constructor(private readonly bookings: Bookings) {}
  @Get() page(@Param('id') id: string, @Param('slug') slug: string) { return this.bookings.publicPage(id, slug); }
  @Get('slots') slots(@Param('id') id: string, @Param('slug') slug: string, @Query({ schema: slotQuery }) input: z.infer<typeof slotQuery>) {
    return this.bookings.availability(id, slug, input);
  }
  @Post() @Header('Cache-Control', 'no-store') book(@Param('id') id: string, @Param('slug') slug: string, @Body({ schema: bookingRequest }) input: BookingRequest) {
    return this.bookings.book(id, slug, input);
  }
}

@Controller('public/booking-management/:id')
export class BookingManagementController {
  constructor(private readonly bookings: Bookings) {}
  @Get() @Header('Cache-Control', 'no-store') details(@Param('id') id: string, @Headers('authorization') authorization?: string) { return this.bookings.manage(id, authorization); }
  @Get('slots') @Header('Cache-Control', 'no-store') slots(@Param('id') id: string, @Query({ schema: guestSlots }) input: z.infer<typeof guestSlots>, @Headers('authorization') authorization?: string) {
    return this.bookings.guestAvailability(id, input.date, authorization);
  }
  @Post() @HttpCode(200) @Header('Cache-Control', 'no-store') change(@Param('id') id: string, @Body({ schema: guestChange }) input: z.infer<typeof guestChange>, @Headers('authorization') authorization?: string) {
    return this.bookings.changeBooking(id, input, authorization);
  }
}
