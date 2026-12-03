import { createHmac, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { INestApplication, StandardSchemaValidationPipe } from '@nestjs/common';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { WebSocket, WebSocketServer } from 'ws';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth.js';
import { PrismaService } from '../src/prisma.service.js';
import { codeFor, decryptTotp, encryptTotp } from '../src/totp.js';
import { VoiceStreaming } from '../src/voice-stream.js';
import { WorkspaceEvents } from '../src/workspace-events.js';
import { VaultService } from '../src/vault.js';
import { Broadcasts } from '../src/broadcasts.js';
import { Workflows } from '../src/workflows.js';
import { ProviderSettings } from '../src/provider-settings.js';
import { IntegrationConfig } from '../src/integration-config.js';
import { deliverEmail } from '../src/email-delivery.js';
import { calendarInstant, dailyAttendanceKey, dayOf, offsetDate, todayInWorkspace } from '../src/attendance-policy.js';
import { InboundService } from '../src/integrations.js';
import { EmailSequences } from '../src/email-sequences.js';
import { InvoiceReminders } from '../src/invoice-reminders.js';

describe('Workspace workflows', () => {
  const password = randomUUID();
  let app: INestApplication;
  let db: PrismaService;
  let tenantId: string;
  let adminToken: string;
  let callerToken: string;
  let partnerToken: string;
  let callerId: string;
  let adminId: string;
  let adminEmail: string;
  const authorization = (token = adminToken) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    process.env.AUTH_SECRET ||= randomBytes(36).toString('hex');
    process.env.DOCUMENT_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    delete process.env.S3_BUCKET;
    delete process.env.R2_BUCKET;
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication({ rawBody: true });
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    await app.init();
    db = app.get(PrismaService);
    const tenant = await db.tenant.create({ data: { name: `Verification ${randomUUID()}` } });
    tenantId = tenant.id;
    adminEmail = `${randomUUID()}@example.com`;
    const passwordHash = await hashPassword(password);
    const admin = await db.user.create({ data: { tenantId, email: adminEmail, name: 'Verification admin', role: 'ADMIN', passwordHash } });
    adminId = admin.id;
    const caller = await db.user.create({ data: { tenantId, email: `${randomUUID()}@example.com`, name: 'Verification caller', branch: 'Chennai', role: 'CALLER', passwordHash } });
    const partner = await db.user.create({ data: { tenantId, email: `${randomUUID()}@example.com`, name: 'Verification partner', role: 'PARTNER', passwordHash } });
    callerId = caller.id;
    const tokens = await Promise.all([admin, caller, partner].map(async user => {
      const response = await request(app.getHttpServer()).post('/auth/login').send({ email: user.email, password }).expect(200);
      return response.body.token as string;
    }));
    [adminToken, callerToken, partnerToken] = tokens;
  });

  it('keeps mobile HR records private and submits a completed timesheet week', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/hr/self';
    const caller = authorization(callerToken);
    const today = todayInWorkspace();
    const start = offsetDate(today, -7 - dayOf(today));
    const leave = { start: offsetDate(today, 7), end: offsetDate(today, 8), kind: 'Annual', notes: 'Planned leave' };
    const { body: saved } = await api.post(path + '/leave').set(caller).send({ ...leave, employeeId: adminId, status: 'Approved' }).expect(201);
    expect(saved.data).toMatchObject({ employeeId: callerId, status: 'Requested' });
    const { body: mine } = await api.get(path).set(caller).expect(200);
    expect(mine.records.some((row: { id: string }) => row.id === saved.id)).toBe(true);
    const { body: admin } = await api.get(path).set(authorization()).expect(200);
    expect(admin.records.some((row: { id: string }) => row.id === saved.id)).toBe(false);
    await api.get(path).set(authorization(partnerToken)).expect(403);

    const first = { start, hours: 8 };
    const { body: logged } = await api.post(path + '/timesheets').set(caller).send(first).expect(201);
    await api.patch(path + '/timesheets/' + logged.id).set(authorization()).send(first).expect(404);
    await api.post(path + '/timesheets').set(caller).send({ start, hours: 17 }).expect(400);
    await api.post(path + '/timesheets/submit-week').set(caller).send({ start }).expect(400);
    for (let index = 1; index < 7; index++) {
      if (mine.workdays[index] !== 'Off day') await api.post(path + '/timesheets').set(caller).send({ start: offsetDate(start, index), hours: 8 }).expect(201);
    }
    const { body: week } = await api.post(path + '/timesheets/submit-week').set(caller).send({ start }).expect(201);
    expect(week.submitted).toBe(1 + mine.workdays.slice(1).filter((day: string) => day !== 'Off day').length);
    const { body: retried } = await api.post(path + '/timesheets/submit-week').set(caller).send({ start }).expect(201);
    expect(retried.submitted).toBe(0);
    await api.patch(path + '/timesheets/' + logged.id).set(caller).send(first).expect(409);
  });

  afterAll(async () => {
    if (db && tenantId) {
      await db.$transaction([
        db.vaultLink.deleteMany({ where: { tenantId } }),
        db.vaultDocument.deleteMany({ where: { tenantId } }),
        db.auditEvent.deleteMany({ where: { tenantId } }),
        db.tenant.delete({ where: { id: tenantId } }),
      ]);
    }
    await app?.close();
  });

  it('stores saved lead views for their owner and protects them from other accounts', async () => {
    const api = request(app.getHttpServer());
    const data = { stage: 'Contacted', columns: ['phone', 'due'], pageSize: 25, ownerId: adminId };
    const created = await api.post('/api/records').set(authorization(callerToken))
      .send({ type: 'lead-view', title: 'Contacted leads', data }).expect(201);
    const id = created.body.id as string;
    expect(created.body.ownerId).toBe(callerId);

    const owner = await api.get('/api/records?type=lead-view').set(authorization(callerToken)).expect(200);
    expect(owner.body).toEqual([expect.objectContaining({ id, data: expect.objectContaining({ stage: 'Contacted', columns: ['phone', 'due'], pageSize: 25 }) })]);
    const other = await api.get('/api/records?type=lead-view').set(authorization()).expect(200);
    expect(other.body).toEqual([]);
    await api.patch('/api/records/' + id).set(authorization()).send({ title: 'Other view' }).expect(404);
    await api.post('/api/records').set(authorization(partnerToken)).send({ type: 'lead-view', title: 'Partner view', data }).expect(403);
    await api.patch('/api/records/' + id).set(authorization(callerToken)).send({ data: { archived: true } }).expect(200);
  });

  it('keeps lead favourites personal and preserves the stage when archiving a lead', async () => {
    const api = request(app.getHttpServer());
    const { body: lead } = await api.post('/api/records').set(authorization(callerToken)).send({ type: 'leads', title: 'Saved CRM lead', data: { status: 'Contacted' } }).expect(201);
    const path = `/api/records/${lead.id}`;
    await api.put(`${path}/favourite`).set(authorization(callerToken)).send({ selected: true }).expect(200);
    await api.put(`${path}/favourite`).set(authorization(callerToken)).send({ selected: true }).expect(200);
    await api.get('/api/records?type=lead-favourite').set(authorization(callerToken)).expect(200).expect(({ body }) => expect(body).toEqual([expect.objectContaining({ ownerId: callerId, data: { leadId: lead.id } })]));
    await api.get('/api/records?type=lead-favourite').set(authorization()).expect(200, []);
    await api.put(`${path}/favourite`).set(authorization(callerToken)).send({ selected: false }).expect(200);
    await api.post(`${path}/comments`).set(authorization(callerToken)).send({ body: 'Requested an appointment on Tuesday' }).expect(201);
    await api.get(`${path}/timeline`).set(authorization()).expect(200).expect(({ body }) => expect(body).toEqual(expect.arrayContaining([expect.objectContaining({ action: expect.stringMatching(/^Note by /), detail: 'Requested an appointment on Tuesday' })])));
    await api.patch(path).set(authorization(callerToken)).send({ data: { archived: true } }).expect(200).expect(({ body }) => expect(body.data).toMatchObject({ archived: true, status: 'Contacted' }));
    await api.post(`${path}/convert`).set(authorization(callerToken)).expect(409);
    await api.patch(path).set(authorization(callerToken)).send({ data: { archived: false } }).expect(200).expect(({ body }) => expect(body.data).toMatchObject({ archived: false, status: 'Contacted' }));
  });

  it('lets admins configure stages and keeps records in archived stages editable', async () => {
    const api = request(app.getHttpServer());
    const definition = { type: 'lead-stage', title: 'Awaiting transcript', data: { status: 'Active', position: 20 } };
    await api.post('/api/records').set(authorization(callerToken)).send(definition).expect(403);
    const { body: stage } = await api.post('/api/records').set(authorization()).send(definition).expect(201);
    await api.post('/api/records').set(authorization()).send({ ...definition, title: 'AWAITING TRANSCRIPT' }).expect(409);
    const stages = await api.get('/api/records?type=lead-stage').set(authorization(callerToken)).expect(200);
    expect(stages.body).toEqual([expect.objectContaining({ id: stage.id })]);
    const input = { type: 'leads', title: 'Stage test lead', data: { status: definition.title } };
    const { body: lead } = await api.post('/api/records').set(authorization(callerToken)).send(input).expect(201);
    await api.patch('/api/records/' + stage.id).set(authorization()).send({ data: { status: 'Archived' } }).expect(200);
    await api.post('/api/records').set(authorization(callerToken)).send(input).expect(400);
    await api.patch('/api/records/' + lead.id).set(authorization(callerToken)).send({ data: { notes: 'Keep this record editable' } }).expect(200);
  });

  it('publishes booking pages, validates guest answers and reserves a time exactly once', async () => {
    const api = request(app.getHttpServer());
    const days = Array.from({ length: 7 }, () => ({ enabled: true, start: '09:00', end: '12:00', breaks: [{ start: '10:00', end: '10:30' }] }));
    const profile = { name: 'Admission bookings', slug: 'admission-bookings', enabled: false, hostIds: [callerId], timeZone: 'UTC', noticeHours: 0, windowDays: 14,
      days, syncGoogle: false, remindDay: false, remindHour: false,
      types: [{ id: 'consultation', name: 'Consultation', enabled: true, duration: 30, buffer: 15, modes: ['Phone call', 'In person'],
        location: 'Admissions office', colour: '#45715d', questions: [{ id: 'course', label: 'Course', kind: 'dropdown', required: true, options: ['Business', 'Engineering'] }] }],
    };
    await api.post('/api/booking-pages').send(profile).expect(401);
    await api.post('/api/booking-pages').set(authorization(partnerToken)).send(profile).expect(403);
    await api.post('/api/booking-pages').set(authorization(callerToken)).send({ ...profile, hostIds: [adminId] }).expect(403);
    const { body: draft } = await api.post('/api/booking-pages').set(authorization()).send(profile).expect(201);
    const path = '/public/bookings/' + draft.id + '/' + profile.slug;
    const edit = '/api/booking-pages/' + draft.id;
    await api.get(path).expect(404);
    await api.put(edit).set(authorization()).send({ revision: draft.revision, profile: { ...profile, enabled: true } }).expect(200);
    await api.put(edit).set(authorization()).send({ revision: draft.revision, profile }).expect(409);
    const { body: page } = await api.get(path).expect(200);
    expect(page.types[0].questions[0].options).toEqual(['Business', 'Engineering']);
    expect(page.hostIds).toBeUndefined();
    expect(page.days).toBeUndefined();

    const businessProfile = { workspaceName: 'Admissions verification', publicName: 'Student advice', accent: '#355c67', supportEmail: 'bookings@example.com', supportPhone: '+919000000001', website: 'https://example.com', address: 'Private address', showBookingContact: false };
    await api.put('/api/settings/workspace').set(authorization(callerToken)).send(businessProfile).expect(403);
    await api.put('/api/settings/workspace').set(authorization()).send(businessProfile).expect(200);
    await api.get('/auth/me').set(authorization()).expect(200).expect(({ body }) => expect(body.company).toBe(businessProfile.workspaceName));
    const { body: branded } = await api.get(path).expect(200);
    expect(branded).toMatchObject({ company: 'Student advice', accent: '#355c67' });
    expect(branded.supportEmail).toBeUndefined();
    await api.put('/api/settings/workspace').set(authorization()).send({ ...businessProfile, showBookingContact: true }).expect(200);
    const { body: contactPublic } = await api.get(path).expect(200);
    expect(contactPublic).toMatchObject({ supportEmail: businessProfile.supportEmail, supportPhone: businessProfile.supportPhone });
    expect(contactPublic.address).toBeUndefined();

    const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const starts = (time: string) => date + 'T' + time + ':00.000Z';
    const slots = path + '/slots?date=' + date + '&typeId=consultation';
    const { body: available } = await api.get(slots).expect(200);
    expect(available).toContain(starts('09:15'));
    expect(available).not.toContain(starts('09:30'));
    expect(available).not.toContain(starts('10:00'));
    expect(available).not.toContain(starts('11:30'));

    const intake = { requestId: randomUUID(), date, start: starts('09:15'), typeId: 'consultation', name: 'Public booking guest',
      email: 'booking@example.com', phone: '+919876543210', answers: { course: 'Business' }, mode: 'Phone call' };
    await api.post(path).send({ ...intake, phone: '' }).expect(400);
    await api.post(path).send({ ...intake, answers: { course: 'Unknown' } }).expect(400);
    const another = { ...intake, requestId: randomUUID(), name: 'Another guest' };
    const race = await Promise.all([api.post(path).send(intake), api.post(path).send(another)]);
    expect(race.map(result => result.status).sort()).toEqual([201, 409]);
    const winner = race[0].status === 201 ? 0 : 1;
    const created = race[winner].body;
    const repeated = await api.post(path).send(winner === 0 ? intake : another).expect(201);
    expect(repeated.body.reference).toBe(created.reference);
    expect(repeated.body).not.toHaveProperty('bookingEmail');
    const { body: bookings } = await api.get('/api/records?type=appointments').set(authorization(callerToken)).expect(200);
    expect(bookings).toContainEqual(expect.objectContaining({
      id: created.reference, ownerId: callerId, data: expect.objectContaining({ bookingAnswers: ['Course: Business'], bookingEmail: intake.email }),
    }));
    await api.post('/api/records').set(authorization()).send({ type: 'appointments', title: 'Conflicting appointment',
      data: { ownerId: callerId, status: 'Scheduled', due: starts('09:30'), endsAt: starts('10:00') } }).expect(409);
    const manage = '/public/booking-management/' + created.reference;
    const key = 'Booking ' + created.manageKey;
    await api.get(manage).expect(404);
    await api.get(manage).set('Authorization', 'Booking ' + 'x'.repeat(43)).expect(404);
    const { body: details } = await api.get(manage).set('Authorization', key).expect(200);
    expect(details).toMatchObject({ canCancel: true, start: starts('09:15') });
    expect(details).not.toHaveProperty('bookingEmail');
    const { body: rescheduleSlots } = await api.get(manage + '/slots?date=' + date).set('Authorization', key).expect(200);
    expect(rescheduleSlots).toContain(starts('10:30'));
    expect(rescheduleSlots).not.toContain(starts('09:15'));
    await api.post(manage).set('Authorization', key).send({ action: 'reschedule', date, start: starts('10:30') }).expect(200)
      .expect(({ body }) => expect(body.start).toBe(starts('10:30')));
    await api.post(manage).set('Authorization', key).send({ action: 'cancel' }).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ status: 'Cancelled', canCancel: false }));
    await api.post(manage).set('Authorization', key).send({ action: 'reschedule', date, start: starts('09:15') }).expect(409);
    const { body: released } = await api.get(slots).expect(200);
    expect(released).toContain(starts('09:15'));
  });

  it('links companies, contacts and opportunities and keeps pipeline stages and shared lists scoped', async () => {
    const api = request(app.getHttpServer());
    const records = '/api/records';
    const pipeline = { type: 'sales-pipeline', title: 'International enquiries', data: { holds: 'Leads', stageNames: ['Screening', 'Application review'], defaultForNew: true } };
    await api.post(records).set(authorization(callerToken)).send(pipeline).expect(403);
    const { body: saved } = await api.post(records).set(authorization()).send(pipeline).expect(201);
    try {
      await api.patch(records + '/' + saved.id).set(authorization()).send({ title: 'International lead pipeline' }).expect(200);
      const { body: lead } = await api.post(records).set(authorization(callerToken)).send({ type: 'leads', title: 'Pipeline contact', data: {} }).expect(201);
      expect(lead.data).toMatchObject({ status: 'Screening', pipelineId: saved.id });
      await api.patch(records + '/' + lead.id).set(authorization(callerToken)).send({ data: { status: 'Qualified' } }).expect(400);
      await api.patch(records + '/' + lead.id).set(authorization(callerToken)).send({ data: { status: 'Application review' } }).expect(200);
      const { body: company } = await api.post(records).set(authorization(callerToken)).send({ type: 'company', title: 'Admissions group', data: { email: 'group@example.com' } }).expect(201);
      const payload = { type: 'contact', title: 'Pipeline contact', data: { leadId: lead.id, companyId: company.id } };
      const { body: contact } = await api.post(records).set(authorization(callerToken)).send(payload).expect(201);
      await api.post(records).set(authorization(callerToken)).send(payload).expect(409);
      await api.post(records).set(authorization(callerToken)).send({ type: 'opportunity', title: 'Sales review',
        data: { contactId: contact.id, companyId: company.id, leadId: lead.id, amount: 1000, currency: 'INR', expectedClose: '2030-04-05' } }).expect(201)
        .expect(({ body }) => expect(body.data).toMatchObject({ contactId: contact.id, status: 'New', currency: 'INR' }));
      const { body: otherLead } = await api.post(records).set(authorization()).send({ type: 'leads', title: 'Admin lead', data: { pipelineId: '', status: 'Contacted' } }).expect(201);
      const list = { type: 'lead-list', title: 'Team list', data: { mode: 'Fixed', shared: true, members: [lead.id, otherLead.id] } };
      await api.post(records).set(authorization(callerToken)).send(list).expect(400);
      const { body: shared } = await api.post(records).set(authorization()).send(list).expect(201);
      await api.get(records + '?type=lead-list').set(authorization(callerToken)).expect(200)
        .expect(({ body }) => expect(body).toContainEqual(expect.objectContaining({ id: shared.id, data: expect.objectContaining({ members: [lead.id] }) })));
      await api.patch(records + '/' + shared.id).set(authorization(callerToken)).send({ title: 'Cannot edit' }).expect(403);
      await api.patch(records + '/' + shared.id).set(authorization()).send({ data: { shared: false } }).expect(200);
      await api.get(records + '?type=lead-list').set(authorization(callerToken)).expect(200, []);
      await api.patch(records + '/' + saved.id).set(authorization()).send({ data: { status: 'Archived' } }).expect(200);
      await api.patch(records + '/' + lead.id).set(authorization()).send({ data: { notes: 'Historical lead remains editable' } }).expect(200);
      await api.post(records).set(authorization()).send({ type: 'leads', title: 'Default lead', data: {} }).expect(201)
        .expect(({ body }) => expect(body.data).toMatchObject({ pipelineId: '', status: 'New enquiry' }));
    } finally {
      await db.crmRecord.deleteMany({ where: { id: saved.id, tenantId } });
    }
  });

  it('rotates incoming leads by source and merges matching profiles with their scoped history', async () => {
    const api = request(app.getHttpServer());
    const records = '/api/records';
    const title = 'Rotate form enquiries';
    const rule = { type: 'lead-routing', title, data: { source: 'External form', status: 'Active', routeMembers: [callerId, adminId] } };
    await api.post(records).set(authorization(callerToken)).send(rule).expect(403);
    const { body: saved } = await api.post(records).set(authorization()).send(rule).expect(201);
    try {
      const inbound = app.get(InboundService);
      const event = { id: randomUUID(), name: 'Unassigned form enquiry', source: 'External form' as const, email: 'routing-test@example.com', consent: false };
      await inbound.lead(tenantId, event);
      await inbound.lead(tenantId, event);
      await inbound.lead(tenantId, { ...event, id: randomUUID(), name: 'Second form enquiry', phone: '+919111111111', consent: true });
      const leads = await db.crmRecord.findMany({ where: { type: 'leads', tenantId, data: { path: ['email'], equals: event.email } } });
      const primary = leads.find(lead => lead.ownerId === callerId)!;
      const duplicate = leads.find(lead => lead.ownerId === adminId)!;
      expect(leads).toHaveLength(2);
      expect(primary.title).toBe(event.name);
      expect(duplicate.title).toBe('Second form enquiry');
      const tag = { type: 'lead-tag', title: 'Book soon', data: {} };
      const { body: createdTag } = await api.post(records).set(authorization()).send(tag).expect(201);
      await api.patch(records + '/' + primary.id).set(authorization(callerToken)).send({ data: { tagIds: [createdTag.id] } }).expect(200);
      await api.patch(records + '/' + createdTag.id).set(authorization()).send({ data: { status: 'Archived' } }).expect(200);
      await api.patch(records + '/' + duplicate.id).set(authorization()).send({ data: { tagIds: [createdTag.id] } }).expect(400);
      await api.post(records + '/' + duplicate.id + '/comments').set(authorization()).send({ body: 'Bring original notes' }).expect(201);
      const merge = records + '/' + primary.id + '/merge';
      await api.post(merge).set(authorization(callerToken)).send({ duplicateId: duplicate.id }).expect(404);
      await api.post(merge).set(authorization()).send({ duplicateId: duplicate.id }).expect(200)
        .expect(({ body }) => expect(body.data).toMatchObject({ phone: '+919111111111', callConsent: false, tagIds: [createdTag.id] }));
      await api.patch(records + '/' + duplicate.id).set(authorization()).send({ data: { archived: false } }).expect(400);
      await api.get(records + '/' + primary.id + '/timeline').set(authorization()).expect(200)
        .expect(({ body }) => expect(body.some((entry: { detail: string }) => entry.detail === 'Bring original notes')).toBe(true));
      await api.get(records + '/' + primary.id + '/timeline').set(authorization(callerToken)).expect(200)
        .expect(({ body }) => expect(body.some((entry: { detail: string }) => entry.detail === 'Bring original notes')).toBe(false));
    } finally {
      await db.crmRecord.deleteMany({ where: { tenantId, id: saved.id } });
    }
  });

  it('publishes only selected lead progress and revokes replaced or expired customer portal links', async () => {
    const api = request(app.getHttpServer());
    const settings = '/api/settings/lead-portal';
    const { body: defaults } = await api.get(settings).set(authorization()).expect(200);
    const profile = { ...defaults, enabled: true, documents: ['Application form'], stages: [
      { name: 'New enquiry', label: 'We have your enquiry', visible: true },
      { name: 'Contacted', label: 'Internal only', visible: false },
    ] };
    await api.put(settings).set(authorization(callerToken)).send(profile).expect(403);
    await api.put(settings).set(authorization()).send(profile).expect(200);
    const { body: lead } = await api.post('/api/records').set(authorization(callerToken))
      .send({ type: 'leads', title: 'Portal applicant', data: { notes: 'Internal note', email: 'portal@example.com' } }).expect(201);
    const staffPath = '/api/records/' + lead.id + '/portal';
    const publicPath = '/public/lead-portal/' + lead.id;
    const linkRequest = { email: false, documents: ['Application form', 'Signed declaration'] };
    const { body: first } = await api.post(staffPath).set(authorization(callerToken)).send(linkRequest).expect(201);
    const token = (link: string) => new URL(link).hash.split('.')[1];
    const { body: shown } = await api.post(publicPath).send({ token: token(first.link) }).expect(200);
    expect(shown).toMatchObject({ steps: [{ label: 'We have your enquiry', status: 'Current' }], documents: linkRequest.documents });
    expect(JSON.stringify(shown)).not.toMatch(/Internal note|Internal only|portal@example.com/);
    await api.post(publicPath).send({ token: 'x'.repeat(43) }).expect(404);
    const { body: newer } = await api.post(staffPath).set(authorization(callerToken)).send(linkRequest).expect(201);
    await api.post(publicPath).send({ token: token(first.link) }).expect(404);
    const row = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'lead-portal-access', identity: lead.id } });
    expect(JSON.stringify(row.data)).not.toContain(token(newer.link));
    await db.crmRecord.update({ where: { id: row.id }, data: { data: { ...row.data as object, expiresAt: new Date(Date.now() - 1000).toISOString() } } });
    await api.post(publicPath).send({ token: token(newer.link) }).expect(404);
    const { body: renewed } = await api.post(staffPath).set(authorization(callerToken)).send(linkRequest).expect(201);
    await api.delete(staffPath).set(authorization(callerToken)).expect(204);
    await api.post(publicPath).send({ token: token(renewed.link) }).expect(404);
  });

  it('collects requested portal files, gates review by lead access and promotes files at conversion', async () => {
    const api = request(app.getHttpServer());
    const settings = '/api/settings/lead-portal';
    const { body: defaults } = await api.get(settings).set(authorization()).expect(200);
    const { body: lead } = await api.post('/api/records').set(authorization())
      .send({ type: 'leads', title: 'Portal upload applicant', data: { email: 'portal-upload@example.com' } }).expect(201);
    const staff = '/api/records/' + lead.id + '/portal';
    const publicPath = '/public/lead-portal/' + lead.id;
    const issue = () => api.post(staff).set(authorization()).send({ email: false, documents: ['Transcript'] }).expect(201);
    const proof = (link: string) => new URL(link).hash.split('.')[1];
    const pdf = Buffer.from('%PDF-1.7\nSynthetic transcript for upload tests');
    const upload = (token: string, category = 'Transcript', file = pdf, name = 'transcript.pdf') =>
      api.post(publicPath + '/upload').field('token', token).field('category', category).attach('file', file, name);
    await api.put(settings).set(authorization()).send({ ...defaults, enabled: true, acceptUploads: false }).expect(200);
    const { body: viewOnly } = await issue();
    await upload(proof(viewOnly.link)).expect(403);
    await api.put(settings).set(authorization()).send({ ...defaults, enabled: true, acceptUploads: true }).expect(200);
    await upload(proof(viewOnly.link)).expect(403);
    const { body: fresh } = await issue();
    const token = proof(fresh.link);
    await upload(proof(viewOnly.link)).expect(404);
    await upload(token, 'Unrequested').expect(400);
    await upload(token, 'Transcript', Buffer.from('not a PDF')).expect(400);
    const responses = await Promise.all([upload(token), upload(token)]);
    expect(responses.map(result => result.status).sort()).toEqual([201, 409]);
    const { body: status } = await api.get(staff).set(authorization()).expect(200);
    const [doc] = status.submissions;
    expect(doc).toMatchObject({ category: 'Transcript', status: 'Pending review', name: 'transcript.pdf' });
    const download = '/api/documents/' + doc.id + '/versions/' + doc.versions[0].id + '?download=1';
    await api.get(staff).set(authorization(callerToken)).expect(404);
    await api.get(download).set(authorization(callerToken)).expect(404);
    await api.get(download).set(authorization()).expect(200).expect('Content-Type', /application\/pdf/);
    const stored = await db.vaultVersion.findUniqueOrThrow({ where: { id: doc.versions[0].id } });
    expect(Buffer.from(stored.encrypted!).includes(pdf)).toBe(false);
    await api.patch('/api/documents/' + doc.id).set(authorization()).send({ status: 'Rejected' }).expect(200);
    await upload(token, 'Transcript', pdf, 'replacement.pdf').expect(201);
    expect(await db.vaultVersion.count({ where: { documentId: doc.id } })).toBe(2);
    const { body: student } = await api.post('/api/records/' + lead.id + '/convert').set(authorization()).expect(201);
    await api.get('/api/documents').set(authorization()).expect(200)
      .expect(({ body }) => expect(body).toContainEqual(expect.objectContaining({ id: doc.id, studentId: student.id, leadId: lead.id })));
    await api.patch('/api/documents/' + doc.id).set(authorization()).send({ status: 'Verified' }).expect(200);
    await api.post(publicPath).send({ token }).expect(200).expect(({ body }) => {
      expect(body.submissions).toEqual([{ category: 'Transcript', status: 'Verified' }]);
      expect(JSON.stringify(body)).not.toContain('replacement.pdf');
    });
    await api.delete(staff).set(authorization()).expect(204);
    await upload(token).expect(404);
  });

  it('sends the private portal link in a WhatsApp template only after consent', async () => {
    const api = request(app.getHttpServer());
    const settings = '/api/settings/lead-portal';
    const { body: previous } = await api.get(settings).set(authorization()).expect(200);
    const send = vi.fn(async () => new Response(null, { status: 200 }));
    const sender = vi.spyOn(app.get(ProviderSettings), 'sender').mockResolvedValue({ token: 'simulated', phoneId: '123456', version: 'v27.0' });
    vi.stubGlobal('fetch', send);
    try {
      const { body: lead } = await api.post('/api/records').set(authorization(callerToken)).send({ type: 'leads', title: 'WhatsApp portal lead', data: { phone: '+12025550123' } }).expect(201);
      const path = `/api/records/${lead.id}/portal`;
      const issue = () => api.post(path).set(authorization(callerToken)).send({ email: false, whatsapp: true, documents: [] });
      await api.put(settings).set(authorization()).send({ ...previous, enabled: true, whatsappTemplate: 'admissions_portal_link', whatsappLanguage: 'en_US' }).expect(200);
      await issue().expect(400);
      expect(send).not.toHaveBeenCalled();
      await api.get(path).set(authorization(callerToken)).expect(200).expect(({ body }) => expect(body).toMatchObject({ canWhatsApp: true }));
      await api.patch(`/api/records/${lead.id}`).set(authorization(callerToken)).send({ data: { whatsappOptIn: true } }).expect(200);
      const { body: result } = await issue().expect(201);
      expect(result.sent).toBe(true);
      expect(send).toHaveBeenCalledExactlyOnceWith('https://graph.facebook.com/v27.0/123456/messages', expect.objectContaining({
        body: JSON.stringify({ messaging_product: 'whatsapp', to: '12025550123', type: 'template', template: {
          name: 'admissions_portal_link', language: { code: 'en_US' }, components: [{ type: 'body', parameters: [{ type: 'text', text: result.link }] }],
        } }),
      }));
      const token = new URL(result.link).hash.split('.')[1];
      await api.post(`/public/lead-portal/${lead.id}`).send({ token }).expect(200);
      await api.get(path).set(authorization(callerToken)).expect(200).expect(({ body }) => expect(body.sentAt).toEqual(expect.any(String)));
    } finally {
      sender.mockRestore(); vi.unstubAllGlobals();
      await api.put(settings).set(authorization()).send(previous).expect(200);
    }
  });

  it('sends sequenced emails once and stops the next step when consent is withdrawn', async () => {
    const api = request(app.getHttpServer());
    const root = '/api/email-sequences';
    const fetch = vi.fn(async () => Response.json({ id: 'mock-sequence-email' }));
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'sequences@example.com');
    vi.stubEnv('RESEND_API_KEY', 'mock-sequence-key');
    vi.stubGlobal('fetch', fetch);
    try {
      const { body: lead } = await api.post('/api/records').set(authorization(callerToken)).send({
        type: 'leads', title: 'Sequence lead', data: { email: 'sequence-guest@example.com', emailOptIn: true },
      }).expect(201);
      const plan = { name: 'Application follow-up', status: 'Active', steps: [
        { subject: 'Application progress', message: 'Please confirm which course you are considering.', delayMinutes: 0 },
        { subject: 'One more step', message: 'Get in touch if you would like help.', delayMinutes: 3 },
      ] };
      await api.post(root).set(authorization(callerToken)).send(plan).expect(403);
      const { body: sequence } = await api.post(root).set(authorization()).send(plan).expect(201);
      const enrollment = root + '/' + sequence.id + '/enrollments';
      const body = { recordIds: [lead.id] };
      await api.post(enrollment).set(authorization()).send(body).expect(201).expect(({ body }) => expect(body.enrolled).toBe(1));
      await api.post(enrollment).set(authorization()).send(body).expect(201).expect(({ body }) => expect(body.enrolled).toBe(0));
      const worker = app.get(EmailSequences);
      await Promise.all([worker.sweep(), worker.sweep()]);
      expect(fetch).toHaveBeenCalledTimes(1);
      await api.patch('/api/records/' + lead.id).set(authorization(callerToken)).send({ data: { emailOptIn: false } }).expect(200);
      const job = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'email-sequence-enrollment', data: { path: ['sequenceId'], equals: sequence.id } } });
      await db.crmRecord.update({ where: { id: job.id }, data: { data: { ...job.data as object, due: new Date().toISOString() } } });
      await worker.sweep();
      expect(fetch).toHaveBeenCalledTimes(1);
      await api.get(enrollment).set(authorization()).expect(200)
        .expect(({ body }) => expect(body).toEqual([expect.objectContaining({ status: 'Skipped', sent: 1, total: 2 })]));
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('sends opted-in appointment reminders through each configured channel once', async () => {
    const due = Date.now() + 59 * 60_000;
    const appointment = await db.crmRecord.create({ data: {
      tenantId, type: 'appointments', title: 'Reminder test', ownerId: callerId,
      data: {
        due: new Date(due).toISOString(), status: 'Scheduled', bookingRemindHour: true, bookingEmail: 'booking-reminder@example.com',
        bookingRemindEmail: true, bookingWhatsappPhone: '+919876543211', bookingWhatsappTemplate: 'appointment_reminder', bookingWhatsappLanguage: 'en',
        bookingTimeZone: 'UTC', bookingTypeName: 'Consultation',
      },
    } });
    const sender = vi.spyOn(app.get(ProviderSettings), 'sender').mockResolvedValue({ token: 'simulated', phoneId: '123456', version: 'v27.0' });
    const send = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ id: 'test-reminder' }));
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'admissions@example.com');
    vi.stubEnv('RESEND_API_KEY', 'simulated-booking-key');
    vi.stubGlobal('fetch', send);
    try {
      const worker = app.get(Workflows);
      await worker['bookingReminders'](appointment, 'booking-reminder@example.com', due);
      await worker['bookingReminders'](appointment, 'booking-reminder@example.com', due);
      expect(send).toHaveBeenCalledTimes(2);
      expect(send.mock.calls.map(([url]) => new URL(url).hostname)).toEqual(['api.resend.com', 'graph.facebook.com']);
      const sentTemplate = JSON.parse(String(send.mock.calls[1][1].body));
      expect(sentTemplate).toMatchObject({ to: '919876543211', template: { name: 'appointment_reminder' } });
      await db.crmRecord.update({ where: { id: appointment.id }, data: { data: { ...appointment.data as object, status: 'Cancelled' } } });
      await worker['bookingReminders'](appointment, 'booking-reminder@example.com', due);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      sender.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('keeps task boards scoped and honours archived stages and approval rules', async () => {
    const api = request(app.getHttpServer());
    const data = {
      defaultBoard: false, archivedBoard: false, startStage: 'start', stageIds: ['start', 'working', 'done'],
      stageNames: ['Intake', 'Preparing', 'Ready'], stageStatuses: ['To do', 'In progress', 'Completed'],
      stageColours: ['#667788', '#526677', '#446655'], archivedStages: [], taskTypes: ['Case review'], taskTags: ['Admissions'],
    };
    const definition = { title: 'Admissions board', type: 'task-board', data };
    await api.post('/api/records').set(authorization(callerToken)).send(definition).expect(403);
    const { body: board } = await api.post('/api/records').set(authorization()).send(definition).expect(201);
    const { body: boards } = await api.get('/api/records?type=task-board').set(authorization(callerToken)).expect(200);
    expect(boards).toContainEqual(expect.objectContaining({ id: board.id }));
    const task = { title: 'Review application', type: 'tasks-workflows', data: {
      boardId: board.id, taskLane: 'start', status: 'To do', taskType: 'Case review', taskTags: ['Admissions'],
    } };
    await api.post('/api/records').set(authorization(callerToken)).send({ ...task, data: { ...task.data, taskTags: ['Unknown'] } }).expect(400);
    const { body: created } = await api.post('/api/records').set(authorization(callerToken)).send(task).expect(201);
    const path = '/api/records/' + created.id;
    await api.patch(path).set(authorization(callerToken)).send({ data: { taskLane: 'working', status: 'In progress' } }).expect(200);
    await api.patch('/api/records/' + board.id).set(authorization()).send({ data: { archivedStages: ['working'] } }).expect(200);
    await api.patch(path).set(authorization(callerToken)).send({ data: { detail: 'Historical stage stays editable' } }).expect(200);
    await api.post('/api/records').set(authorization(callerToken)).send({ ...task, data: { ...task.data, taskLane: 'working', status: 'In progress' } }).expect(400);
    await api.patch(path).set(authorization(callerToken)).send({ data: { status: 'Approval needed', approverId: adminId } }).expect(200);
    await api.patch(path).set(authorization(callerToken)).send({ data: { status: 'Completed', taskLane: 'done' } }).expect(400);
    await api.post(path + '/review').set(authorization()).send({ decision: 'approve' }).expect(200);
    const { body: archived } = await api.patch(path).set(authorization(callerToken)).send({ data: { taskArchived: true } }).expect(200);
    expect(archived.data).toMatchObject({ taskArchived: true, status: 'Completed', taskLane: 'done' });
    await api.patch(path).set(authorization(callerToken)).send({ data: { boardId: '', taskLane: 'done', taskType: '', taskTags: [], taskArchived: false } }).expect(200)
      .expect(({ body }) => expect(body.data).toMatchObject({ boardId: '', status: 'Completed', taskLane: 'done' }));
    await api.patch('/api/records/' + board.id).set(authorization()).send({ data: { archivedBoard: true } }).expect(200);
    await api.post('/api/records').set(authorization(callerToken)).send(task).expect(400);
  });

  it('protects automation credentials and requires a destination before activating a rule', async () => {
    const api = request(app.getHttpServer());
    const config = '/api/settings/integrations/config/zapier';
    const testPath = '/api/settings/integrations/automation/zapier/test';
    const rule = { type: 'automation', title: 'Send missed calls', data: { trigger: 'Call missed', action: 'Send to Zapier', status: 'Active' } };
    await api.post(testPath).expect(401);
    await api.post(testPath).set(authorization(callerToken)).expect(403);
    await api.post(testPath).set(authorization()).expect(503);
    await api.put(config).set(authorization()).send({ AUTOMATION_WEBHOOK_URL: 'https://example.com/webhook' }).expect(400);
    await api.post('/api/records').set(authorization()).send(rule).expect(400);
    const url = 'https://hooks.zapier.com/hooks/catch/123456/mock-key';
    const settings = await api.put(config).set(authorization()).send({ AUTOMATION_WEBHOOK_URL: url }).expect(200);
    expect(settings.body.configuration.zapier).toEqual({ saved: true, values: {}, secrets: ['AUTOMATION_WEBHOOK_URL'] });
    expect(JSON.stringify(settings.body)).not.toContain(url);
    const result = await api.post('/api/records').set(authorization()).send(rule).expect(201);
    await api.patch('/api/records/' + result.body.id).set(authorization()).send({ data: { status: 'Paused' } }).expect(200);
  });

  it('imports Google Ads and external form leads after key verification and deduplicates submissions', async () => {
    const api = request(app.getHttpServer());
    const googleKey = randomUUID();
    const formKey = randomUUID();
    const keySettings = await api.put('/api/settings/integrations/config/google-ads').set(authorization()).send({ GOOGLE_ADS_WEBHOOK_KEY: googleKey }).expect(200);
    expect(JSON.stringify(keySettings.body)).not.toContain(googleKey);
    await api.put('/api/settings/integrations/config/form-capture').set(authorization()).send({ FORM_CAPTURE_KEY: formKey }).expect(200);

    const googleUrl = '/integrations/leads/google-ads/' + tenantId;
    const google = { google_key: googleKey, lead_id: randomUUID(), form_id: 721, campaign_id: '12345678901234567890', user_column_data: [
      { column_id: 'FULL_NAME', string_value: 'Google Applicant' }, { column_id: 'EMAIL', string_value: 'Google@example.com' },
      { column_id: 'EDUCATION_COURSE', string_value: 'Engineering' },
    ] };
    await api.post(googleUrl).send({ ...google, google_key: formKey }).expect(401);
    await api.post(googleUrl).send({ ...google, is_test: true }).expect(200, { accepted: true, test: true });
    const identity = { tenantId, type: 'leads', identity: 'Google Ads:' + google.lead_id };
    expect(await db.crmRecord.count({ where: identity })).toBe(0);
    const numericCampaignId = JSON.stringify(google).replace('"' + google.campaign_id + '"', google.campaign_id);
    await api.post(googleUrl).set('Content-Type', 'application/json').send(numericCampaignId).expect(200);
    await api.post(googleUrl).send(google).expect(200);
    expect(await db.crmRecord.count({ where: identity })).toBe(1);
    expect((await db.crmRecord.findFirstOrThrow({ where: identity })).data).toMatchObject({
      source: 'Google Ads', email: 'google@example.com', course: 'Engineering', sourceFormId: '721', sourceCampaignId: google.campaign_id, callConsent: false,
    });

    const formUrl = '/integrations/leads/forms/' + tenantId;
    const form = { id: randomUUID(), formId: 'admissions', name: 'Form Applicant', phone: '+919876543210', country: 'Canada', consent: true };
    await api.post(formUrl).send(form).expect(401);
    await api.post(formUrl).set('authorization', 'Bearer ' + formKey).send({ ...form, test: true }).expect(200, { accepted: true, test: true });
    for (const formId of ['admissions', 'admissions', 'open-day']) {
      await api.post(formUrl).set('authorization', 'Bearer ' + formKey).send({ ...form, formId }).expect(200);
    }
    const captured = await db.crmRecord.findMany({ where: { tenantId, type: 'leads', data: { path: ['sourceSubmissionId'], equals: form.id } } });
    expect(captured).toHaveLength(2);
    expect(captured[0].data).toMatchObject({ source: 'External form', destination: 'Canada', callConsent: true });
  });

  it('routes signed Meta assets to their chat or lead channel and replies using the workspace sender', async () => {
    const api = request(app.getHttpServer());
    const metaSecret = randomUUID();
    const verify = randomUUID();
    const page = '12345678912';
    const instagram = '12345678913';
    const facebookToken = randomUUID();
    const instagramToken = randomUUID();
    const common = { META_APP_SECRET: metaSecret, META_VERIFY_TOKEN: verify, META_GRAPH_API_VERSION: 'v27.0' };
    const save = await api.put('/api/settings/integrations/config/facebook').set(authorization()).send({ ...common, META_PAGE_ID: page, META_PAGE_ACCESS_TOKEN: facebookToken }).expect(200);
    expect(JSON.stringify(save.body)).not.toContain(facebookToken);
    await api.put('/api/settings/integrations/config/instagram').set(authorization()).send({ ...common, INSTAGRAM_ACCOUNT_ID: instagram, INSTAGRAM_ACCESS_TOKEN: instagramToken }).expect(200);

    const facebookUrl = '/integrations/meta/' + tenantId + '/facebook';
    const instagramUrl = '/integrations/meta/' + tenantId + '/instagram';
    await api.get(facebookUrl).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verify, 'hub.challenge': 'challenge' }).expect(200, 'challenge');
    const receive = (path: string, event: object, secret = metaSecret) => {
      const body = JSON.stringify(event);
      const signature = createHmac('sha256', secret).update(body).digest('hex');
      return api.post(path).set('Content-Type', 'application/json').set('x-hub-signature-256', 'sha256=' + signature).send(body);
    };
    const from = '919876543210';
    const messenger = { sender: { id: from }, message: { mid: randomUUID(), text: 'Facebook enquiry' } };
    const direct = { sender: { id: from }, message: { mid: randomUUID(), text: 'Instagram enquiry' } };
    const adLead = '123456789419';
    const fetchMock = vi.fn(async (url: string) => url.endsWith('?fields=field_data') ? Response.json({ field_data: [
      { name: 'full_name', values: ['Meta Applicant'] }, { name: 'email', values: ['meta@example.com'] },
    ] }) : Response.json({ message_id: 'simulated-meta-reply' }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const envelope = { object: 'page', entry: [{ id: page, messaging: [messenger], changes: [{ field: 'leadgen', value: { leadgen_id: adLead, page_id: page, form_id: '321', ad_id: '654' } }] }] };
      await receive(facebookUrl, envelope, 'invalid').expect(401);
      await receive(facebookUrl, { object: 'page', entry: [{ id: '999', messaging: [messenger] }] }).expect(200);
      expect(await db.crmRecord.count({ where: { tenantId, identity: 'inbound:messenger:' + messenger.message.mid } })).toBe(0);
      await receive(facebookUrl, envelope).expect(200);
      await receive(instagramUrl, { object: 'instagram', entry: [{ id: instagram, messaging: [direct] }] }).expect(200);
      for (const [channel, event, accountId] of [['messenger', messenger, page], ['instagram', direct, instagram]] as const) {
        const record = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'communications', identity: 'inbound:' + channel + ':' + event.message.mid } });
        expect(record.data).toMatchObject({ channel, accountId, recipient: from, message: event.message.text });
        await api.post('/api/messages/social/' + channel).set(authorization()).send({ to: from, text: 'Thanks for your enquiry' }).expect(201);
      }
      const lead = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'leads', identity: 'Meta Ads:' + adLead } });
      expect(lead.data).toMatchObject({ source: 'Meta Ads', sourceFormId: '321', sourceAdId: '654', email: 'meta@example.com' });
      expect(fetchMock).toHaveBeenCalledWith('https://graph.facebook.com/v27.0/' + page + '/messages', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer ' + facebookToken }) }));
      expect(fetchMock).toHaveBeenCalledWith('https://graph.instagram.com/v27.0/' + instagram + '/messages', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer ' + instagramToken }) }));
    } finally { vi.unstubAllGlobals(); }
  });

  it('requires consent and submits a configured MSG91 template only once per request', async () => {
    const api = request(app.getHttpServer());
    const sms = '/api/messages/sms';
    const key = randomUUID();
    await api.get(sms + '/status').expect(401);
    await api.put('/api/settings/integrations/config/sms').set(authorization()).send({ MSG91_AUTH_KEY: key, MSG91_TEMPLATE_ID: 'example-template', MSG91_VARIABLES: 'name' }).expect(200);
    await api.get(sms + '/status').set(authorization(callerToken)).expect(200, { available: true, variables: ['name'] });
    const input = { to: '+919876543210', requestId: randomUUID(), consent: true, variables: { name: 'Test Applicant' } };
    await api.post(sms).set(authorization(callerToken)).send({ ...input, consent: false }).expect(400);
    await api.post(sms).set(authorization(callerToken)).send({ ...input, variables: { mobiles: '12345' } }).expect(400);
    const fetchMock = vi.fn(async () => Response.json({ type: 'success', message: 'mock-msg91-reference' }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const accepted = await api.post(sms).set(authorization(callerToken)).send(input).expect(200);
      await api.post(sms).set(authorization(callerToken)).send(input).expect(200, accepted.body);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith('https://control.msg91.com/api/v5/flow', expect.objectContaining({
        headers: expect.objectContaining({ authkey: key }),
        body: JSON.stringify({ template_id: 'example-template', recipients: [{ mobiles: '919876543210', name: 'Test Applicant' }] }),
      }));
      expect((await db.crmRecord.findUniqueOrThrow({ where: { id: accepted.body.id } })).data).toMatchObject({ channel: 'sms', status: 'Submitted', reference: 'mock-msg91-reference' });
      fetchMock.mockResolvedValueOnce(Response.json({ type: 'error', message: 'mock error' }));
      const rejected = { ...input, requestId: randomUUID() };
      await api.post(sms).set(authorization(callerToken)).send(rejected).expect(502);
      await api.post(sms).set(authorization(callerToken)).send(rejected).expect(409);
    } finally { vi.unstubAllGlobals(); }
  });

  it('connects and sends with Gmail and Microsoft 365 using a one-time admin consent flow', async () => {
    const api = request(app.getHttpServer());
    vi.stubEnv('GOOGLE_EMAIL_CLIENT_ID', 'mock-google-app');
    vi.stubEnv('GOOGLE_EMAIL_CLIENT_SECRET', 'mock-google-secret');
    vi.stubEnv('GOOGLE_EMAIL_REDIRECT_URI', 'http://localhost:5173/email-connect/gmail');
    vi.stubEnv('MICROSOFT_EMAIL_CLIENT_ID', 'mock-microsoft-app');
    vi.stubEnv('MICROSOFT_EMAIL_CLIENT_SECRET', 'mock-microsoft-secret');
    vi.stubEnv('MICROSOFT_EMAIL_REDIRECT_URI', 'http://localhost:5173/email-connect/outlook');
    const refresh = 'mock-mailbox-refresh';
    const call = vi.fn(async (input: string | URL, options?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'oauth2.googleapis.com' || url.hostname === 'login.microsoftonline.com') {
        const body = options?.body as URLSearchParams;
        if (body.get('grant_type') === 'authorization_code') {
          expect(body.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]+$/);
          return Response.json({ access_token: 'mock-mailbox-access', refresh_token: refresh, scope: url.hostname === 'oauth2.googleapis.com' ? 'https://www.googleapis.com/auth/gmail.send' : 'Mail.Send User.Read' });
        }
        expect(body.get('refresh_token')).toBe(refresh);
        return Response.json({ access_token: 'mock-refreshed-access' });
      }
      if (url.hostname === 'openidconnect.googleapis.com') return Response.json({ email: 'google@example.test', email_verified: true });
      if (url.pathname === '/v1.0/me') return Response.json({ mail: 'microsoft@example.test' });
      if (url.hostname === 'gmail.googleapis.com') {
        const mime = Buffer.from(JSON.parse(String(options?.body)).raw, 'base64url').toString();
        expect(mime).toContain('From: google@example.test');
        expect(mime).toContain('To: recipient@example.test');
        return Response.json({ id: 'sent-gmail' });
      }
      expect(url.pathname).toBe('/v1.0/me/sendMail');
      expect(JSON.parse(String(options?.body)).message.toRecipients[0].emailAddress.address).toBe('recipient@example.test');
      return new Response(null, { status: 202, headers: { 'request-id': 'sent-outlook' } });
    });
    vi.stubGlobal('fetch', call);
    const endpoint = '/api/email-connection';
    try {
      await api.post(`${endpoint}/gmail/connect`).set(authorization(callerToken)).expect(403);
      for (const [provider, email] of [['gmail', 'google@example.test'], ['outlook', 'microsoft@example.test']]) {
        const start = await api.post(`${endpoint}/${provider}/connect`).set(authorization()).expect(200);
        const url = new URL(start.body.url);
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        const payload = { code: 'mock-authorized-code', state: url.searchParams.get('state') };
        const other = provider === 'gmail' ? 'outlook' : 'gmail';
        await api.post(`${endpoint}/${other}/complete`).set(authorization()).send(payload).expect(400);
        const completed = await api.post(`${endpoint}/${provider}/complete`).set(authorization()).send(payload).expect(200);
        expect(completed.body.connection).toEqual({ provider, email });
        expect(JSON.stringify(completed.body)).not.toContain(refresh);
        await api.post(`${endpoint}/${provider}/complete`).set(authorization()).send(payload).expect(400);
        const encrypted = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'provider-config', identity: 'email-mailbox' } });
        expect(JSON.stringify(encrypted.data)).not.toContain(refresh);
        const config = await app.get(IntegrationConfig).resolve(tenantId, 'email');
        await expect(deliverEmail({ to: 'recipient@example.test', subject: 'Provider check', text: 'Simulated email' }, config)).resolves.toEqual({ messageId: `sent-${provider}` });
      }
      await api.delete(endpoint).set(authorization()).expect(204);
      expect((await api.get(endpoint).set(authorization()).expect(200)).body.connection).toBeNull();
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('links a Meta-approved WhatsApp number, registers it and enables tenant-scoped replies', async () => {
    const api = request(app.getHttpServer());
    const secret = 'mock-meta-embedded-secret';
    vi.stubEnv('WHATSAPP_EMBEDDED_APP_ID', '101010');
    vi.stubEnv('WHATSAPP_EMBEDDED_CONFIG_ID', '202020');
    vi.stubEnv('WHATSAPP_EMBEDDED_APP_SECRET', secret);
    vi.stubEnv('WHATSAPP_EMBEDDED_API_ORIGIN', 'https://crm.example.test');
    let verification = '';
    const fetch = vi.fn(async (input: string | URL, options?: RequestInit) => {
      const url = new URL(input);
      expect(url.hostname).toBe('graph.facebook.com');
      if (url.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: 'mock-business-token' });
      if (url.pathname.endsWith('/phone_numbers')) return Response.json({ data: [{ id: '404040', status: 'PENDING', display_phone_number: '+91 90000 00000' }] });
      const body = JSON.parse(String(options?.body));
      if (url.pathname.endsWith('/register')) expect(body).toEqual({ messaging_product: 'whatsapp', pin: '123456' });
      else {
        expect(url.pathname.endsWith('/303030/subscribed_apps')).toBe(true);
        expect(body.override_callback_uri).toBe(`https://crm.example.test/integrations/meta/${tenantId}/whatsapp-embedded`);
        verification = body.verify_token;
      }
      return Response.json({ success: true });
    });
    vi.stubGlobal('fetch', fetch);
    const endpoint = '/api/whatsapp-connection';
    try {
      await api.post(`${endpoint}/connect`).set(authorization(callerToken)).expect(403);
      const attempt = await api.post(`${endpoint}/connect`).set(authorization()).expect(200);
      await api.post(`${endpoint}/complete`).set(authorization()).send({ state: attempt.body.state, code: 'mock-meta-code', wabaId: '303030', phoneId: '999999' }).expect(400);
      const valid = await api.post(`${endpoint}/connect`).set(authorization()).expect(200);
      const input = { state: valid.body.state, code: 'mock-meta-code', wabaId: '303030', phoneId: '404040' };
      expect((await api.post(`${endpoint}/complete`).set(authorization()).send(input).expect(200)).body.connection.registered).toBe(false);
      await api.post(`${endpoint}/complete`).set(authorization()).send(input).expect(400);
      await expect(app.get(ProviderSettings).sender(tenantId)).rejects.toThrow('Finish registering');
      await api.post(`${endpoint}/subscribe`).set(authorization()).expect(400);
      await api.post(`${endpoint}/register`).set(authorization()).send({ pin: '123456' }).expect(200)
        .expect(({ body }) => expect(body.connection).toMatchObject({ registered: true, inbound: true }));
      expect((await api.post(`${endpoint}/subscribe`).set(authorization()).expect(200)).body.connection.inbound).toBe(true);
      expect(fetch.mock.calls.filter(([url]) => String(url).includes('/subscribed_apps'))).toHaveLength(1);
      const path = `/integrations/meta/${tenantId}/whatsapp-embedded`;
      await api.get(path).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verification, 'hub.challenge': 'linked' }).expect(200, 'linked');
      const payload = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '303030', changes: [{ field: 'messages', value: { metadata: { phone_number_id: '404040' }, messages: [{ id: 'embedded-test-message', from: '919876543210', type: 'text', text: { body: 'Simulated reply' } }] } }] }] });
      await api.post(path).type('json').set('X-Hub-Signature-256', `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`).send(payload).expect(200);
      expect(await db.crmRecord.count({ where: { tenantId, type: 'communications', identity: 'inbound:whatsapp:embedded-test-message' } })).toBe(1);
    } finally {
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'communications', identity: 'inbound:whatsapp:embedded-test-message' } });
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-whatsapp' } });
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  });

  it('connects WhatsApp Business app numbers from Embedded Signup v5 without registering them again', async () => {
    const api = request(app.getHttpServer());
    const endpoint = '/api/whatsapp-connection';
    vi.stubEnv('WHATSAPP_EMBEDDED_APP_ID', '101010');
    vi.stubEnv('WHATSAPP_EMBEDDED_CONFIG_ID', '202020');
    vi.stubEnv('WHATSAPP_EMBEDDED_APP_SECRET', 'mock-meta-embedded-business');
    vi.stubEnv('WHATSAPP_EMBEDDED_SIGNUP_VERSION', 'v5');
    vi.stubEnv('WHATSAPP_EMBEDDED_API_ORIGIN', 'https://crm.example.test');
    let verifyBusinessApp = false;
    let canSubscribe = false;
    const provider = vi.fn(async (input: string) => {
      const { pathname } = new URL(input);
      switch (pathname.split('/').at(-1)) {
        case 'access_token': return Response.json({ access_token: 'mock-business-app-token' });
        case 'phone_numbers': return Response.json({ data: pathname.includes('/303030/') ? [{ id: '404040', status: 'PENDING', display_phone_number: '+91 90000 00000' }] : [{ id: '505050' }] });
        case '404040': return Response.json({ id: '404040', is_on_biz_app: verifyBusinessApp, platform_type: 'CLOUD_API' });
        case 'subscribed_apps': return canSubscribe ? Response.json({ success: true }) : new Response(null, { status: 503 });
        default: throw new Error('Unexpected Meta operation');
      }
    });
    vi.stubGlobal('fetch', provider);
    try {
      await api.get(endpoint).set(authorization()).expect(200).expect(({ body }) => expect(body).toMatchObject({ configured: true, signupVersion: 'v5' }));
      const begin = async () => (await api.post(`${endpoint}/connect`).set(authorization()).expect(200)).body.state;
      const finish = (state: string) => api.post(`${endpoint}/complete`).set(authorization()).send({ state, code: 'business-app-code', phoneId: '404040', messagingAccountIds: ['303030', '606060'], businessApp: true });
      await finish(await begin()).expect(502);
      verifyBusinessApp = true;
      const result = await finish(await begin()).expect(200);
      expect(result.body).toMatchObject({ repliesPending: true, connection: { businessApp: true, phoneId: '404040', registered: true, inbound: false } });
      await expect(app.get(ProviderSettings).sender(tenantId)).resolves.toMatchObject({ phoneId: '404040' });
      canSubscribe = true;
      await api.post(`${endpoint}/subscribe`).set(authorization()).expect(200).expect(({ body }) => expect(body.connection.inbound).toBe(true));
      expect(provider.mock.calls.some(([url]) => url.includes('/register'))).toBe(false);
    } finally {
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-whatsapp' } });
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  });

  it('connects Facebook and Instagram through account consent and routes only signed events for the chosen accounts', async () => {
    const api = request(app.getHttpServer());
    const endpoint = '/api/meta-channel-connections';
    const facebook = { id: '303033', secret: 'facebook-oauth-test-secret', verify: 'facebook-test-verification' };
    const instagram = { id: '17841400000000031', secret: 'instagram-oauth-test-secret', verify: 'instagram-test-verification' };
    vi.stubEnv('META_CONNECT_API_ORIGIN', 'https://crm.example.test');
    vi.stubEnv('FACEBOOK_CONNECT_APP_ID', '101011');
    vi.stubEnv('FACEBOOK_CONNECT_CONFIG_ID', '202021');
    vi.stubEnv('FACEBOOK_CONNECT_APP_SECRET', facebook.secret);
    vi.stubEnv('FACEBOOK_CONNECT_VERIFY_TOKEN', facebook.verify);
    vi.stubEnv('FACEBOOK_CONNECT_REDIRECT_URI', 'http://localhost:5173/connect/facebook');
    vi.stubEnv('INSTAGRAM_CONNECT_APP_ID', '101012');
    vi.stubEnv('INSTAGRAM_CONNECT_APP_SECRET', 'instagram-oauth-exchange-secret');
    vi.stubEnv('INSTAGRAM_CONNECT_WEBHOOK_SECRET', instagram.secret);
    vi.stubEnv('INSTAGRAM_CONNECT_VERIFY_TOKEN', instagram.verify);
    vi.stubEnv('INSTAGRAM_CONNECT_REDIRECT_URI', 'http://localhost:5173/connect/instagram');
    const primaryPageToken = 'facebook-selected-page-token';
    const instagramToken = 'instagram-long-lived-token';
    const subscriptions: string[] = [];
    let instagramPermissions = 'instagram_business_basic';
    const remote = vi.fn(async (input: string, options?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'api.instagram.com' && url.pathname === '/oauth/access_token') {
        expect(options?.method).toBe('POST');
        expect((options?.body as FormData).get('grant_type')).toBe('authorization_code');
        return Response.json({ data: [{ access_token: 'short-ig-token', permissions: instagramPermissions }] });
      }
      if (url.hostname === 'graph.instagram.com' && url.pathname === '/access_token') return Response.json({ access_token: instagramToken, expires_in: 5183944 });
      if (url.hostname === 'graph.instagram.com' && url.pathname.endsWith('/me')) return new Response(`{"user_id":${instagram.id},"username":"verification_business"}`);
      if (url.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: url.searchParams.has('fb_exchange_token') ? 'facebook-long-user-token' : 'facebook-short-user-token' });
      if (url.pathname.endsWith('/me/permissions')) return Response.json({ data: ['pages_show_list', 'pages_manage_metadata', 'pages_messaging', 'leads_retrieval'].map(permission => ({ permission, status: 'granted' })) });
      if (url.pathname.endsWith('/me/accounts')) return Response.json({ data: [{ id: facebook.id, name: 'Selected CRM Page', access_token: primaryPageToken }, { id: '303034', name: 'Another Page', access_token: 'second-facebook-page-token' }] });
      if (url.pathname.endsWith('/subscribed_apps')) {
        expect(options?.method).toBe('POST');
        subscriptions.push(`${url.hostname}/${url.pathname.split('/').at(-2)}:${url.searchParams.get('subscribed_fields')}`);
        return Response.json({ success: true });
      }
      if (url.pathname.endsWith('/777777')) {
        expect(options?.headers).toMatchObject({ Authorization: `Bearer ${primaryPageToken}` });
        return Response.json({ field_data: [{ name: 'full_name', values: ['OAuth Meta lead'] }] });
      }
      throw new Error('Unexpected provider operation');
    });
    vi.stubGlobal('fetch', remote);
    const begin = async (provider: string) => new URL((await api.post(`${endpoint}/${provider}/connect`).set(authorization()).expect(200)).body.url);
    const complete = (provider: string, url: URL) => api.post(`${endpoint}/${provider}/complete`).set(authorization()).send({ code: 'oauth-test-code', state: url.searchParams.get('state') });
    const inbound = (provider: 'facebook' | 'instagram', secret: string, item: object, sign = true) => {
      const body = JSON.stringify({ object: provider === 'facebook' ? 'page' : 'instagram', entry: [item] });
      return api.post(`/integrations/meta/connected/${provider}`).type('json').set('X-Hub-Signature-256', 'sha256=' + (sign ? createHmac('sha256', secret).update(body).digest('hex') : 'a'.repeat(64))).send(body);
    };
    const incoming = (id: string, mid: string) => ({ id, messaging: [{ sender: { id: '123456' }, message: { mid, text: 'Simulated provider message' } }] });
    try {
      await api.get(endpoint).set(authorization(callerToken)).expect(403);
      const statuses = await api.get(endpoint).set(authorization()).expect(200);
      expect(statuses.body).toHaveLength(2);
      expect(statuses.text).not.toContain(facebook.secret);
      await api.get('/integrations/meta/connected/facebook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': facebook.verify, 'hub.challenge': 'connected' }).expect(200, 'connected');
      const facebookUrl = await begin('facebook');
      expect(facebookUrl.host).toBe('www.facebook.com');
      expect(facebookUrl.searchParams.get('config_id')).toBe('202021');
      const output = await complete('facebook', facebookUrl).expect(200);
      expect(output.body).toMatchObject({ connected: false, pages: [{ id: facebook.id, label: 'Selected CRM Page' }, { id: '303034', label: 'Another Page' }] });
      expect(output.text).not.toContain(primaryPageToken);
      expect(await app.get(IntegrationConfig).metaChannel(tenantId, 'facebook')).toBeUndefined();
      await complete('facebook', facebookUrl).expect(400);
      const select = (pageId: string) => api.post(`${endpoint}/facebook/select`).set(authorization()).send({ pageId, ticket: output.body.ticket });
      await select('999999').expect(400);
      await select(facebook.id).expect(200).expect(({ body }) => expect(body.account).toMatchObject({ id: facebook.id, leads: true, subscribed: true }));
      await select(facebook.id).expect(400);
      await inbound('facebook', facebook.secret, incoming(facebook.id, 'oauth-messenger-message'), false).expect(401);
      await inbound('facebook', facebook.secret, incoming('999999', 'oauth-unmatched-message')).expect(200);
      await inbound('facebook', facebook.secret, { ...incoming(facebook.id, 'oauth-messenger-message'), changes: [{ field: 'leadgen', value: { leadgen_id: '777777', page_id: facebook.id } }] }).expect(200);

      const denied = await begin('instagram');
      expect(denied.host).toBe('www.instagram.com');
      expect(denied.searchParams.get('scope')).toBe('instagram_business_basic,instagram_business_manage_messages');
      await complete('instagram', denied).expect(403);
      instagramPermissions += ',instagram_business_manage_messages';
      await complete('instagram', await begin('instagram')).expect(200).expect(({ body }) => expect(body.account).toMatchObject({ id: instagram.id, label: '@verification_business', subscribed: true }));
      await inbound('instagram', instagram.secret, incoming(instagram.id, 'oauth-instagram-message')).expect(200);
      expect(subscriptions).toEqual([`graph.facebook.com/${facebook.id}:messages,leadgen`, `graph.instagram.com/${instagram.id}:messages`]);
      expect(await db.crmRecord.count({ where: { tenantId, type: 'leads', title: 'OAuth Meta lead' } })).toBe(1);
      const communications = await db.crmRecord.findMany({ where: { tenantId, type: 'communications', identity: { contains: 'oauth-' } }, select: { identity: true } });
      expect(communications.map(row => row.identity).sort()).toEqual(['inbound:instagram:oauth-instagram-message', 'inbound:messenger:oauth-messenger-message']);
      const credentials = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'provider-config', identity: 'meta-channel:instagram' } });
      expect(JSON.stringify(credentials.data)).not.toContain(instagramToken);
      await api.delete(`${endpoint}/instagram`).set(authorization()).expect(204);
      await inbound('instagram', instagram.secret, incoming(instagram.id, 'oauth-after-disconnect')).expect(200);
      expect(await db.crmRecord.count({ where: { tenantId, type: 'communications', identity: 'inbound:instagram:oauth-after-disconnect' } })).toBe(0);
    } finally {
      for (const provider of ['instagram', 'facebook']) await api.delete(`${endpoint}/${provider}`).set(authorization()).expect(204);
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  }, 20_000);

  it('enables provider sign-in from encrypted workspace app setup and preserves tenant-scoped webhooks', async () => {
    const api = request(app.getHttpServer());
    const setup = '/api/settings/integration-apps';
    const admin = authorization();
    const config = app.get(IntegrationConfig);
    const testSecret = 'test-workspace-app-client-secret';
    const igSecret = 'test-workspace-instagram-signature-secret';
    const appIds = { google: '12345-test-workspace.apps.googleusercontent.com', microsoft: randomUUID(), whatsapp: '101018', facebook: '101019', instagram: '101020' };
    const save = (provider: keyof typeof appIds, extra: object = {}) => api.put(`${setup}/${provider}`).set(admin).send({ clientId: appIds[provider], clientSecret: testSecret, ...extra });
    vi.stubEnv('FRONTEND_URL', 'http://localhost:5173');
    for (const key of ['GOOGLE_EMAIL_CLIENT_ID', 'GOOGLE_CALENDAR_CLIENT_ID', 'MICROSOFT_EMAIL_CLIENT_ID', 'FACEBOOK_CONNECT_APP_ID', 'INSTAGRAM_CONNECT_APP_ID', 'WHATSAPP_EMBEDDED_APP_ID']) vi.stubEnv(key, '');
    vi.stubEnv('META_CONNECT_API_ORIGIN', 'https://crm.example.test');
    vi.stubEnv('INSTAGRAM_CONNECT_APP_SECRET', 'simulated-other-app-secret');
    vi.stubEnv('INSTAGRAM_CONNECT_VERIFY_TOKEN', 'simulation-global-verify-token');
    const oauth = (path: string) => api.post(path).set(admin).expect(200).then(response => new URL(response.body.url));
    const instagramAccount = '17841400000000822';
    const remote = vi.fn(async (entry: string | URL, request?: RequestInit) => {
      const url = new URL(entry);
      if (url.hostname === 'oauth2.googleapis.com') {
        const body = request?.body as URLSearchParams;
        expect(body.get('client_id')).toBe(appIds.google);
        expect(body.get('client_secret')).toBe(testSecret);
        return Response.json({ access_token: 'simulated-google-access-token', refresh_token: 'simulated-google-refresh-token', scope: 'https://www.googleapis.com/auth/gmail.send' });
      }
      if (url.hostname === 'openidconnect.googleapis.com') return Response.json({ email: 'gmail-workspace@example.test', email_verified: true });
      if (url.hostname === 'gmail.googleapis.com') return Response.json({ id: 'simulated-sent-email' });
      if (url.hostname === 'api.instagram.com') return Response.json({ data: [{ access_token: 'workspace-ig-short-lived', permissions: 'instagram_business_basic,instagram_business_manage_messages' }] });
      if (url.pathname === '/access_token') return Response.json({ access_token: 'workspace-ig-long-lived', expires_in: 5183944 });
      if (url.pathname.endsWith('/me')) return Response.json({ user_id: instagramAccount, username: 'test_workspace_professional' });
      if (url.pathname.endsWith('/subscribed_apps')) return Response.json({ success: true });
      throw new Error('Unexpected provider request');
    });
    vi.stubGlobal('fetch', remote);
    try {
      await api.get(`${setup}/google`).set(authorization(callerToken)).expect(403);
      await api.put(`${setup}/google`).set(authorization(callerToken)).send({ clientId: appIds.google, clientSecret: testSecret }).expect(403);
      await api.post('/api/email-connection/gmail/connect').set(admin).expect(503);
      const google = await save('google').expect(200);
      expect(google.body).toMatchObject({ hasSecret: true, urls: ['http://localhost:5173/email-connect/gmail', 'http://localhost:5173/google-calendar/callback'] });
      expect(google.text).not.toContain(testSecret);
      await api.put(`${setup}/google`).set(admin).send({ clientId: 'other.apps.googleusercontent.com' }).expect(400);
      await api.put(`${setup}/google`).set(admin).send({ clientId: appIds.google }).expect(200);
      const gmail = await oauth('/api/email-connection/gmail/connect');
      const calendar = await oauth('/api/google-calendar/connect');
      for (const url of [gmail, calendar]) { expect(url.host).toBe('accounts.google.com'); expect(url.searchParams.get('client_id')).toBe(appIds.google); }
      expect(gmail.searchParams.get('redirect_uri')).toBe(google.body.urls[0]);
      expect(calendar.searchParams.get('redirect_uri')).toBe(google.body.urls[1]);
      await api.post('/api/email-connection/gmail/complete').set(admin).send({ state: gmail.searchParams.get('state'), code: 'simulated-gmail-code' }).expect(200)
        .expect(({ body }) => expect(body.connection).toEqual({ provider: 'gmail', email: 'gmail-workspace@example.test' }));
      await expect(deliverEmail({ to: 'recipient@example.test', subject: 'Workspace mail simulation', text: 'This is a test' }, await config.resolve(tenantId, 'email'))).resolves.toEqual({ messageId: 'simulated-sent-email' });
      const replacement = '12345-another-app.apps.googleusercontent.com';
      await save('google', { clientId: replacement, clientSecret: 'replacement-app-client-secret' }).expect(200);
      expect((await oauth('/api/email-connection/gmail/connect')).searchParams.get('client_id')).toBe(replacement);
      await expect(deliverEmail({ to: 'recipient@example.test', subject: 'Existing mailbox simulation', text: 'This is a test' }, await config.resolve(tenantId, 'email'))).resolves.toEqual({ messageId: 'simulated-sent-email' });

      await save('microsoft').expect(200);
      const microsoft = await oauth('/api/email-connection/outlook/connect');
      expect(microsoft.host).toBe('login.microsoftonline.com');
      expect(microsoft.searchParams.get('client_id')).toBe(appIds.microsoft);
      await save('whatsapp').expect(400);
      await save('whatsapp', { configId: '202028' }).expect(200);
      await api.get('/api/whatsapp-connection').set(admin).expect(200).expect(({ body }) => expect(body).toMatchObject({ configured: true, appId: appIds.whatsapp, configId: '202028' }));
      await api.post('/api/whatsapp-connection/connect').set(admin).expect(200);
      await save('facebook', { configId: '202029' }).expect(200);
      const facebook = await oauth('/api/meta-channel-connections/facebook/connect');
      expect(facebook.host).toBe('www.facebook.com');
      expect(facebook.searchParams.get('client_id')).toBe(appIds.facebook);
      expect(facebook.searchParams.get('config_id')).toBe('202029');
      const instagramSetup = await save('instagram', { webhookSecret: igSecret }).expect(200);
      const instagram = await oauth('/api/meta-channel-connections/instagram/connect');
      expect(instagram.host).toBe('www.instagram.com');
      expect(instagram.searchParams.get('client_id')).toBe(appIds.instagram);
      expect(instagramSetup.text).not.toContain(igSecret);
      const callback = new URL(instagramSetup.body.callback).pathname;
      expect(callback).toBe(`/integrations/meta/${tenantId}/instagram-app`);
      await api.get(callback).query({ 'hub.mode': 'subscribe', 'hub.verify_token': instagramSetup.body.verifyToken, 'hub.challenge': 'verified' }).expect(200, 'verified');
      await api.post('/api/meta-channel-connections/instagram/complete').set(admin).send({ state: instagram.searchParams.get('state'), code: 'simulated-workspace-code' }).expect(200)
        .expect(({ body }) => expect(body.account).toMatchObject({ id: instagramAccount, subscribed: true }));
      const deliver = (endpoint: string, secret: string, mid: string) => {
        const body = JSON.stringify({ object: 'instagram', entry: [{ id: instagramAccount, messaging: [{ sender: { id: '123456' }, message: { mid, text: 'Simulated workspace event' } }] }] });
        return api.post(endpoint).type('json').set('X-Hub-Signature-256', `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`).send(body);
      };
      await deliver(callback, testSecret, 'workspace-app-bad-signature').expect(401);
      await deliver('/integrations/meta/connected/instagram', 'simulated-other-app-secret', 'workspace-app-wrong-route').expect(200);
      await deliver(callback, igSecret, 'workspace-app-accepted').expect(200);
      const events = await db.crmRecord.findMany({ where: { tenantId, type: 'communications', identity: { startsWith: 'inbound:instagram:workspace-app-' } }, select: { identity: true } });
      expect(events).toEqual([{ identity: 'inbound:instagram:workspace-app-accepted' }]);
      const credentials = await db.crmRecord.findMany({ where: { tenantId, type: 'provider-config', identity: { startsWith: 'oauth-application:' } }, select: { data: true } });
      expect(credentials).toHaveLength(5);
      expect(JSON.stringify(credentials)).not.toContain(testSecret);
      expect(JSON.stringify(credentials)).not.toContain(igSecret);
      const other = await db.tenant.create({ data: { name: 'OAuth isolation check' } });
      try { expect(await config.oauthApplication(other.id, 'google')).toBeUndefined(); }
      finally { await db.tenant.delete({ where: { id: other.id } }); }
    } finally {
      await api.delete('/api/email-connection').set(admin).expect(204);
      await api.delete('/api/meta-channel-connections/instagram').set(admin).expect(204);
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-config', identity: { startsWith: 'oauth-application:' } } });
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  }, 20_000);

  it('connects Google Calendar securely and synchronizes Meet appointments through rescheduling and cancellation', async () => {
    const api = request(app.getHttpServer());
    const root = '/api/google-calendar';
    const realId = 'calendar@example.com';
    const redirect = 'http://localhost:5173/google-calendar/callback';
    vi.stubEnv('GOOGLE_CALENDAR_CLIENT_ID', 'test-client-id');
    vi.stubEnv('GOOGLE_CALENDAR_CLIENT_SECRET', 'test-client-secret');
    vi.stubEnv('GOOGLE_CALENDAR_REDIRECT_URI', redirect);
    const events = new Map<string, Record<string, unknown>>();
    const pendingConferences = new Set<string>();
    const updates: { method: string; url: URL; body: Record<string, unknown> }[] = [];
    let loseInsertResponse = true;
    const fetchMock = vi.fn(async (input: string, options: RequestInit = {}) => {
      const url = new URL(input);
      const method = options.method || 'GET';
      if (url.hostname === 'oauth2.googleapis.com') {
        const data = options.body as URLSearchParams;
        return data.get('grant_type') === 'authorization_code'
          ? Response.json({ access_token: 'test-access', refresh_token: 'test-refresh-secret' })
          : Response.json({ access_token: 'renewed-access' });
      }
      expect(url.hostname).toBe('www.googleapis.com');
      if (url.pathname.endsWith('/calendars/primary')) return Response.json({ id: realId, summary: 'Admissions meetings', conferenceProperties: { allowedConferenceSolutionTypes: ['hangoutsMeet'] } });
      if (url.pathname.endsWith('/freeBusy')) {
        const body = JSON.parse(String(options.body));
        expect(body.items).toEqual([{ id: realId }]);
        const date = body.timeMin.slice(0, 10);
        return Response.json({ calendars: { [realId]: { busy: [{ start: date + 'T09:00:00Z', end: date + 'T09:30:00Z' }] } } });
      }
      const path = '/calendar/v3/calendars/' + encodeURIComponent(realId) + '/events';
      expect(url.pathname.startsWith(path)).toBe(true);
      const eventId = url.pathname.slice(path.length + 1);
      const body = options.body ? JSON.parse(String(options.body)) as Record<string, unknown> : {};
      if (method !== 'GET') updates.push({ method, url, body });
      if (method === 'POST') {
        const id = String(body.id);
        const created = { ...body, htmlLink: 'https://calendar.google.com/calendar/event?eid=test',
          conferenceData: { createRequest: { status: { statusCode: 'pending' } } } };
        events.set(id, created);
        pendingConferences.add(id);
        if (loseInsertResponse) { loseInsertResponse = false; throw new Error('Connection dropped after insert'); }
        return Response.json(created);
      }
      const event = events.get(eventId);
      if (!event) return new Response(null, { status: 404 });
      if (method === 'DELETE') {
        events.delete(eventId);
        return new Response(null, { status: 204 });
      }
      if (method === 'PATCH') {
        const updated = { ...event, ...body };
        events.set(eventId, updated);
        return Response.json(updated);
      }
      if (pendingConferences.delete(eventId)) {
        events.set(eventId, { ...event, hangoutLink: 'https://meet.google.com/abc-defg-hij',
          conferenceData: { createRequest: { status: { statusCode: 'success' } } } });
      }
      return Response.json(event);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await api.post(root + '/connect').set(authorization(callerToken)).expect(403);
      await api.get(root + '/status').set(authorization()).expect(200).expect(response => {
        expect(response.body).toMatchObject({ configured: true, connected: false, redirectUri: redirect });
      });
      const begin = await api.post(root + '/connect').set(authorization()).send({ checkAvailability: true }).expect(200);
      const auth = new URL(begin.body.url);
      const state = auth.searchParams.get('state');
      expect(auth.hostname).toBe('accounts.google.com');
      expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
      expect(auth.searchParams.get('scope')).toContain('calendar.events.freebusy');
      await api.post(root + '/complete').set(authorization()).send({ code: 'test-code', state: 'x'.repeat(43) }).expect(400);
      const complete = await api.post(root + '/complete').set(authorization()).send({ code: 'test-code', state }).expect(200);
      expect(complete.body).toMatchObject({ connected: true, calendar: 'Admissions meetings', supportsMeet: true, supportsFreeBusy: true });
      expect(JSON.stringify(complete.body)).not.toContain('test-refresh-secret');
      const saved = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'provider-config', identity: 'google-calendar' } });
      expect(JSON.stringify(saved.data)).not.toContain('test-refresh-secret');
      await api.post(root + '/complete').set(authorization()).send({ code: 'test-code', state }).expect(400);
      const { body: busyPage } = await api.post('/api/booking-pages').set(authorization()).send({
        name: 'Google availability', slug: 'google-availability', enabled: true, hostIds: [adminId], timeZone: 'UTC',
        noticeHours: 0, windowDays: 14, days: Array.from({ length: 7 }, () => ({ enabled: true, start: '09:00', end: '11:00', breaks: [] })),
        types: [{ id: 'review', name: 'Review', enabled: true, duration: 30, buffer: 0, modes: ['Phone call'], location: '', colour: '#547160', questions: [] }],
        syncGoogle: false, respectGoogleBusy: true, remindDay: false, remindHour: false,
      }).expect(201);
      const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
      const bookingPath = '/public/bookings/' + busyPage.id + '/google-availability';
      const { body: slots } = await api.get(bookingPath + '/slots?date=' + date + '&typeId=review').expect(200);
      expect(slots).toContain(date + 'T09:30:00.000Z');
      expect(slots).not.toContain(date + 'T09:00:00.000Z');
      await api.post(bookingPath).send({ requestId: randomUUID(), typeId: 'review', date, start: date + 'T09:00:00.000Z',
        mode: 'Phone call', name: 'External conflict guest', email: 'calendar-test@example.com', phone: '+919000000001', answers: {} }).expect(409);

      const appointment = { title: 'Counselling meeting', type: 'appointments', data: {
        status: 'Scheduled', due: '2030-05-20T10:00:00+05:30', googleCalendar: true, googleMeet: true, guestEmail: 'guest@example.com',
        notes: 'Private CRM note', googleMeetUrl: 'https://example.com/forged',
      } };
      await api.post('/api/records').set(authorization()).send({ ...appointment, data: { ...appointment.data, endsAt: '2030-05-20T09:00:00+05:30' } }).expect(400);
      const created = await api.post('/api/records').set(authorization()).send(appointment).expect(201);
      expect(created.body.data.googleCalendarStatus).toBe('Sync needed');
      expect(created.body.data.googleMeetUrl).toBeUndefined();
      expect(updates[0].body).toMatchObject({
        start: { dateTime: '2030-05-20T04:30:00.000Z' }, end: { dateTime: '2030-05-20T05:00:00.000Z' },
        conferenceData: { createRequest: { conferenceSolutionKey: { type: 'hangoutsMeet' } } }, attendees: [{ email: 'guest@example.com' }],
      });
      expect(JSON.stringify(updates[0].body)).not.toContain('Private CRM note');
      expect(updates[0].url.searchParams.get('sendUpdates')).toBe('all');
      const path = '/api/records/' + created.body.id;
      await api.post(path + '/google-calendar').set(authorization(callerToken)).expect(404);
      const recovered = await api.post(path + '/google-calendar').set(authorization()).expect(200);
      expect(recovered.body.data).toMatchObject({ googleCalendarStatus: 'Synced', googleMeetUrl: 'https://meet.google.com/abc-defg-hij' });
      expect(updates).toHaveLength(1);
      const moved = await api.patch(path).set(authorization()).send({ data: { due: '2030-05-21T10:00:00+05:30' } }).expect(200);
      expect(moved.body.data.googleMeetUrl).toBe(recovered.body.data.googleMeetUrl);
      expect(updates[1].body.start).toEqual({ dateTime: '2030-05-21T04:30:00.000Z' });
      expect(updates[1].body.conferenceData).toBeUndefined();
      const cancelled = await api.patch(path).set(authorization()).send({ data: { status: 'Cancelled' } }).expect(200);
      expect(cancelled.body.data).toMatchObject({ googleCalendarStatus: 'Removed from Google', googleMeetUrl: '' });
      expect(updates[2].method).toBe('DELETE');
      expect(events.size).toBe(0);
      await api.patch(path).set(authorization()).send({ data: { status: 'Scheduled' } }).expect(200);
      expect(updates[3].body.id).not.toBe(updates[0].body.id);
      await api.delete(root + '/connection').set(authorization()).expect(204);
      await api.get(root + '/status').set(authorization()).expect(200).expect(response => expect(response.body.connected).toBe(false));
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('validates access and transactionally converts a lead exactly once', async () => {
    const api = request(app.getHttpServer());
    await api.get('/api/records').expect(401);
    await api.get('/api/records').set(authorization(partnerToken)).expect(403);
    await api.post('/api/records').set(authorization()).send({ title: '' }).expect(400);
    const data = { email: 'conversion@example.com', status: 'New enquiry', ownerId: callerId };
    const lead = await api.post('/api/records').set(authorization()).send({ type: 'leads', title: 'Conversion test', data }).expect(201);
    const result = await api.post(`/api/records/${lead.body.id}/convert`).set(authorization(callerToken)).expect(201);
    expect(result.body.data).toMatchObject({ email: data.email, leadId: lead.body.id, status: 'Counselling' });
    await api.post(`/api/records/${lead.body.id}/convert`).set(authorization()).expect(409);
    await api.post('/api/records').set(authorization()).send({ type: 'student', title: 'Duplicate', data: { email: data.email.toUpperCase() } }).expect(409);
    await api.post('/api/records').set(authorization()).send({ type: 'student', title: 'Other student', data: { email: 'other@example.com' } }).expect(201);
    const list = await api.get('/api/records?type=student').set(authorization(callerToken)).expect(200);
    expect(list.body.map((row: { title: string }) => row.title)).toEqual(['Conversion test']);
  });

  it('limits application shares to their folder and records external access and staff comments', async () => {
    const api = request(app.getHttpServer());
    const add = (type: string, title: string, data: object) => api.post('/api/records').set(authorization()).send({ type, title, data }).expect(201);
    const student = (await add('student', 'Share test student', { email: 'application-share@example.com' })).body;
    const university = (await add('universities', 'Share test university', {})).body;
    const application = (await add('applications', 'Share test application', { studentId: student.id, universityId: university.id })).body;
    const file = Buffer.from('%PDF-1.5 folder fixture');
    const general = await api.post('/api/documents').set(authorization()).field('studentId', student.id).attach('file', file, 'general.pdf').expect(201);
    const upload = await api.post('/api/documents/links').set(authorization()).send({ studentId: student.id, applicationId: application.id, permission: 'upload', hours: 1 }).expect(201);
    await api.post(`/public/documents/${upload.body.token}/upload`).field('category', 'Transcript').attach('file', file, 'transcript.pdf').expect(201);
    const view = await api.post('/api/documents/links').set(authorization()).send({ studentId: student.id, applicationId: application.id, permission: 'view', hours: 1, recipientEmail: 'recipient@example.com' }).expect(201);
    const path = `/public/documents/${view.body.token}`;
    await api.post(path).send({}).expect(201, { verificationRequired: true });
    await api.post(`${path}/files/${general.body.versions[0].id}`).send({}).expect(403);
    let code = '';
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'admissions@example.com');
    vi.stubEnv('RESEND_API_KEY', 'simulated-otp-key');
    const deliver = vi.fn(async (_url: string, options: RequestInit) => {
      const email = JSON.parse(String(options.body));
      expect(email.to).toEqual(['recipient@example.com']);
      code = email.text.match(/\b\d{6}\b/)?.[0] || '';
      return Response.json({ id: 'simulated-otp-email' });
    });
    vi.stubGlobal('fetch', deliver);
    try {
      await api.post(`${path}/code`).send({}).expect(200, { sent: true });
      await api.post(`${path}/code`).send({}).expect(429);
      expect(deliver).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
    await api.post(`${path}/verify`).send({ code: code === '654321' ? '000000' : '654321' }).expect(403);
    const verified = await api.post(`${path}/verify`).send({ code }).expect(200);
    await api.post(`${path}/verify`).send({ code }).expect(403);
    const credentials = { access: verified.body.access };
    const list = await api.post(path).send(credentials).expect(201);
    expect(list.body.items.map((row: { name: string }) => row.name)).toEqual(['transcript.pdf']);
    const [doc] = list.body.items;
    await api.post(`${path}/files/${general.body.versions[0].id}`).send(credentials).expect(404);
    await api.post(`${path}/files/${doc.versions[0].id}`).send(credentials).expect(201);
    const events = await api.get(`/api/documents/links/${view.body.id}/activity`).set(authorization()).expect(200);
    expect(events.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'view', targetId: doc.id }), expect.objectContaining({ action: 'verified' })]));
    const comments = `/api/documents/${doc.id}/comments`;
    await api.post(comments).set(authorization()).send({ body: 'Confirm the grading scale.' }).expect(201);
    const thread = await api.get(comments).set(authorization()).expect(200);
    expect(thread.body).toEqual([expect.objectContaining({ authorName: 'Verification admin', body: 'Confirm the grading scale.' })]);
    await api.get(comments).set(authorization(callerToken)).expect(404);
    await api.delete(`/api/documents/links/${view.body.id}`).set(authorization()).expect(204);
    await api.post(path).send(credentials).expect(404);
  });

  it('converts a phone-only enquiry and prevents a duplicate phone-only profile', async () => {
    const api = request(app.getHttpServer());
    const lead = await api.post('/api/records').set(authorization()).send({ type: 'leads', title: 'WhatsApp prospect', data: { phone: '+919876543231', source: 'WhatsApp', status: 'New enquiry' } }).expect(201);
    const student = await api.post(`/api/records/${lead.body.id}/convert`).set(authorization()).expect(201);
    expect(student.body.data).toMatchObject({ phone: '+919876543231', leadId: lead.body.id, status: 'Counselling' });
    await api.post('/api/records').set(authorization()).send({ type: 'student', title: 'Duplicate phone', data: { phone: '+91 98765 43231' } }).expect(409);
  });

  it('enforces individual area restrictions and records an assigned approver’s decision', async () => {
    const api = request(app.getHttpServer());
    const task = await api.post('/api/records').set(authorization()).send({ type: 'tasks-workflows', title: 'Review proof of funds', data: { status: 'Approval needed', approverId: adminId, ownerId: callerId } }).expect(201);
    const path = `/api/records/${task.body.id}`;
    await api.patch(path).set(authorization(callerToken)).send({ data: { status: 'Completed' } }).expect(400);
    await api.post(`${path}/review`).set(authorization(callerToken)).send({ decision: 'approve' }).expect(403);
    await api.post(`${path}/comments`).set(authorization(callerToken)).send({ body: 'Updated evidence is attached.' }).expect(201);
    await api.post(`${path}/review`).set(authorization()).send({ decision: 'approve' }).expect(200, { status: 'Completed' });
    const timeline = await api.get(`${path}/timeline`).set(authorization(callerToken)).expect(200);
    expect(timeline.body).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'approve' }), expect.objectContaining({ detail: 'Updated evidence is attached.' })]));
    await api.patch(`/api/users/${callerId}`).set(authorization()).send({ accessRestrictions: ['students', 'documents', 'communications'] }).expect(200);
    try {
      await api.get('/api/records?type=student').set(authorization(callerToken)).expect(200, []);
      await api.get('/api/documents').set(authorization(callerToken)).expect(403);
      await api.post('/api/messages/email').set(authorization(callerToken)).send({ to: 'student@example.com', subject: 'Test', text: 'Test' }).expect(403);
    } finally {
      await api.patch(`/api/users/${callerId}`).set(authorization()).send({ accessRestrictions: [] }).expect(200);
    }
  });

  it('captures a website lead, posts an automatic chat reply, and synchronizes staff messages', async () => {
    const api = request(app.getHttpServer());
    const options = await api.put('/api/website').set(authorization()).send({ leadForm: true, chat: true, ownerId: callerId }).expect(200);
    const path = `/public/website/${options.body.key}`;
    const lead = { id: randomUUID(), name: 'Website enquiry', email: 'website-intake@example.com' };
    await api.post(`${path}/lead`).send(lead).expect(202);
    await api.post(`${path}/lead`).send(lead).expect(202);
    const leads = await api.get('/api/records?type=leads').set(authorization(callerToken)).expect(200);
    expect(leads.body.filter((row: { title: string }) => row.title === lead.name)).toHaveLength(1);
    await api.post('/api/records').set(authorization()).send({ type: 'auto-reply', title: 'Intake greeting', data: { status: 'Active', channel: 'Website', keyword: 'intake', message: 'We can help with the next intake.' } }).expect(201);
    const started = await api.post(`${path}/chat/start`).send({ name: 'Website visitor', message: 'When is the next intake?' }).expect(201);
    const credentials = { access: started.body.access };
    const thread = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'website-thread', title: 'Website visitor' } });
    await api.post('/api/website/reply').set(authorization(callerToken)).send({ threadId: thread.id, message: 'The next intake opens on Monday.' }).expect(201);
    const history = await api.post(`${path}/chat/history`).send(credentials).expect(200);
    expect(history.body.map((row: { message: string }) => row.message)).toEqual(['When is the next intake?', 'We can help with the next intake.', 'The next intake opens on Monday.']);
    await api.post(`${path}/chat/history`).send({ access: randomBytes(32).toString('base64url') }).expect(404);
  });

  it('computes quote and invoice totals from line items and protects paid invoice amounts', async () => {
    const api = request(app.getHttpServer());
    const items = [
      { id: 'counselling', title: 'Counselling', description: 'Extended session', quantity: '2.5', unitPrice: '999.95', discount: '10', tax: '18' },
      { id: 'materials', title: 'Materials', description: '', quantity: '3', unitPrice: '12.34', discount: '0', tax: '0' },
    ];
    const data = { billingName: 'Example customer', billingEmail: 'ACCOUNTS@EXAMPLE.COM', billingLines: JSON.stringify(items), amount: 1, currency: 'INR' };
    const { body: quote } = await api.post('/api/records').set(authorization()).send({ type: 'quote', title: 'Line item quote', data: { ...data, status: 'Draft' } }).expect(201);
    expect(quote.data).toMatchObject({ amount: 2691.89, billingSubtotal: 2536.9, billingDiscount: 249.99, billingTax: 404.98, billingEmail: 'accounts@example.com' });
    const { body: invoice } = await api.post('/api/records').set(authorization()).send({ type: 'sales-finance', title: 'Line item invoice', data: { ...data, status: 'Issued' } }).expect(201);
    await api.post('/api/records').set(authorization()).send({ type: 'payment', title: 'Line item deposit', data: { invoiceId: invoice.id, amount: 100, status: 'Received' } }).expect(201);
    const path = `/api/records/${invoice.id}`;
    await api.patch(path).set(authorization()).send({ data: { billingLines: JSON.stringify([{ ...items[0], quantity: '1.5' }, items[1]]) } }).expect(400);
    const { body: amended } = await api.patch(path).set(authorization()).send({ data: { notes: 'Deposit received' } }).expect(200);
    expect(amended.data).toMatchObject({ amount: 2691.89, received: 100, outstanding: 2591.89, status: 'Partially paid' });
    await api.patch(`/api/records/${quote.id}`).set(authorization()).send({ data: { billingLines: JSON.stringify([{ ...items[0], unitPrice: '1.001' }]) } }).expect(400);
  });

  it('assigns unique document numbers and freezes profile fields on issued records', async () => {
    const api = request(app.getHttpServer());
    const profile = { businessName: 'Example Education', businessAddress: 'Example street', taxRegistration: 'TEST-24', accent: '#344455', quotePrefix: 'QT', invoicePrefix: 'EDU', padding: 5 };
    const settings = '/api/billing-profile';
    await api.put(settings).set(authorization(callerToken)).send(profile).expect(403);
    await api.put(settings).set(authorization()).send(profile).expect(200);
    const draft = { type: 'sales-finance', title: 'Numbered invoice', data: { billingName: 'Customer', amount: 50, currency: 'INR', status: 'Draft', documentNumber: 'client-supplied' } };
    const { body: invoice } = await api.post('/api/records').set(authorization()).send(draft).expect(201);
    expect(invoice.data.documentNumber).toBeUndefined();
    const path = `/api/records/${invoice.id}`;
    const [issued, concurrent] = await Promise.all([
      api.patch(path).set(authorization()).send({ data: { status: 'Issued' } }).expect(200),
      api.post('/api/records').set(authorization()).send({ ...draft, data: { ...draft.data, status: 'Issued' } }).expect(201),
    ]);
    expect(issued.body.data).toMatchObject({ documentNumber: expect.stringMatching(/^EDU-\d{5}$/), issuerName: profile.businessName, issuerAddress: profile.businessAddress, issuerTaxId: profile.taxRegistration, documentAccent: profile.accent });
    expect(concurrent.body.data.documentNumber).not.toBe(issued.body.data.documentNumber);
    await api.put(settings).set(authorization()).send({ ...profile, businessName: 'Updated Education', invoicePrefix: 'NEW' }).expect(200);
    const { body: amended } = await api.patch(path).set(authorization()).send({ data: { notes: 'Updated note', documentNumber: 'fake', issuerName: 'Fake issuer' } }).expect(200);
    expect(amended.data).toMatchObject({ documentNumber: issued.body.data.documentNumber, issuerName: profile.businessName });
    const { body: next } = await api.post('/api/records').set(authorization()).send({ ...draft, data: { ...draft.data, status: 'Issued' } }).expect(201);
    expect(next.data).toMatchObject({ documentNumber: expect.stringMatching(/^NEW-\d{5}$/), issuerName: 'Updated Education' });
  });

  it('emails invoice reminders once on configured days and stops after payment', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/billing-profile';
    const { body: settings } = await api.get(path).set(authorization()).expect(200);
    const due = '2035-06-10';
    const { body: invoice } = await api.post('/api/records').set(authorization()).send({
      type: 'sales-finance', title: 'Scheduled invoice reminder', data: { billingName: 'Test account', billingEmail: 'reminder@example.com', amount: 600, currency: 'INR', status: 'Issued', due },
    }).expect(201);
    const send = vi.fn(async () => Response.json({ id: 'mock-invoice-reminder' }));
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'test-invoices@example.com');
    vi.stubEnv('RESEND_API_KEY', 'mock-invoice-reminder-key');
    vi.stubGlobal('fetch', send);
    try {
      const reminders = app.get(InvoiceReminders);
      const onDueDate = Date.parse(due + 'T12:00:00Z');
      await reminders.sweep(onDueDate);
      expect(send).not.toHaveBeenCalled();
      await api.put(path).set(authorization()).send({ ...settings, invoiceReminderEnabled: true, invoiceReminderDays: [0, 7] }).expect(200);
      await Promise.all([reminders.sweep(onDueDate), reminders.sweep(onDueDate)]);
      expect(send).toHaveBeenCalledTimes(1);
      await api.post('/api/records').set(authorization()).send({ type: 'payment', title: 'Paid in full', data: { invoiceId: invoice.id, amount: 600, status: 'Received' } }).expect(201);
      await reminders.sweep(Date.parse('2035-06-17T12:00:00Z'));
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await api.put(path).set(authorization()).send(settings).expect(200);
      vi.unstubAllGlobals(); vi.unstubAllEnvs();
    }
  });

  it('sends a saved quote to its confirmed billing recipient once', async () => {
    const api = request(app.getHttpServer());
    const { body: quote } = await api.post('/api/records').set(authorization()).send({ type: 'quote', title: 'Quote for email', data: { billingName: 'Example Customer', billingEmail: 'document@example.com', amount: 45, currency: 'INR', status: 'Draft' } }).expect(201);
    const send = `/api/billing-documents/${quote.id}/send`;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.resend.com/emails');
      expect(JSON.parse(String(init.body))).toMatchObject({ to: ['document@example.com'], subject: expect.stringMatching(/^Quote \w+-\d+/), text: expect.stringContaining('Total INR 45.00') });
      return Response.json({ id: 'mock-quote-delivery' });
    });
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'billing@example.com');
    vi.stubEnv('RESEND_API_KEY', 'simulated-provider-key');
    vi.stubGlobal('fetch', fetch);
    try {
      await api.post(send).set(authorization(callerToken)).send({ email: 'document@example.com' }).expect(403);
      await api.post(send).set(authorization()).send({ email: 'other@example.com' }).expect(400);
      await api.post(send).set(authorization()).send({ email: 'document@example.com' }).expect(200, { status: 'Sent' });
      await api.post(send).set(authorization()).send({ email: 'document@example.com' }).expect(200, { status: 'Sent' });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((await db.crmRecord.findUniqueOrThrow({ where: { id: quote.id } })).data).toMatchObject({ status: 'Sent', documentNumber: expect.stringMatching(/^\w+-\d+$/) });
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('generates, cancels and reconciles Razorpay links without creating duplicate payments', async () => {
    const api = request(app.getHttpServer());
    const secret = 'simulated-webhook-secret';
    const connection = '/api/settings/integrations/config/razorpay';
    const { body: settings } = await api.put(connection).set(authorization()).send({ RAZORPAY_KEY_ID: 'rzp_test_Example', RAZORPAY_KEY_SECRET: 'simulated-key', RAZORPAY_WEBHOOK_SECRET: secret }).expect(200);
    expect(settings.configuration.razorpay.values).toEqual({ RAZORPAY_KEY_ID: 'rzp_test_Example' });
    const { body: lead } = await api.post('/api/records').set(authorization()).send({ type: 'leads', title: 'Payment workflow lead', data: { status: 'Contacted' } }).expect(201);
    const { body: rule } = await api.post('/api/records').set(authorization()).send({ type: 'automation', title: 'After payment', data: { status: 'Active', trigger: 'Invoice paid', action: 'Change the linked lead stage', targetLeadStage: 'Qualified' } }).expect(201);
    const { body: invoice } = await api.post('/api/records').set(authorization()).send({ type: 'sales-finance', title: 'Razorpay invoice', data: { leadId: lead.id, amount: 195, currency: 'INR', status: 'Issued' } }).expect(201);
    const path = `/api/invoices/${invoice.id}/payment-link`;
    const links = new Map<string, { id: string; amount: number; currency: string; reference_id: string; status: string; short_url: string }>();
    const fetch = vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://api.razorpay.com');
      const reference = url.searchParams.get('reference_id');
      if (reference) return Response.json({ payment_links: [...links.values()].filter(item => item.reference_id === reference) });
      if (url.pathname === '/v1/payment_links') {
        const data = JSON.parse(String(init.body));
        expect(data).toMatchObject({ amount: 19500, currency: 'INR', accept_partial: false, notify: { email: false, sms: false } });
        const id = `plink_Test${links.size + 1}`;
        const link = { id, amount: data.amount, currency: data.currency, reference_id: data.reference_id, status: 'created', short_url: `https://rzp.io/rzp/${id}` };
        links.set(id, link);
        return Response.json(link);
      }
      const [, , , id, action] = url.pathname.split('/');
      const stored = links.get(id)!;
      if (action === 'cancel') stored.status = 'cancelled';
      return Response.json(stored);
    });
    vi.stubGlobal('fetch', fetch);
    try {
      await api.post(path).set(authorization(callerToken)).expect(403);
      const first = await api.post(path).set(authorization()).expect(200);
      const repeat = await api.post(path).set(authorization()).expect(200);
      expect(repeat.body.data.paymentLink).toBe(first.body.data.paymentLink);
      expect(links.size).toBe(1);
      await api.patch(`/api/records/${invoice.id}`).set(authorization()).send({ data: { amount: 196 } }).expect(400);
      await api.post('/api/records').set(authorization()).send({ type: 'payment', title: 'Manual payment', data: { invoiceId: invoice.id, amount: 1, status: 'Received' } }).expect(400);
      await api.post(`${path}/cancel`).set(authorization()).expect(200);
      const second = await api.post(path).set(authorization()).expect(200);
      const remote = links.get(second.body.data.razorpayLinkId)!;
      expect(links.size).toBe(2);
      const payload = (amount: number) => JSON.stringify({ event: 'payment_link.paid', payload: { payment_link: { entity: { ...remote, status: 'paid' } }, payment: { entity: { id: 'pay_TestPaid', amount, currency: 'INR', status: 'captured', created_at: Math.floor(Date.now() / 1000) } } } });
      const deliver = (body: string, signature = createHmac('sha256', secret).update(body).digest('hex')) => api.post(`/integrations/razorpay/${tenantId}`).set('X-Razorpay-Signature', signature).type('json').send(body);
      await deliver(payload(19500), 'a'.repeat(64)).expect(403);
      await deliver(payload(19400)).expect(400);
      await Promise.all([deliver(payload(19500)).expect(200), deliver(payload(19500)).expect(200)]);
      const receipts = await db.crmRecord.findMany({ where: { tenantId, type: 'payment', identity: 'razorpay:pay_TestPaid' } });
      expect(receipts).toHaveLength(1);
      expect(receipts[0].data).toMatchObject({ invoiceId: invoice.id, verifiedProvider: 'Razorpay', amount: 195 });
      expect((await db.crmRecord.findUniqueOrThrow({ where: { id: invoice.id } })).data).toMatchObject({ status: 'Paid', received: 195, outstanding: 0, razorpayState: 'paid' });
      const workflows = app.get(Workflows);
      await workflows['automate'](tenantId);
      await workflows['automate'](tenantId);
      expect((await db.crmRecord.findUniqueOrThrow({ where: { id: lead.id } })).data).toMatchObject({ status: 'Qualified' });
      expect(await db.crmRecord.count({ where: { tenantId, type: 'automation-run', identity: { startsWith: `${rule.id}:${invoice.id}:` } } })).toBe(1);
      await api.patch(`/api/records/${receipts[0].id}`).set(authorization()).send({ data: { amount: 1 } }).expect(400);
    } finally { vi.unstubAllGlobals(); }
  });

  it('reconciles signed Razorpay partial and full refunds once, including refunds received before payment', async () => {
    const api = request(app.getHttpServer());
    const secret = 'refund-webhook-secret-for-tests';
    await api.put('/api/settings/integrations/config/razorpay').set(authorization()).send({
      RAZORPAY_KEY_ID: 'rzp_test_RefundExample', RAZORPAY_KEY_SECRET: 'mock-refund-key', RAZORPAY_WEBHOOK_SECRET: secret,
    }).expect(200);
    const { body: partner } = await api.post('/api/records').set(authorization()).send({ type: 'partners', title: 'Refund test partner', data: { status: 'Active', commission: 10 } }).expect(201);
    const { body: invoice } = await api.post('/api/records').set(authorization()).send({ type: 'sales-finance', title: 'Refund test invoice', data: { billingName: 'Refund test customer', amount: 100, currency: 'INR', status: 'Issued', partnerId: partner.id } }).expect(201);
    const originalAmount = 10000;
    const payment = { id: 'pay_RefundTest', amount: originalAmount, currency: 'INR', status: 'captured', captured: true, created_at: Math.floor(Date.now() / 1000) };
    const link = { id: 'plink_RefundTest', amount: originalAmount, currency: 'INR', status: 'created', short_url: 'https://rzp.io/rzp/refund-test' };
    const send = (payload: object, signed = true) => {
      const body = JSON.stringify(payload);
      const signature = signed ? createHmac('sha256', secret).update(body).digest('hex') : 'a'.repeat(64);
      return api.post(`/integrations/razorpay/${tenantId}`).set('X-Razorpay-Signature', signature).type('json').send(body);
    };
    const refundEvent = (id: string, amount: number, processed = true) => ({ event: processed ? 'refund.processed' : 'refund.created', payload: {
      refund: { entity: { id, payment_id: payment.id, amount, currency: 'INR', status: 'processed' } }, payment: { entity: payment },
    } });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (new URL(url).origin !== 'https://api.razorpay.com') throw new Error('Unexpected network request');
      return init.method === 'GET' ? Response.json({ payment_links: [] }) : Response.json({ ...link, reference_id: JSON.parse(String(init.body)).reference_id });
    }));
    try {
      const { body: issued } = await api.post(`/api/invoices/${invoice.id}/payment-link`).set(authorization()).expect(200);
      const original = { event: 'payment_link.paid', payload: { payment_link: { entity: { ...link, reference_id: issued.data.razorpayReference, status: 'paid' } }, payment: { entity: payment } } };
      const first = refundEvent('rfnd_Initial', 2500);
      await send(first, false).expect(403);
      await send(refundEvent('rfnd_NotProcessed', 500, false)).expect(200);
      await Promise.all([send(first).expect(200), send(first).expect(200)]);
      await send(original).expect(200);
      const current = async (id: string) => (await db.crmRecord.findUniqueOrThrow({ where: { id } })).data;
      const receipt = await db.crmRecord.findUniqueOrThrow({ where: { tenantId_type_identity: { tenantId, type: 'payment', identity: `razorpay:${payment.id}` } } });
      expect(receipt.data).toMatchObject({ status: 'Received', amount: 100, refundedAmount: 25 });
      expect(await current(invoice.id)).toMatchObject({ status: 'Partially paid', received: 75, outstanding: 25 });
      const commission = await db.crmRecord.findUniqueOrThrow({ where: { tenantId_type_identity: { tenantId, type: 'commission', identity: `payment:${receipt.id}` } } });
      expect(commission.data).toMatchObject({ amount: 7.5, status: 'Pending' });
      await api.patch(`/api/records/${commission.id}`).set(authorization()).send({ data: { status: 'Paid' } }).expect(200);
      await send(refundEvent('rfnd_Excess', 8000)).expect(400);
      const second = refundEvent('rfnd_Another', 5000);
      await Promise.all([send(second).expect(200), send(second).expect(200)]);
      expect(await current(invoice.id)).toMatchObject({ status: 'Partially paid', received: 25, outstanding: 75 });
      expect(await current(commission.id)).toMatchObject({ status: 'Recovery due', amount: 2.5, paidAmount: 7.5 });
      await send(refundEvent('rfnd_Last', 2500)).expect(200);
      expect(await current(receipt.id)).toMatchObject({ status: 'Refunded', amount: 100, refundedAmount: 100 });
      expect(await current(invoice.id)).toMatchObject({ status: 'Issued', received: 0, outstanding: 100 });
      expect(await current(commission.id)).toMatchObject({ status: 'Recovery due', amount: 0, paidAmount: 7.5 });
      await send(original).expect(200);
      expect(await db.crmRecord.count({ where: { tenantId, type: 'razorpay-refund' } })).toBe(3);
    } finally { vi.unstubAllGlobals(); }
  });

  it('activates a staff invitation with its saved role and area restrictions', async () => {
    const api = request(app.getHttpServer());
    const email = `${randomUUID()}@example.com`;
    const fields = { name: 'Invited staff', email, branch: 'Chennai', department: 'Admissions', role: 'CALLER', accessRestrictions: ['voice'], delivery: 'link' };
    await api.post('/api/users/invitations').set(authorization(callerToken)).send(fields).expect(403);
    const { body: issue } = await api.post('/api/users/invitations').set(authorization()).send(fields).expect(200);
    const [id, token] = new URL(issue.url).hash.slice(1).split('.');
    const path = `/public/staff-invites/${id}`;
    await api.post(`${path}/details`).send({ token: '0'.repeat(43) }).expect(404);
    await api.post(`${path}/details`).send({ token }).expect(200).expect(({ body }) => expect(body).toMatchObject({ email, name: fields.name }));
    const accept = () => api.post(`${path}/accept`).send({ token, password });
    const responses = await Promise.all([accept(), accept()]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 404]);
    const { body: login } = await api.post('/auth/login').send({ email, password }).expect(200);
    await api.get('/auth/me').set(authorization(login.token)).expect(200).expect(({ body }) => expect(body).toMatchObject({ role: 'CALLER', branch: 'Chennai', department: 'Admissions', accessRestrictions: ['voice'] }));
    await api.post('/api/users/invitations').set(authorization()).send(fields).expect(409);
  });

  it('applies agent role access and records approval decisions without storing prompts', async () => {
    const api = request(app.getHttpServer());
    const { body: agent } = await api.post('/api/records').set(authorization()).send({ type: 'ai-agent', title: 'Review agent', data: { status: 'Active', review: true, accessMode: 'Admins and managers' } }).expect(201);
    const input = { agentId: agent.id, prompt: 'Example prompt should not appear in activity', consent: true };
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: 'Draft response for review' } }] }));
    vi.stubEnv('AI_API_URL', 'https://api.openai.com/v1/chat/completions');
    vi.stubEnv('AI_MODEL', 'mock-chat-model');
    vi.stubGlobal('fetch', fetch);
    try {
      await api.post('/api/ai/assist').set(authorization(callerToken)).send(input).expect(403);
      expect(fetch).not.toHaveBeenCalled();
      await api.patch(`/api/records/${agent.id}`).set(authorization()).send({ data: { accessMode: 'All AI-enabled staff' } }).expect(200);
      await api.post('/api/ai/assist').set(authorization(callerToken)).send(input).expect(200, { result: 'Draft response for review' });
      const path = `/api/ai/activity?status=${encodeURIComponent('Pending review')}&agent=${agent.id}`;
      const { body: activity } = await api.get(path).set(authorization()).expect(200);
      expect(activity).toEqual([expect.objectContaining({ title: 'Review agent', canReview: true, data: expect.objectContaining({ status: 'Pending review', result: 'Draft response for review' }) })]);
      expect(JSON.stringify(activity)).not.toContain(input.prompt);
      const decision = `/api/ai/activity/${activity[0].id}`;
      await api.patch(decision).set(authorization(callerToken)).send({ status: 'Approved' }).expect(403);
      await api.patch(decision).set(authorization()).send({ status: 'Approved', note: 'Checked directions' }).expect(200);
      await api.patch(decision).set(authorization()).send({ status: 'Returned' }).expect(409);
      await api.get(`/api/ai/activity?status=Approved&agent=${agent.id}`).set(authorization(callerToken)).expect(200).expect(({ body }) => expect(body[0].data).toMatchObject({ status: 'Approved', note: 'Checked directions' }));
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('transcribes a permitted assistant recording with consent and rejects invalid uploads', async () => {
    const api = request(app.getHttpServer());
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
      expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
      expect((options.body as FormData).get('model')).toBe('gpt-transcribe');
      return Response.json({ text: 'I need the next intake date.' });
    });
    vi.stubEnv('AI_REALTIME_KEY', 'mock-transcription-key');
    vi.stubGlobal('fetch', fetch);
    try {
      const record = (bytes: Buffer, consent: string) => api.post('/api/ai/voice').set(authorization(callerToken)).field('consent', consent).attach('audio', bytes, { filename: 'recording.webm', contentType: 'audio/webm' });
      const webm = Buffer.from('1a45dfa301234567', 'hex');
      await record(webm, 'false').expect(400);
      await record(Buffer.from('fake audio'), 'true').expect(400);
      await record(webm, 'true').expect(200, { text: 'I need the next intake date.' });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('runs matching workflow branches, resumes waits and keeps actions single-use', async () => {
    const api = request(app.getHttpServer());
    const planSteps = JSON.stringify([
      { kind: 'branch', field: 'Priority', equals: 'Urgent', yes: [{ kind: 'task', title: 'Workflow task', dueIn: 30 }, { kind: 'wait', minutes: 5 }, { kind: 'stage', stage: 'Qualified' }], no: [{ kind: 'notification', title: 'Workflow notification' }] },
    ]);
    const definition = { type: 'automation', title: 'Test multistep workflow', data: { status: 'Active', trigger: 'Lead created', ownerId: callerId, planMode: 'workflow', planSteps } };
    await api.post('/api/records').set(authorization()).send({ ...definition, data: { ...definition.data, planSteps: '[{"kind":"wait","minutes":0}]' } }).expect(400);
    const { body: rule } = await api.post('/api/records').set(authorization()).send(definition).expect(201);
    const lead = async (title: string, priority: string) => (await api.post('/api/records').set(authorization()).send({ type: 'leads', title, data: { status: 'Contacted', priority, ownerId: callerId } }).expect(201)).body;
    const urgent = await lead('Urgent workflow lead', 'Urgent');
    const regular = await lead('Normal workflow lead', 'Normal');
    const workers = app.get(Workflows);
    await workers['automate'](tenantId);
    const runs = await db.crmRecord.findMany({ where: { tenantId, type: 'automation-run', data: { path: ['ruleId'], equals: rule.id } } });
    const waiting = runs.find(row => (row.data as { recordId: string }).recordId === urgent.id)!;
    expect(waiting.data).toMatchObject({ status: 'Waiting', history: ['Priority matched Urgent', 'Create task Workflow task', 'Wait 5 minutes'] });
    expect(runs.find(row => (row.data as { recordId: string }).recordId === regular.id)?.data).toMatchObject({ status: 'Completed', history: ['Priority did not match Urgent', 'Notify owner Workflow notification'] });
    await db.crmRecord.update({ where: { id: waiting.id }, data: { data: { ...(waiting.data as object), nextAt: new Date(Date.now() - 1000).toISOString() } } });
    await Promise.all([workers['automate'](tenantId), workers['automate'](tenantId)]);
    expect((await db.crmRecord.findUniqueOrThrow({ where: { id: urgent.id } })).data).toMatchObject({ status: 'Qualified' });
    expect((await db.crmRecord.findUniqueOrThrow({ where: { id: waiting.id } })).data).toMatchObject({ status: 'Completed' });
    expect(await db.crmRecord.count({ where: { tenantId, type: 'tasks-workflows', title: 'Workflow task' } })).toBe(1);
    expect(await db.crmRecord.count({ where: { tenantId, type: 'notification', title: 'Workflow notification' } })).toBe(1);
    await api.patch(`/api/records/${rule.id}`).set(authorization()).send({ data: { status: 'Paused' } }).expect(200);
  });

  it('runs audience-filtered workflows only for matching record owners and lead details', async () => {
    const api = request(app.getHttpServer());
    const base = '/api/records';
    const { body: tag } = await api.post(base).set(authorization()).send({ type: 'lead-tag', title: 'Priority outreach', data: {} }).expect(201);
    const values = { status: 'Active', trigger: 'Lead created', planMode: 'workflow', planSteps: JSON.stringify([{ kind: 'task', title: 'Audience task', dueIn: 30 }]),
      planAudience: JSON.stringify({ owner: callerId, source: 'Website', stage: 'Contacted', priority: 'Urgent', tag: tag.id }) };
    const { body: rule } = await api.post(base).set(authorization()).send({ type: 'automation', title: 'Website outreach', data: values }).expect(201);
    const data = { ownerId: callerId, source: 'Website', status: 'Contacted', priority: 'Urgent', tagIds: [tag.id] };
    const { body: matching } = await api.post(base).set(authorization()).send({ type: 'leads', title: 'Audience match', data }).expect(201);
    const { body: unmatched } = await api.post(base).set(authorization()).send({ type: 'leads', title: 'Audience miss', data: { ...data, source: 'Other' } }).expect(201);
    await app.get(Workflows)['automate'](tenantId);
    const runs = await db.crmRecord.findMany({ where: { tenantId, type: 'automation-run', data: { path: ['ruleId'], equals: rule.id } }, select: { data: true } });
    expect(runs).toContainEqual({ data: expect.objectContaining({ recordId: matching.id, status: 'Completed' }) });
    expect(runs).toContainEqual({ data: expect.objectContaining({ recordId: unmatched.id, status: 'Skipped' }) });
    await api.patch(base + '/' + rule.id).set(authorization()).send({ data: { status: 'Paused' } }).expect(200);
  });

  it('delivers workflow steps once and halts the remaining steps when delivery is uncertain', async () => {
    const api = request(app.getHttpServer());
    const definition = { type: 'automation', title: 'External delivery and follow-up', data: { status: 'Active', trigger: 'Lead created', planMode: 'workflow',
      planAudience: JSON.stringify({ source: 'External workflow verification' }), planSteps: JSON.stringify([
        { kind: 'stage', stage: 'Contacted' }, { kind: 'delivery', destination: 'google-sheets' }, { kind: 'task', title: 'Check delivered lead', dueIn: 30 },
      ]) } };
    const save = () => api.post('/api/records').set(authorization()).send(definition);
    await save().expect(400);
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await api.put('/api/settings/integrations/config/google-sheets').set(authorization()).send({
      SHEETS_SPREADSHEET_ID: 'test-workflow-sheet', SHEETS_TAB: 'Leads', SHEETS_CLIENT_EMAIL: 'sheets@example.com',
      SHEETS_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    }).expect(200);
    const { body: rule } = await save().expect(201);
    const add = async (title: string) => (await api.post('/api/records').set(authorization()).send({ type: 'leads', title,
      data: { status: 'New enquiry', source: 'External workflow verification', ownerId: callerId, email: 'workflow-hidden@example.com' } }).expect(201)).body;
    const successful = await add('Confirmed delivery');
    const uncertain = await add('Uncertain delivery');
    const append = vi.fn(async (row: unknown[]) => new Response(null, { status: row[5] === successful.id ? 200 : 502 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'sheet-access' });
      if (!url.startsWith('https://sheets.googleapis.com/')) throw new Error('Unexpected network request');
      return append(JSON.parse(String(options.body)).values[0]);
    }));
    try {
      const workers = app.get(Workflows);
      await Promise.all([workers['automate'](tenantId), workers['automate'](tenantId)]);
      await workers['automate'](tenantId);
      await workers['automate'](tenantId);
      const runs = await db.crmRecord.findMany({ where: { tenantId, type: 'automation-run', data: { path: ['ruleId'], equals: rule.id } } });
      const ok = runs.find(run => (run.data as { recordId: string }).recordId === successful.id);
      expect(ok?.data).toMatchObject({ status: 'Completed' });
      expect(runs.find(run => (run.data as { recordId: string }).recordId === uncertain.id)?.data).toMatchObject({ status: 'Needs review' });
      expect(append).toHaveBeenCalledTimes(2);
      expect(append).toHaveBeenCalledWith([`${ok?.id}:1`, false, 'Lead created', expect.any(String), rule.id, successful.id,
        'leads', successful.title, 'Contacted', successful.id]);
      expect(await db.crmRecord.count({ where: { tenantId, type: 'tasks-workflows', title: 'Check delivered lead' } })).toBe(1);
    } finally {
      vi.unstubAllGlobals();
      await api.patch(`/api/records/${rule.id}`).set(authorization()).send({ data: { status: 'Paused' } }).expect(200);
    }
  });

  it('validates saved custom reports and scopes them to the report owner', async () => {
    const api = request(app.getHttpServer());
    const config = { reportKind: 'builder', metric: 'First response (minutes)', group: 'Owner', chart: 'Bar', split: '', period: 'custom', from: '2026-01-01', to: '2026-03-31', ownerFilter: callerId, stage: '', archived: false };
    const create = (data: typeof config) => api.post('/api/records').set(authorization(callerToken)).send({ type: 'report-dashboard', title: 'First response in Q1', data });
    await create({ ...config, to: '2025-12-31' }).expect(400);
    await create({ ...config, chart: 'Unknown' }).expect(400);
    const { body: report } = await create(config).expect(201);
    expect(report.ownerId).toBe(callerId);
    expect(report.data.ownerFilter).toBe(callerId);
    const { body: other } = await api.get('/api/records?type=report-dashboard').set(authorization()).expect(200);
    expect(other).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: report.id })]));
    await api.patch(`/api/records/${report.id}`).set(authorization(callerToken)).send({ data: { reportKind: '' } }).expect(400);
    const { body: leadField } = await api.post('/api/records').set(authorization()).send({ type: 'lead-field', title: 'Custom report category', data: {
      kind: 'Dropdown', status: 'Active', options: ['Local', 'International'],
    } }).expect(201);
    const reportPath = '/api/records/' + report.id;
    await api.patch(reportPath).set(authorization(callerToken)).send({ data: { group: 'Custom lead field', customField: randomUUID() } }).expect(400);
    await api.patch(reportPath).set(authorization(callerToken)).send({ data: { group: 'Custom lead field', customField: leadField.id } }).expect(200);
    await api.patch(`/api/records/${report.id}`).set(authorization(callerToken)).send({ data: { archived: true } }).expect(200);
  });

  it('shares multi-report dashboard definitions with scoped viewers and preserves owner-only editing', async () => {
    const api = request(app.getHttpServer());
    const record = '/api/records';
    const report = { id: randomUUID(), title: 'Last month', metric: 'New leads', group: 'Source', chart: 'Bar', split: '', period: '30', from: '', to: '', ownerFilter: '', stage: '', results: ['example private value'] };
    const board = { type: 'report-board', title: 'Shared intake', data: { shared: false, archived: false, widgets: JSON.stringify([report, { ...report, id: randomUUID(), group: 'Date', title: 'Daily leads' }]) } };
    await api.post(record).set(authorization()).send({ ...board, data: { ...board.data, widgets: JSON.stringify([report, report]) } }).expect(400);
    const { body: created } = await api.post(record).set(authorization()).send(board).expect(201);
    const path = record + '/' + created.id;
    const list = record + '?type=report-board';
    expect(JSON.parse(created.data.widgets)).toHaveLength(2);
    expect(created.data.widgets).not.toContain('example private value');
    await api.get(list).set(authorization(callerToken)).expect(200, []);
    await api.patch(path).set(authorization()).send({ data: { shared: true } }).expect(200);
    await api.get(list).set(authorization(callerToken)).expect(200)
      .expect(({ body }) => expect(body).toEqual([expect.objectContaining({ id: created.id, ownerId: adminId })]));
    await api.patch(path).set(authorization(callerToken)).send({ title: 'Take over' }).expect(403);
    await api.get(list).set(authorization(partnerToken)).expect(403);
    await api.patch(path).set(authorization()).send({ data: { archived: true } }).expect(200);
    await api.get(list).set(authorization(callerToken)).expect(200, []);
  });

  it('validates lead values and keeps monthly forecast targets scoped to the member', async () => {
    const api = request(app.getHttpServer());
    const config = { probabilities: [{ stage: 'Qualified', percent: 75 }], targets: [{ ownerId: callerId, month: '2026-10', currency: 'INR', amount: 15000 }, { ownerId: adminId, month: '2026-10', currency: 'USD', amount: 200 }], version: null };
    await api.put('/api/forecast').set(authorization(callerToken)).send(config).expect(403);
    await api.put('/api/forecast').set(authorization()).send({ ...config, targets: [config.targets[0], config.targets[0]] }).expect(400);
    await api.put('/api/forecast').set(authorization()).send(config).expect(200);
    await api.put('/api/forecast').set(authorization()).send(config).expect(409);
    await api.get('/api/forecast').set(authorization(callerToken)).expect(200).expect(({ body }) => expect(body.targets).toEqual([config.targets[0]]));
    await api.get('/api/forecast').set(authorization(partnerToken)).expect(403);
    const save = (forecastDate: string) => api.post('/api/records').set(authorization(callerToken)).send({ type: 'leads', title: 'Lead value', data: { status: 'Qualified', forecastAmount: 500, forecastCurrency: 'INR', forecastDate } });
    await save('').expect(400);
    await save('2026-10-05').expect(201);
  });

  it('activates partners once and gates subordinate invitations on the current parent permission', async () => {
    const api = request(app.getHttpServer());
    const email = `${randomUUID()}@example.com`;
    const { body: parent } = await api.post('/api/records').set(authorization()).send({ type: 'partners', title: 'Portal partner', data: { email, status: 'Active', kind: 'Vendor', allowSubpartners: true } }).expect(201);
    const create = (id: string) => `/api/partners/${id}/invitation`;
    const parse = (url: string) => {
      const [id, token] = new URL(url).hash.slice(1).split('.');
      return { path: `/public/partner-invites/${id}`, token, id };
    };
    await api.post(create(parent.id)).set(authorization(callerToken)).send({ delivery: 'link' }).expect(403);
    const { body: prior } = await api.post(create(parent.id)).set(authorization()).send({ delivery: 'link' }).expect(200);
    const { body: next } = await api.post(create(parent.id)).set(authorization()).send({ delivery: 'link' }).expect(200);
    const old = parse(prior.url);
    const active = parse(next.url);
    const stored = await db.crmRecord.findUniqueOrThrow({ where: { id: active.id } });
    expect(JSON.stringify(stored.data)).not.toContain(active.token);
    await api.post(`${old.path}/details`).send({ token: old.token }).expect(404);
    await api.post(`${active.path}/details`).send({ token: active.token }).expect(200).expect(({ body }) => expect(body).toMatchObject({ name: 'Portal partner', email }));
    const accept = () => api.post(`${active.path}/accept`).send({ token: active.token, password });
    const responses = await Promise.all([accept(), accept()]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 404]);
    const { body: login } = await api.post('/auth/login').send({ email, password }).expect(200);
    const auth = authorization(login.token);
    await api.get('/api/records').set(auth).expect(403);
    await api.get('/api/partners/subpartners').set(auth).expect(200, { parents: [{ id: parent.id, title: 'Portal partner' }], subpartners: [] });
    const subEmail = `${randomUUID()}@example.com`;
    const subInput = { delivery: 'link', name: 'Sub-partner', email: subEmail };
    const subPath = `/api/partners/${parent.id}/subpartners/invitation`;
    await api.post(subPath).set(authorization(partnerToken)).send(subInput).expect(403);
    const { body: invitation } = await api.post(subPath).set(auth).send(subInput).expect(200);
    const child = parse(invitation.url);
    await api.patch(`/api/records/${parent.id}`).set(authorization()).send({ data: { allowSubpartners: false } }).expect(200);
    await api.post(`${child.path}/accept`).send({ token: child.token, password }).expect(404);
    await api.post(subPath).set(auth).send(subInput).expect(403);
    await api.patch(`/api/records/${parent.id}`).set(authorization()).send({ data: { allowSubpartners: true } }).expect(200);
    await api.post(`${child.path}/accept`).send({ token: child.token, password }).expect(200);
    await api.get('/api/partners/subpartners').set(auth).expect(200).expect(({ body }) => expect(body.subpartners).toEqual([expect.objectContaining({ name: 'Sub-partner', status: 'Active' })]));
    const { body: joined } = await api.post('/auth/login').send({ email: subEmail, password }).expect(200);
    await api.get('/api/partners/subpartners').set(authorization(joined.token)).expect(200, { parents: [], subpartners: [] });
  });

  it('calculates a partner commission per payment and flags recovery after a paid commission is refunded', async () => {
    const api = request(app.getHttpServer());
    const add = async (type: string, title: string, data: object) => (await api.post('/api/records').set(authorization()).send({ type, title, data }).expect(201)).body;
    const student = await add('student', 'Finance test', { email: 'finance-workflow@example.com' });
    const partner = await add('partners', 'Partner commission test', { commission: 15, status: 'Active' });
    const invoice = await add('sales-finance', 'Invoice workflow test', { studentId: student.id, partnerId: partner.id, amount: 120, currency: 'INR', status: 'Issued' });
    const payment = await add('payment', 'Partial invoice payment', { invoiceId: invoice.id, amount: 100, status: 'Received' });
    const commission = await db.crmRecord.findUniqueOrThrow({ where: { tenantId_type_identity: { tenantId, type: 'commission', identity: `payment:${payment.id}` } } });
    expect(commission.data).toMatchObject({ amount: 15, status: 'Pending', calculated: true });
    await api.patch(`/api/records/${commission.id}`).set(authorization()).send({ data: { status: 'Paid' } }).expect(200);
    await api.patch(`/api/records/${payment.id}`).set(authorization()).send({ data: { status: 'Refunded' } }).expect(200);
    expect((await db.crmRecord.findUniqueOrThrow({ where: { id: commission.id } })).data).toMatchObject({ status: 'Recovery due', paidAmount: 15 });
    expect((await db.crmRecord.findUniqueOrThrow({ where: { id: invoice.id } })).data).toMatchObject({ status: 'Issued', outstanding: 120 });
  });

  it('uses the workspace partner invitation template and gives a partner access only to their commissions', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/partners/invitation-template';
    const template = { subject: 'Join {{workspace}}', body: 'Welcome {{partner}}. Activate here {{invitationLink}}' };
    await api.get(path).set(authorization(partnerToken)).expect(403);
    await api.put(path).set(authorization()).send({ ...template, body: 'Missing activation link' }).expect(400);
    await api.put(path).set(authorization()).send(template).expect(200, template);
    const email = `${randomUUID()}@example.com`;
    const { body: partner } = await api.post('/api/records').set(authorization()).send({ type: 'partners', title: 'Test partner', data: { email, status: 'Active' } }).expect(201);
    const { name } = await db.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const send = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://api.resend.com/emails');
      expect(JSON.parse(String(init.body))).toMatchObject({ to: [email], subject: `Join ${name}`, text: expect.stringContaining('Welcome Test partner. Activate here ') });
      return Response.json({ id: 'partner-invitation-test' });
    });
    vi.stubEnv('RESEND_API_KEY', 'mock-partner-sender');
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'Workspace <workspace@example.com>');
    vi.stubGlobal('fetch', send);
    try {
      const { body: invitation } = await api.post(`/api/partners/${partner.id}/invitation`).set(authorization()).send({ delivery: 'email' }).expect(200);
      expect(invitation.status).toBe('Email sent');
      expect(send).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(send.mock.calls[0][1].body)).text).toContain(invitation.url);
      const [id, token] = new URL(invitation.url).hash.slice(1).split('.');
      await api.post(`/public/partner-invites/${id}/accept`).send({ token, password }).expect(200);
      const { body: login } = await api.post('/auth/login').send({ email, password }).expect(200);
      const create = (partnerId: string) => db.crmRecord.create({ data: { tenantId, type: 'commission', title: 'Internal reference', data: {
        partnerId, amount: 100, paidAmount: 25, currency: 'INR', status: 'Pending', invoiceId: 'internal-invoice', studentId: 'internal-student',
      } } });
      const commission = await create(partner.id);
      await create('unrelated-partner');
      const commissions = '/api/partner/commissions';
      await api.get(commissions).set(authorization(partnerToken)).expect(200, []);
      await api.get(commissions).set(authorization(callerToken)).expect(403);
      await api.get(commissions).set(authorization(login.token)).expect(200, [{ id: commission.id, date: commission.createdAt.toISOString(), amount: 100, paid: 25, currency: 'INR', status: 'Pending' }]);
      const stored = await db.crmRecord.findUniqueOrThrow({ where: { id: partner.id } });
      await db.crmRecord.update({ where: { id: partner.id }, data: { data: { ...(stored.data as object), status: 'Inactive' } } });
      await api.get(commissions).set(authorization(login.token)).expect(200, []);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  });

  it('sends a queued broadcast to opted-in recipients and records individual deliveries', async () => {
    const api = request(app.getHttpServer());
    const address = 'broadcast-opt-in@example.com';
    await api.post('/api/records').set(authorization()).send({ type: 'student', title: 'Subscriber', data: { email: address, emailOptIn: true } }).expect(201);
    await api.post('/api/records').set(authorization()).send({ type: 'student', title: 'Non-subscriber', data: { email: 'broadcast-opt-out@example.com', emailOptIn: false } }).expect(201);
    const record = await api.post('/api/records').set(authorization()).send({ type: 'broadcast', title: 'Term update', data: { channel: 'Email', audience: 'Opted-in students', status: 'Ready for review', subject: 'Term update', message: 'The term starts next month.' } }).expect(201);
    const fetch = vi.fn(async () => Response.json({ id: 'mock-broadcast-delivery' }));
    vi.stubEnv('REDIS_URL', process.env.REDIS_URL || 'redis://localhost:6379');
    vi.stubEnv('EMAIL_PROVIDER', 'resend');
    vi.stubEnv('EMAIL_FROM', 'admissions@example.com');
    vi.stubEnv('RESEND_API_KEY', 'simulated-provider-key');
    vi.stubGlobal('fetch', fetch);
    try {
      const path = `/api/broadcasts/${record.body.id}/queue`;
      await api.post(path).set(authorization()).expect(202, { recipients: 1 });
      await api.post(path).set(authorization()).expect(409);
      await app.get(Broadcasts).sweep();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(await db.crmRecord.findFirst({ where: { tenantId, type: 'communications', AND: [{ data: { path: ['broadcastId'], equals: record.body.id } }, { data: { path: ['recipient'], equals: address } }] } })).toBeTruthy();
      expect((await db.crmRecord.findUniqueOrThrow({ where: { id: record.body.id } })).data).toMatchObject({ status: 'Sent' });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('imports a verified native inbound email only once', async () => {
    const api = request(app.getHttpServer());
    const secret = randomBytes(32);
    const emailId = randomUUID();
    const event = JSON.stringify({ type: 'email.received', data: { email_id: emailId } });
    const svixId = 'msg_verification';
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', secret).update(`${svixId}.${timestamp}.${event}`).digest('base64');
    const fetch = vi.fn(async () => Response.json({ from: 'Applicant <email-inbound@example.com>', subject: 'Course enquiry', text: 'Tell me about the course.' }));
    vi.stubEnv('RESEND_INBOUND_TENANT_ID', tenantId);
    vi.stubEnv('RESEND_INBOUND_API_KEY', 'simulated-inbound-key');
    vi.stubEnv('RESEND_INBOUND_WEBHOOK_SECRET', `whsec_${secret.toString('base64')}`);
    vi.stubGlobal('fetch', fetch);
    try {
      const webhook = (signed: string) => api.post('/integrations/resend').set({ 'Content-Type': 'application/json', 'svix-id': svixId, 'svix-timestamp': timestamp, 'svix-signature': signed }).send(event);
      await webhook('invalid').expect(401);
      expect(fetch).not.toHaveBeenCalled();
      await webhook(`v1,${signature}`).expect(200);
      await webhook(`v1,${signature}`).expect(200);
      const message = await db.crmRecord.findUniqueOrThrow({ where: { tenantId_type_identity: { tenantId, type: 'communications', identity: `inbound:email:${emailId}` } } });
      expect(message.data).toMatchObject({ channel: 'email', recipient: 'email-inbound@example.com', subject: 'Course enquiry', message: 'Tell me about the course.' });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('generates scoped application checklist and document analysis drafts with consent', async () => {
    const api = request(app.getHttpServer());
    const add = async (type: string, title: string, data: object) => (await api.post('/api/records').set(authorization()).send({ type, title, data }).expect(201)).body;
    const student = await add('student', 'AI review student', { email: 'ai-document-review@example.com' });
    const university = await add('universities', 'AI review university', {});
    const application = await add('applications', 'AI review application', { studentId: student.id, universityId: university.id, checklist: 'Transcript\nPassport' });
    const uploaded = await api.post('/api/documents').set(authorization()).field('studentId', student.id).field('applicationId', application.id).field('category', 'Transcript').attach('file', Buffer.from('%PDF-1.5 AI fixture'), 'transcript.pdf').expect(201);
    const document = uploaded.body;
    const fetch = vi.fn(async (_url: string, request: RequestInit) => {
      const { messages } = JSON.parse(String(request.body));
      const input = messages[1].content;
      const result = typeof input === 'string' ? 'Passport missing. Transcript awaiting verification.' : JSON.stringify({ category: 'Transcript', expiresOn: null, fields: [{ label: 'Issuer', value: 'Test School' }] });
      expect(typeof input === 'string' ? input : input[1].file.file_data).toContain(typeof input === 'string' ? 'Passport' : 'data:application/pdf;base64,');
      return Response.json({ choices: [{ message: { content: result } }] });
    });
    vi.stubEnv('AI_API_URL', 'https://api.openai.com/v1/chat/completions');
    vi.stubEnv('AI_MODEL', 'simulated-model');
    vi.stubGlobal('fetch', fetch);
    try {
      const analysis = `/api/ai/document/${document.id}`;
      await api.post(analysis).set(authorization()).send({ consent: false }).expect(400);
      await api.post(analysis).set(authorization(callerToken)).send({ consent: true }).expect(404);
      expect(fetch).not.toHaveBeenCalled();
      const draft = await api.post('/api/ai/draft').set(authorization()).send({ action: 'application-checklist', recordId: application.id, consent: true }).expect(200);
      expect(draft.body.result).toContain('Passport missing');
      const result = await api.post(analysis).set(authorization()).send({ consent: true }).expect(200);
      expect(result.body).toMatchObject({ category: 'Transcript', fields: [{ label: 'Issuer', value: 'Test School' }] });
      expect((await db.vaultDocument.findUniqueOrThrow({ where: { id: document.id } })).status).toBe('Pending review');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('encrypts a file and enforces folder access, link password, and revocation', async () => {
    const api = request(app.getHttpServer());
    const student = await api.post('/api/records').set(authorization()).send({ type: 'student', title: 'Vault test', data: { email: 'vault@example.com' } }).expect(201);
    const file = Buffer.from('%PDF-1.7\nVerification document\n%%EOF');
    const doc = await api.post('/api/documents').set(authorization()).field('studentId', student.body.id).field('category', 'Transcript').attach('file', file, 'test.pdf').expect(201);
    await api.post(`/api/documents/${doc.body.id}/versions`).set(authorization()).attach('file', file, 'replacement.pdf').expect(201);
    const stored = await db.vaultVersion.findFirstOrThrow({ where: { documentId: doc.body.id } });
    expect(Buffer.from(stored.encrypted!)).not.toEqual(file);
    await api.get(`/api/documents/${doc.body.id}/versions/${stored.id}`).set(authorization(callerToken)).expect(404);
    const link = await api.post('/api/documents/links').set(authorization()).send({ studentId: student.body.id, documentId: doc.body.id, permission: 'view', hours: 1, password }).expect(201);
    const path = `/public/documents/${link.body.token}`;
    await api.post(path).send({}).expect(403);
    const list = await api.post(path).send({ password }).expect(201);
    expect(list.body.items).toHaveLength(1);
    const version = list.body.items[0].versions[0].id;
    await api.post(`${path}/files/${version}`).send({ password }).expect('Content-Type', /application\/pdf/).expect(201);
    await api.delete(`/api/documents/links/${link.body.id}`).set(authorization()).expect(204);
    await api.post(path).send({ password }).expect(404);
  });

  it('stores encrypted new versions in R2 and reads back the original content', async () => {
    vi.stubEnv('R2_ACCOUNT_ID', 'a'.repeat(32));
    vi.stubEnv('R2_BUCKET', 'verification-vault');
    vi.stubEnv('R2_ACCESS_KEY_ID', 'mock-id');
    vi.stubEnv('R2_SECRET_ACCESS_KEY', 'mock-secret');
    vi.stubEnv('R2_JURISDICTION', '');
    const send = vi.spyOn(S3Client.prototype, 'send');
    try {
      const student = await db.crmRecord.create({ data: { tenantId, type: 'student', title: 'R2 verification student', data: {} } });
      const vault = new VaultService(db, app.get(WorkspaceEvents));
      expect(vault.storageMode()).toBe('r2');
      const buffer = Buffer.from('%PDF-1.7\nR2 verification\n%%EOF');
      send.mockResolvedValueOnce({});
      const saved = await vault.store({ tenantId, studentId: student.id, category: 'Passport' }, { originalname: 'r2.pdf', size: buffer.length, buffer });
      const put = send.mock.calls[0][0] as PutObjectCommand;
      expect(put).toBeInstanceOf(PutObjectCommand);
      expect(put.input.Bucket).toBe('verification-vault');
      expect(put.input.Key).toMatch(/^r2\//);
      expect(put.input.Body).not.toEqual(buffer);
      const version = await db.vaultVersion.findUniqueOrThrow({ where: { id: saved.versions[0].id } });
      expect(version.encrypted).toBeNull();
      send.mockResolvedValueOnce({ Body: { transformToByteArray: async () => put.input.Body } });
      const file = await vault.read(saved, version.id, 'inline');
      const chunks: Buffer[] = [];
      for await (const chunk of file.getStream()) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(buffer);
      expect(send.mock.calls[1][0]).toBeInstanceOf(GetObjectCommand);
    } finally {
      send.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('protects WhatsApp credentials and uses the saved sender in the inbox', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/settings/integrations';
    const accessToken = 'synthetic-' + randomUUID();
    const input = { phoneId: '109876543210123', version: 'v27.0', token: accessToken };
    await api.get(path).set(authorization(callerToken)).expect(403);
    await api.put(path + '/whatsapp').set(authorization(callerToken)).send(input).expect(403);
    try {
      const saved = await api.put(path + '/whatsapp').set(authorization()).send(input).expect(200);
      expect(saved.body.whatsapp).toMatchObject({ phoneId: input.phoneId, source: 'workspace' });
      expect(saved.text).not.toContain(accessToken);
      const record = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'provider-whatsapp' } });
      expect(JSON.stringify(record.data)).not.toContain(accessToken);
      const records = await api.get('/api/records?type=provider-whatsapp').set(authorization()).expect(200);
      expect(records.body).toEqual([]);

      const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ messages: [{ id: 'mock-whatsapp-message' }] }), { status: 200 }));
      vi.stubGlobal('fetch', fetch);
      await api.post('/api/messages/whatsapp').set(authorization()).send({ to: '+919876543210', text: 'Test reply' }).expect(201);
      expect(fetch).toHaveBeenCalledWith(`https://graph.facebook.com/v27.0/${input.phoneId}/messages`, expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${accessToken}` }) }));
    } finally {
      vi.unstubAllGlobals();
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-whatsapp' } });
    }
  });

  it('switches the active calling provider and keeps saved credentials private', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/settings/integrations/config/calling';
    const token = randomUUID();
    const twilio = { CALL_PROVIDER: 'twilio', TWILIO_ACCOUNT_SID: 'ACverify', TWILIO_PHONE_NUMBER: '+12025550123', TWILIO_AUTH_TOKEN: token };
    await api.put(path).set(authorization(callerToken)).send(twilio).expect(403);
    try {
      const saved = await api.put(path).set(authorization()).send(twilio).expect(200);
      expect(saved.body.voiceProvider).toBe('twilio');
      expect(saved.body.configuration.calling.secrets).toContain('TWILIO_AUTH_TOKEN');
      expect(saved.text).not.toContain(token);
      const stored = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'provider-config', identity: 'calling' } });
      expect(JSON.stringify(stored.data)).not.toContain(token);
      const records = await api.get('/api/records?type=provider-config').set(authorization()).expect(200);
      expect(records.body).toEqual([]);

      const switched = await api.put(path).set(authorization()).send({ CALL_PROVIDER: 'exotel', EXOTEL_ACCOUNT_SID: 'verify', EXOTEL_API_KEY: 'mock-key', EXOTEL_API_TOKEN: 'mock-token', EXOTEL_AGENT_PHONE: '+919876543210', EXOTEL_CALLER_ID: 'mock-caller' }).expect(200);
      expect(switched.body.voiceProvider).toBe('exotel');
      await api.put(path).set(authorization()).send({ CALL_PROVIDER: 'twilio', TWILIO_AUTH_TOKEN: '' }).expect(200);

      const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ sid: 'mock-twilio-call' }), { status: 201 }));
      vi.stubGlobal('fetch', fetch);
      await api.post('/api/messages/call').set(authorization()).send({ to: '+919876543210', consent: true }).expect(201);
      expect(fetch).toHaveBeenCalledWith('https://api.twilio.com/2010-04-01/Accounts/ACverify/Calls.json', expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Basic ${Buffer.from(`ACverify:${token}`).toString('base64')}` }) }));
    } finally {
      vi.unstubAllGlobals();
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-config' } });
    }
  });

  it('reads existing R2 documents from their original bucket after changing the active bucket', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/settings/integrations/config/storage';
    const settings = { R2_ACCOUNT_ID: 'a'.repeat(32), R2_BUCKET: 'original-bucket', R2_JURISDICTION: '', R2_ACCESS_KEY_ID: 'mock-id', R2_SECRET_ACCESS_KEY: 'mock-secret' };
    const send = vi.spyOn(S3Client.prototype, 'send');
    try {
      await api.put(path).set(authorization()).send(settings).expect(200);
      const student = await db.crmRecord.create({ data: { tenantId, type: 'student', title: 'R2 bucket switch', data: {} } });
      const vault = app.get(VaultService);
      const buffer = Buffer.from('%PDF-1.7\nR2 verification\n%%EOF');
      send.mockResolvedValueOnce({});
      const saved = await vault.store({ tenantId, studentId: student.id, category: 'Passport' }, { originalname: 'r2.pdf', size: buffer.length, buffer });
      const put = send.mock.calls[0][0] as PutObjectCommand;
      expect(put.input.Bucket).toBe('original-bucket');
      await api.put(path).set(authorization()).send({ ...settings, R2_BUCKET: 'replacement-bucket' }).expect(200);
      send.mockResolvedValueOnce({ Body: { transformToByteArray: async () => put.input.Body } });
      const read = await vault.read(saved, saved.versions[0].id, 'inline');
      const get = send.mock.calls[1][0] as GetObjectCommand;
      expect(get.input.Bucket).toBe('original-bucket');
      const chunks: Buffer[] = [];
      for await (const chunk of read.getStream()) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(buffer);
    } finally {
      send.mockRestore();
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-config' } });
    }
  });

  it('uses the saved language model and email sender and verifies the workspace webhook', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/settings/integrations/config';
    const llmKey = randomUUID();
    const emailKey = randomUUID();
    const verifyToken = randomUUID();
    const url = 'https://api.openai.com/v1/chat/completions';
    try {
      await api.put(path + '/llm').set(authorization()).send({ AI_API_URL: 'http://localhost/v1/chat/completions', AI_MODEL: 'verify' }).expect(400);
      await api.put(path + '/llm').set(authorization()).send({ AI_API_URL: url, AI_MODEL: 'verify-model', AI_API_KEY: llmKey }).expect(200);
      await api.put(path + '/email').set(authorization()).send({ EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'crm@example.com', RESEND_API_KEY: emailKey }).expect(200);
      await api.put(path + '/webhook').set(authorization()).send({ META_APP_SECRET: randomUUID(), META_VERIFY_TOKEN: verifyToken }).expect(200);
      await api.get(`/integrations/meta/${tenantId}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'verify-challenge' }).expect(200, 'verify-challenge');

      const agent = await db.crmRecord.create({ data: { tenantId, type: 'ai-agent', title: 'Verification assistant', data: {} } });
      const fetch = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: 'Mock draft' } }] })))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'mock-email' })));
      vi.stubGlobal('fetch', fetch);
      await api.post('/api/ai/assist').set(authorization()).send({ agentId: agent.id, prompt: 'Draft a welcome email', consent: true }).expect(200, { result: 'Mock draft' });
      expect(fetch).toHaveBeenNthCalledWith(1, url, expect.objectContaining({ body: expect.stringContaining('verify-model'), headers: expect.objectContaining({ Authorization: `Bearer ${llmKey}` }) }));
      await api.post('/api/messages/email').set(authorization()).send({ to: 'student@example.com', subject: 'Welcome', text: 'Test email' }).expect(201);
      expect(fetch).toHaveBeenNthCalledWith(2, 'https://api.resend.com/emails', expect.objectContaining({ body: expect.stringContaining('crm@example.com'), headers: expect.objectContaining({ Authorization: `Bearer ${emailKey}` }) }));
    } finally {
      vi.unstubAllGlobals();
      await db.crmRecord.deleteMany({ where: { tenantId, type: 'provider-config' } });
    }
  });

  it('lets users update their profile and rotate sign-in credentials', async () => {
    const api = request(app.getHttpServer());
    const originalEmail = `${randomUUID()}@example.com`;
    const newEmail = `${randomUUID()}@example.com`;
    const newPassword = randomUUID();
    const account = await db.user.create({ data: { tenantId, email: originalEmail, name: 'Account verification', role: 'CALLER', branch: 'Chennai', passwordHash: await hashPassword(password) } });
    const signIn = (email: string, input: string) => api.post('/auth/login').send({ email, password: input });
    const initial = await signIn(originalEmail, password).expect(200);
    const oldToken = initial.body.token;
    const profile = { name: 'Updated name', email: originalEmail };
    await api.patch('/auth/account').send(profile).expect(401);
    await api.patch('/auth/account').set(authorization(oldToken)).send({ ...profile, role: 'ADMIN' }).expect(400);
    const renamed = await api.patch('/auth/account').set(authorization(oldToken)).send(profile).expect(200);
    expect(renamed.body.user).toMatchObject({ id: account.id, role: 'CALLER', name: profile.name, branch: 'Chennai' });
    await api.patch('/auth/account').set(authorization(oldToken)).send({ ...profile, email: newEmail, currentPassword: 'wrong' }).expect(403);
    await api.patch('/auth/account').set(authorization(oldToken)).send({ ...profile, email: adminEmail, currentPassword: password }).expect(409);
    const changed = await api.patch('/auth/account').set(authorization(oldToken)).send({ ...profile, email: newEmail, currentPassword: password }).expect(200);
    await api.get('/auth/me').set(authorization(oldToken)).expect(401);
    await api.get('/auth/me').set(authorization(changed.body.token)).expect(200);
    await api.patch('/auth/password').set(authorization(changed.body.token)).send({ currentPassword: password, newPassword: 'short' }).expect(400);
    const secured = await api.patch('/auth/password').set(authorization(changed.body.token)).send({ currentPassword: password, newPassword }).expect(200);
    expect(secured.body.user).toMatchObject({ email: newEmail, name: profile.name });
    await api.get('/auth/me').set(authorization(changed.body.token)).expect(401);
    await api.get('/auth/me').set(authorization(secured.body.token)).expect(200);
    await signIn(originalEmail, password).expect(403);
    await signIn(newEmail, password).expect(403);
    await signIn(newEmail, newPassword).expect(200);
  });

  it('enables two-factor authentication and invalidates older sessions', async () => {
    const api = request(app.getHttpServer());
    const setup = await api.post('/auth/mfa/setup').set(authorization()).send({ password }).expect(200);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = Array.from(String(setup.body.secret), character => alphabet.indexOf(character).toString(2).padStart(5, '0')).join('');
    const secret = Buffer.from(bits.match(/.{8}/g)!.map(byte => Number.parseInt(byte, 2)));
    const counter = Math.floor(Date.now() / 30_000);
    const enable = await api.post('/auth/mfa/enable').set(authorization()).send({ code: codeFor(secret, counter - 1) }).expect(200);
    await api.get('/auth/me').set(authorization()).expect(401);
    await api.get('/auth/me').set(authorization(enable.body.token)).expect(200);
    await api.post('/auth/login').send({ email: adminEmail, password }).expect(403);
    await api.post('/auth/login').send({ email: adminEmail, password, code: codeFor(secret, counter) }).expect(200);
    await api.post('/auth/login').send({ email: adminEmail, password, code: codeFor(secret, counter) }).expect(403);
    adminToken = enable.body.token;
  });

  it('authenticates inbound events and deduplicates retried captures', async () => {
    process.env.INBOUND_TENANT_ID = tenantId;
    const secret = randomBytes(32).toString('hex');
    process.env.INBOUND_WEBHOOK_SECRET = secret;
    const api = request(app.getHttpServer());
    const body = JSON.stringify({ id: 'test-site-event', name: 'Website enquiry', source: 'Website', email: 'web@example.com' });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    const capture = (value: string) => api.post('/integrations/leads').set({ 'Content-Type': 'application/json', 'X-Folio-Timestamp': timestamp, 'X-Folio-Signature': value }).send(body);
    await capture('0'.repeat(64)).expect(401);
    await capture(signature).expect(202);
    await capture(signature).expect(202);
    expect(await db.crmRecord.count({ where: { tenantId, type: 'leads', identity: 'Website:test-site-event' } })).toBe(1);
  });

  it('records one daily staff check-in and check-out through the staff endpoint', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/hr/attendance/me';
    await api.get(path).set(authorization(partnerToken)).expect(403);
    await api.post(`${path}/out`).set(authorization(callerToken)).expect(409);
    const checkedIn = await api.post(`${path}/in`).set(authorization(callerToken)).expect(200);
    expect(checkedIn.body.status).toBe('Checked in');
    await api.post(`${path}/in`).set(authorization(callerToken)).expect(409);
    const checkedOut = await api.post(`${path}/out`).set(authorization(callerToken)).expect(200);
    expect(checkedOut.body.status).toBe('Checked out');
  });

  it('applies work-week policy, protects check-in evidence and approves attendance corrections', async () => {
    const api = request(app.getHttpServer());
    const policyPath = '/api/hr/attendance-policy';
    const today = todayInWorkspace();
    const { body: policy } = await api.get(policyPath).set(authorization()).expect(200);
    const days = policy.days.map((day: Record<string, unknown>, index: number) => index === dayOf(today) ? { ...day, type: 'Off day' } : day);
    await api.put(policyPath).set(authorization(callerToken)).send(policy).expect(403);
    const { body: off } = await api.put(policyPath).set(authorization()).send({ ...policy, days }).expect(200);
    await api.post('/api/hr/attendance/me/in').set(authorization()).expect(409);
    days[dayOf(today)] = { type: 'Half day', start: '09:30', end: '13:30' };
    await api.put(policyPath).set(authorization()).send({ ...off, days, requirePhoto: true, requireLocation: true, correctionLimit: 1, correctionWindow: 60 }).expect(200);
    await api.post('/api/hr/attendance/me/in').set(authorization()).expect(400);
    const location = { latitude: 13.0827, longitude: 80.2707, accuracy: 25 };
    const photo = Buffer.from('89504e470d0a1a0aabcd', 'hex');
    await api.post('/api/hr/attendance/me/in').set(authorization()).field('location', JSON.stringify(location)).attach('photo', photo, { filename: 'verification.png', contentType: 'image/png' }).expect(200).expect(({ body }) => expect(body).toMatchObject({ workday: 'Half day', status: 'Checked in', locationRecorded: true, photoRecorded: true }));
    const attendance = await db.crmRecord.findFirstOrThrow({ where: { tenantId, ownerId: adminId, type: 'hr-attendance' } });
    const evidencePath = `/api/hr/attendance-evidence/${attendance.id}`;
    await api.get(evidencePath).set(authorization(callerToken)).expect(403);
    await api.get(evidencePath).set(authorization()).expect(200, { location, picture: { type: 'image/png', base64: photo.toString('base64') } });
    expect(JSON.stringify(attendance.data)).not.toContain(String(location.latitude));
    await api.post('/api/hr/attendance/me/out').set(authorization()).expect(200);
    const first = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    const date = new Date(first.valueOf() - 86_400_000).toISOString().slice(0, 10);
    const otherDate = new Date(first.valueOf() - 2 * 86_400_000).toISOString().slice(0, 10);
    const path = '/api/hr/attendance-corrections';
    const body = { date, checkIn: '09:15', checkOut: '16:15', reason: 'Forgot to record the original shift' };
    const { body: correction } = await api.post(path).set(authorization(callerToken)).send(body).expect(201);
    await api.post(path).set(authorization(callerToken)).send({ ...body, date: otherDate }).expect(400);
    await api.patch(`${path}/${correction.id}`).set(authorization(callerToken)).send({ status: 'Approved' }).expect(403);
    await api.patch(`${path}/${correction.id}`).set(authorization()).send({ status: 'Approved' }).expect(200);
    await api.patch(`${path}/${correction.id}`).set(authorization()).send({ status: 'Returned' }).expect(409);
    const regularised = await db.crmRecord.findFirstOrThrow({ where: { tenantId, type: 'hr-attendance', identity: `attendance:${callerId}:${date}` } });
    expect(regularised.data).toMatchObject({ status: 'Checked out', checkIn: `${date}T03:45:00.000Z`, checkOut: `${date}T10:45:00.000Z`, regularised: true });
  });

  it('uses personal reminder preferences without changing another staff member’s reminders', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/settings/notifications';
    const data = { appointments: true, tasks: false, admissions: true, escalations: true, expiries: true };
    await api.put(path).set(authorization(callerToken)).send(data).expect(200, data);
    await api.get(path).set(authorization()).expect(200).expect(({ body }) => expect(body.tasks).toBe(true));
    await api.get(path).set(authorization(partnerToken)).expect(403);
    const due = new Date(Date.now() - 60_000).toISOString();
    const add = async (title: string, ownerId: string) => (await api.post('/api/records').set(authorization()).send({ type: 'tasks-workflows', title, data: { ownerId, due, status: 'To do', remind: true } }).expect(201)).body.id;
    const onlyCaller = await add('Reminder turned off', callerId);
    const onlyAdmin = await add('Reminder stays on', adminId);
    await app.get(Workflows)['followUps'](tenantId);
    const reminder = (id: string) => db.crmRecord.findFirst({ where: { tenantId, type: 'notification', identity: { startsWith: `due:${id}:` } } });
    expect(await reminder(onlyCaller)).toBeNull();
    expect(await reminder(onlyAdmin)).not.toBeNull();
  });

  it('accepts signed WhatsApp text events and filters unsupported message types', async () => {
    const secret = randomBytes(32).toString('hex');
    const verify = randomBytes(22).toString('hex');
    vi.stubEnv('INBOUND_TENANT_ID', tenantId);
    vi.stubEnv('META_APP_SECRET', secret);
    vi.stubEnv('META_VERIFY_TOKEN', verify);
    try {
      const api = request(app.getHttpServer());
      const path = '/integrations/meta';
      await api.get(path).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verify, 'hub.challenge': '1234' }).expect(200, '1234');
      const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: '919876543210', profile: { name: 'Example sender' } }], messages: [{ id: 'omitted-audio', from: '919876543210', type: 'audio' }, { id: 'verification-text', from: '919876543210', type: 'text', text: { body: 'Admissions question' } }] } }] }] });
      const signature = createHmac('sha256', secret).update(body).digest('hex');
      const post = (value: string) => api.post(path).set({ 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${value}` }).send(body);
      await post('0'.repeat(64)).expect(401);
      await post(signature).expect(200);
      await post(signature).expect(200);
      const incoming = await db.crmRecord.findMany({ where: { tenantId, type: 'communications', identity: { startsWith: 'inbound:whatsapp:' } } });
      expect(incoming).toHaveLength(1);
      expect(incoming[0].data).toMatchObject({ direction: 'inbound', channel: 'whatsapp', recipient: '+919876543210', message: 'Admissions question' });
    } finally { vi.unstubAllEnvs(); }
  });

  it('enforces the workspace authenticator rule while keeping setup and recovery available', async () => {
    const api = request(app.getHttpServer());
    const path = '/api/settings/sign-in';
    const passwordHash = await hashPassword(password);
    const users = await Promise.all((['ADMIN', 'CALLER'] as const).map(role => db.user.create({ data: {
      tenantId, email: `${role.toLowerCase()}-${randomUUID()}@example.com`, name: 'Security policy test', passwordHash, role,
    } })));
    const [admin, caller] = users;
    const login = (email: string) => api.post('/auth/login').send({ email, password }).expect(200);
    const { body: originalAdmin } = await login(admin.email);
    const { body: originalCaller } = await login(caller.email);
    const adminAuth = authorization(originalAdmin.token);
    const callerAuth = authorization(originalCaller.token);
    const { body: defaults } = await api.get(path).set(adminAuth).expect(200);
    await api.put(path).set(callerAuth).send({ mfa: 'All staff', version: defaults.version }).expect(403);
    await api.put(path).set(adminAuth).send({ mfa: 'All staff', version: defaults.version }).expect(400);
    const enable = async (id: string, headers: { Authorization: string }) => {
      await api.post('/auth/mfa/setup').set(headers).send({ password }).expect(200);
      const { mfaPending } = await db.user.findUniqueOrThrow({ where: { id }, select: { mfaPending: true } });
      const code = codeFor(decryptTotp(mfaPending!, id), Math.floor(Date.now() / 30_000));
      const { body: enabled } = await api.post('/auth/mfa/enable').set(headers).send({ code }).expect(200);
      return authorization(enabled.token);
    };
    const adminEnabled = await enable(admin.id, adminAuth);
    let version = defaults.version;
    try {
      const { body: saved } = await api.put(path).set(adminEnabled).send({ mfa: 'All staff', version }).expect(200);
      version = saved.version;
      await api.get('/auth/me').set(callerAuth).expect(200).expect(({ body }) => expect(body).toMatchObject({ mfaManaged: true, mfaSetupRequired: true }));
      await login(caller.email).expect(({ body }) => expect(body.user).toMatchObject({ mfaSetupRequired: true }));
      await api.get('/api/records').set(callerAuth).expect(403);
      await api.patch('/auth/account').set(callerAuth).send({ name: 'Restricted', email: caller.email }).expect(403);
      await api.get('/api/partner/assignments').set(authorization(partnerToken)).expect(200);
      const callerEnabled = await enable(caller.id, callerAuth);
      await api.get('/api/records').set(callerEnabled).expect(200);
      await api.get('/api/records').set(callerAuth).expect(401);
      await api.post('/auth/mfa/disable').set(callerEnabled).send({ password, code: '123456' }).expect(403);
      await api.put(path).set(adminEnabled).send({ mfa: 'Optional', version: defaults.version }).expect(409);
    } finally {
      await api.put(path).set(adminEnabled).send({ mfa: defaults.mfa, version }).expect(200);
    }
  });

  it('links company identities with provider proof and preserves CRM authenticator checks', async () => {
    const api = request(app.getHttpServer());
    const settings = '/api/settings/company-sign-in';
    const account = '/api/account/company-sign-in';
    const publicPath = '/auth/company';
    const { body: initial } = await api.get(settings).set(authorization()).expect(200);
    expect(initial).toMatchObject({ enabled: false, version: null, hasSecret: false });
    const email = `${randomUUID()}@example.com`;
    const user = await db.user.create({ data: { tenantId, email, name: 'Company sign-in employee', role: 'CALLER', passwordHash: await hashPassword(password) } });
    const { body: login } = await api.post('/auth/login').send({ email, password }).expect(200);
    const headers = authorization(login.token);
    const slug = `workspace-${randomUUID()}`;
    const mockSecret = 'company-secret-for-tests';
    const directory = randomUUID();
    const clientId = 'company-sign-in-test';
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const publicJwk = await exportJWK(publicKey);
    const authenticator = randomBytes(20);
    let version = initial.version;
    let claims: { nonce: string; hd?: string; email?: string; email_verified?: boolean; oid?: string; tid?: string };
    let issuer: string;
    let subject = 'company-subject';
    const exchange = vi.fn(async (url: string, options?: RequestInit) => {
      if (options?.method === 'POST') {
        const params = new URLSearchParams(String(options.body));
        expect(params.get('client_secret')).toBe(mockSecret);
        expect(params.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{64}$/);
        const token = await new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'mock-company-key' })
          .setIssuer(issuer).setAudience(clientId).setSubject(subject).setIssuedAt().setExpirationTime('5m').sign(privateKey);
        return Response.json({ id_token: token });
      }
      if (url.includes('/certs') || url.includes('/keys')) return Response.json({ keys: [{ ...publicJwk, alg: 'RS256', kid: 'mock-company-key', use: 'sig' }] });
      throw new Error('Unexpected company provider call');
    });
    vi.stubEnv('COMPANY_SIGN_IN_REDIRECT_URI', 'http://localhost:5173/company-sign-in/callback');
    vi.stubGlobal('fetch', exchange);
    const proof = () => randomBytes(32).toString('base64url');
    const start = async (mode: 'login' | 'link') => {
      const value = proof();
      const response = mode === 'link'
        ? await api.post(`${account}/begin`).set(headers).send({ password, proof: value }).expect(200)
        : await api.post(`${publicPath}/begin`).send({ slug, proof: value }).expect(200);
      const url = new URL(response.body.url);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:5173/company-sign-in/callback');
      claims.nonce = url.searchParams.get('nonce')!;
      return { url, state: url.searchParams.get('state')!, proof: value, code: 'simulated-authorization-code' };
    };
    const finish = (flow: Awaited<ReturnType<typeof start>>, linking = false, override: object = {}) => {
      const operation = api.post(`${linking ? account : publicPath}/complete`);
      if (linking) operation.set(headers);
      return operation.send({ state: flow.state, proof: flow.proof, code: flow.code, ...override });
    };
    try {
      const google = { enabled: true, slug, provider: 'google', organization: 'example.com', clientId, clientSecret: mockSecret, version };
      await api.put(settings).set(headers).send(google).expect(403);
      const { body: configured } = await api.put(settings).set(authorization()).send(google).expect(200);
      version = configured.version;
      expect(configured).toMatchObject({ hasSecret: true, provider: 'google' });
      expect(JSON.stringify(configured)).not.toContain(mockSecret);
      await api.put(settings).set(authorization()).send(google).expect(409);
      await api.post(`${account}/begin`).set(authorization(partnerToken)).send({ password, proof: proof() }).expect(403);
      await api.post(`${account}/begin`).set(headers).send({ password: 'incorrect password', proof: proof() }).expect(403);
      claims = { nonce: '', hd: 'example.com', email, email_verified: true };
      issuer = 'https://accounts.google.com';
      await finish(await start('login')).expect(403);
      const wrongDomain = await start('link');
      claims.hd = 'other.example.com';
      await finish(wrongDomain, true).expect(403);
      claims.hd = 'example.com';
      const googleLink = await start('link');
      expect(googleLink.url.host).toBe('accounts.google.com');
      await finish(googleLink, false).expect(403);
      await finish(googleLink, true, { proof: proof() }).expect(403);
      await finish(googleLink, true).expect(200, { linked: true });
      await finish(googleLink, true).expect(403);
      const googleLogin = await start('login');
      const { body: googleSession } = await finish(googleLogin).expect(200);
      await api.get('/auth/me').set(authorization(googleSession.token)).expect(200).expect(({ body }) => expect(body.id).toBe(user.id));

      const microsoft = { ...google, provider: 'microsoft', organization: directory, version };
      const { body: entra } = await api.put(settings).set(authorization()).send(microsoft).expect(200);
      version = entra.version;
      claims = { nonce: '', tid: directory, oid: randomUUID() };
      issuer = `https://login.microsoftonline.com/${directory}/v2.0`;
      const entraLink = await start('link');
      expect(entraLink.url.pathname).toBe(`/${directory}/oauth2/v2.0/authorize`);
      await finish(entraLink, true).expect(200, { linked: true });
      await db.user.update({ where: { id: user.id }, data: { mfaSecret: encryptTotp(authenticator, user.id) } });
      const entraLogin = await start('login');
      subject = 'changed-pairwise-subject';
      await finish(entraLogin).expect(200, { requiresCode: true });
      const mfa = (code: string, attempt = entraLogin) => api.post(`${publicPath}/code`).send({ state: attempt.state, proof: attempt.proof, code });
      const code = codeFor(authenticator, Math.floor(Date.now() / 30_000));
      await mfa(code === '000000' ? '999999' : '000000').expect(403);
      const { body: authorized } = await mfa(code).expect(200);
      await api.get('/auth/me').set(authorization(authorized.token)).expect(200).expect(({ body }) => expect(body).toMatchObject({ id: user.id, mfaEnabled: true }));
      await mfa(code).expect(403);
      const sameCodeAttempt = await start('login');
      await finish(sameCodeAttempt).expect(200, { requiresCode: true });
      await mfa(code, sameCodeAttempt).expect(403);
      await api.post(`${account}/unlink`).set(headers).send({ password }).expect(200, { linked: false });
      await finish(await start('login')).expect(403);
      const inProgress = await start('login');
      const { body: disabled } = await api.put(settings).set(authorization()).send({ ...microsoft, enabled: false, version }).expect(200);
      version = disabled.version;
      const requests = exchange.mock.calls.length;
      await finish(inProgress).expect(403);
      expect(exchange).toHaveBeenCalledTimes(requests);
      await api.post(`${publicPath}/begin`).send({ slug, proof: proof() }).expect(403);
    } finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  }, 20_000);

  it('uses branch work weeks, checks out overnight shifts and approves next-day attendance corrections', async () => {
    const api = request(app.getHttpServer());
    const branch = 'Night shift branch';
    const path = '/api/hr/attendance-policy';
    const override = path + '?' + new URLSearchParams({ branch });
    await api.post('/api/records').set(authorization()).send({ type: 'org-branch', title: branch, data: { status: 'Active' } }).expect(201);
    const { body: inherited } = await api.get(override).set(authorization()).expect(200);
    expect(inherited).toMatchObject({ inherited: true, version: null });
    const days = Array.from({ length: 7 }, () => ({ type: 'Full day', start: '21:00', end: '05:00', overnight: true }));
    await api.put(override).set(authorization()).send({ ...inherited, days: days.map(day => ({ ...day, overnight: false })) }).expect(400);
    await api.put(override).set(authorization()).send({ ...inherited, days, grace: 7, correctionLimit: 5, correctionWindow: 30, requirePhoto: false, requireLocation: false }).expect(200);
    const membership = await db.user.create({ data: { tenantId, role: 'CALLER', branch, name: 'Night shift worker', email: `${randomUUID()}@example.com`, passwordHash: await hashPassword(password) } });
    const { body: login } = await api.post('/auth/login').send({ email: membership.email, password }).expect(200);
    const worker = authorization(login.token);
    await api.get(path).set(worker).expect(200).expect(({ body }) => expect(body).toMatchObject({ inherited: false, grace: 7 }));
    await api.get(path + '?branch=Unknown').set(worker).expect(403);
    const yesterday = offsetDate(todayInWorkspace(), -1);
    const entry = dailyAttendanceKey(tenantId, membership.id, yesterday);
    const expectedEnd = calendarInstant(offsetDate(yesterday, 1), '05:00').toISOString();
    await db.crmRecord.create({ data: { ...entry, title: membership.name, branch, ownerId: membership.id, data: {
      date: yesterday, overnight: true, status: 'Checked in', checkIn: calendarInstant(yesterday, '21:00').toISOString(), expectedEnd, workday: 'Full day',
    } } });
    await api.get('/api/hr/attendance/me').set(worker).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ date: yesterday, overnight: true, status: 'Checked in', expectedEnd }));
    await api.post('/api/hr/attendance/me/out').set(worker).expect(200)
      .expect(({ body }) => expect(body).toMatchObject({ date: yesterday, status: 'Checked out' }));
    const date = offsetDate(yesterday, -2);
    const correction = { date, checkIn: '21:00', checkOut: '04:45', nextDay: true, reason: 'Forgot to check out of the night shift' };
    const { body: submitted } = await api.post('/api/hr/attendance-corrections').set(worker).send(correction).expect(201);
    await api.patch('/api/hr/attendance-corrections/' + submitted.id).set(authorization()).send({ status: 'Approved' }).expect(200);
    const attendance = await db.crmRecord.findUniqueOrThrow({ where: { tenantId_type_identity: dailyAttendanceKey(tenantId, membership.id, date) } });
    expect(attendance.data).toMatchObject({ overnight: true, checkIn: calendarInstant(date, '21:00').toISOString(), checkOut: calendarInstant(offsetDate(date, 1), '04:45').toISOString() });
  });

  it('validates conditional dropdown and edit requirements for custom lead fields', async () => {
    const api = request(app.getHttpServer());
    const definitions = '/api/records';
    const field = (title: string, data: object) => ({ type: 'lead-field', title, data: { status: 'Active', ...data } });
    const selection = field('Programme type', { kind: 'Dropdown', options: ['Business', 'Engineering'], requiredCreate: true });
    await api.post(definitions).set(authorization(callerToken)).send(selection).expect(403);
    const { body: first } = await api.post(definitions).set(authorization()).send(selection).expect(201);
    const { body: conditional } = await api.post(definitions).set(authorization()).send(field('Budget', { kind: 'Number', requiredEdit: true, visibilityField: first.id, visibilityValue: 'Business' })).expect(201);
    await api.patch(`${definitions}/${first.id}`).set(authorization()).send({ data: { visibilityField: conditional.id, visibilityValue: '120' } }).expect(400);
    const add = (values: Record<string, string>) => api.post(definitions).set(authorization(callerToken)).send({ type: 'leads', title: 'Lead with custom fields', data: { status: 'Contacted', leadFieldValues: JSON.stringify(values) } });
    await add({}).expect(400);
    await add({ [first.id]: 'Invalid' }).expect(400);
    const { body: lead } = await add({ [first.id]: 'Business' }).expect(201);
    const change = (values: Record<string, string>) => api.patch(`${definitions}/${lead.id}`).set(authorization(callerToken)).send({ data: { leadFieldValues: JSON.stringify(values) } });
    await change({ [first.id]: 'Business' }).expect(400);
    await change({ [first.id]: 'Business', [conditional.id]: 'unknown' }).expect(400);
    const { body: saved } = await change({ [first.id]: 'Business', [conditional.id]: '120' }).expect(200);
    expect(JSON.parse(saved.data.leadFieldValues)).toEqual({ [first.id]: 'Business', [conditional.id]: '120' });
    const { body: hidden } = await change({ [first.id]: 'Engineering', [conditional.id]: '110' }).expect(200);
    expect(JSON.parse(hidden.data.leadFieldValues)).toEqual({ [first.id]: 'Engineering', [conditional.id]: '120' });
  });

  it('authenticates a Smartflo media connection, bridges PCMU audio, and saves its transcript', async () => {
    const mock = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(mock, 'listening');
    const address = mock.address() as AddressInfo;
    const secret = randomBytes(32).toString('hex');
    vi.stubEnv('CALL_PROVIDER', 'smartflo');
    vi.stubEnv('SMARTFLO_TOKEN', 'test');
    vi.stubEnv('SMARTFLO_SUPPORT_API_KEY', 'test');
    vi.stubEnv('SMARTFLO_VOICE_SECRET', secret);
    vi.stubEnv('SMARTFLO_VOICE_URL', 'wss://voice.example.test');
    vi.stubEnv('AI_REALTIME_KEY', 'test');
    vi.stubEnv('AI_REALTIME_MODEL', 'test');
    vi.stubEnv('AI_REALTIME_URL', `ws://127.0.0.1:${address.port}`);
    vi.stubEnv('AI_API_URL', '');
    let smartflo: WebSocket | undefined;
    try {
      const upstream = vi.fn();
      const audio = Buffer.alloc(321, 0xff).toString('base64');
      mock.on('connection', socket => socket.on('message', bytes => {
        const event = JSON.parse(bytes.toString());
        upstream(event);
        if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
        if (event.type === 'input_audio_buffer.append') {
          socket.send(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'lead-turn', transcript: 'Interested in a finance programme.' }));
          socket.send(JSON.stringify({ type: 'response.output_audio.delta', delta: audio }));
          socket.send(JSON.stringify({ type: 'response.output_audio.done' }));
        }
      }));
      const lead = await db.crmRecord.create({ data: { tenantId, type: 'leads', title: 'Media test', data: { callConsent: true, aiCallConsent: true, status: 'New enquiry' } } });
      await db.crmRecord.create({ data: { tenantId, type: 'ai-agent', title: 'Media test', data: { status: 'Active', purpose: 'First caller' } } });
      const call = await db.crmRecord.create({ data: { tenantId, type: 'communications', title: lead.title, data: { aiVoice: true, channel: 'call', status: 'Initiated', leadId: lead.id } } });
      app.get(WorkspaceEvents).start(app.getHttpServer(), []);
      app.get(VoiceStreaming).start(app.getHttpServer());
      await app.listen(0, '127.0.0.1');
      const api = request(app.getHttpServer());
      await api.post('/integrations/voice/endpoint').send({ folioCallId: call.id }).expect(401);
      const endpoint = await api.post('/integrations/voice/endpoint').set('X-Folio-Voice-Secret', secret).send({ folioCallId: call.id }).expect(200);
      const url = new URL(endpoint.body.wss_url);
      const port = (app.getHttpServer().address() as AddressInfo).port;
      smartflo = new WebSocket(`ws://127.0.0.1:${port}${url.pathname}${url.search}`);
      await once(smartflo, 'open');
      smartflo.send(JSON.stringify({ event: 'start', streamSid: 'media-test', start: { mediaFormat: { encoding: 'audio/x-mulaw', sampleRate: 8000 } } }));
      smartflo.send(JSON.stringify({ event: 'media', streamSid: 'media-test', media: { payload: audio } }));
      const [packet] = await once(smartflo, 'message');
      const data = JSON.parse(packet.toString());
      expect(data).toMatchObject({ event: 'media', streamSid: 'media-test' });
      expect(Buffer.from(data.media.payload, 'base64')).toHaveLength(320);
      smartflo.send(JSON.stringify({ event: 'stop', streamSid: 'media-test' }));
      await vi.waitFor(async () => {
        const saved = await db.crmRecord.findUniqueOrThrow({ where: { id: call.id } });
        expect(saved.data).toMatchObject({ status: 'Completed', audioStatus: 'Finished', transcript: 'Lead: Interested in a finance programme.' });
      });
      expect(upstream).toHaveBeenCalledWith({ type: 'input_audio_buffer.append', audio });
    } finally {
      smartflo?.terminate();
      mock.clients.forEach(socket => socket.terminate());
      await new Promise<void>(resolve => mock.close(() => resolve()));
      vi.unstubAllEnvs();
    }
  }, 15_000);
});
