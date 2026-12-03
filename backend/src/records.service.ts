import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { SessionUser } from './auth.js';
import { PrismaService } from './prisma.service.js';
import { allowedArea, allowedRecord } from './access-policy.js';
import { phonePattern } from './voice-provider.js';
import { destinationForAction, recordTypeForTrigger } from './automation-destinations.js';
import { appointmentInput, validateAppointment } from './appointment-calendar.js';
import { protectPublicBookings } from './booking-availability.js';
import { applyTaskBoard, taskBoardIdentity, validateTaskBoard } from './task-board.js';
import { applyBillingLines } from './billing-lines.js';
import { setBillingDocument } from './billing-profile.js';
import { lockInvoice, preservePaymentLink, receivedPaymentCents } from './billing-payment-state.js';
import { planInstructions, readAutomationPlan, readWorkflowAudience } from './automation-plan.js';
import { validateLeadField, validateLeadValues } from './lead-fields.js';
import { activeLeadStages, customerPhases, defaultLeadStages, validatePipeline, validatePipelineEntry } from './sales-pipelines.js';
import { validateLeadRouting } from './lead-routing.js';
import { lockPortal } from './portal-lock.js';

const value = z.union([z.string().max(16000), z.number().finite(), z.boolean(), z.array(z.string().max(4000)).max(100), z.null()]);
export const recordInput = z.object({ type: z.string().max(60), title: z.string().trim().min(1).max(200), data: z.record(z.string().max(60), value).default({}) });
export const recordPatch = recordInput.omit({ type: true }).partial();
type Input = z.infer<typeof recordInput>;
type Values = Input['data'];
const organizations = ['org-branch', 'org-department'];
const admissions = ['student', 'leads', 'applications', 'visa-tracker', 'appointments', 'tasks-workflows', 'communications', 'company', 'contact', 'opportunity'];
const directory = ['universities', 'countries', 'courses'];
const hr = ['hr-attendance', 'leave', 'payroll', 'shift', 'performance', 'timesheet', 'employee-expense'];
const money = ['service', 'quote', 'sales-finance', 'payment', 'expense', 'commission'];
const operations = ['partners', 'partner-assignment', 'automation', 'ai-agent', 'ai-knowledge', 'scheduled-report', 'report-dashboard', 'report-board', 'lead-view', 'lead-list', 'lead-stage', 'lead-field', 'lead-tag', 'lead-routing', 'task-board', 'message-template', 'broadcast', 'auto-reply', 'org-branch', 'org-department', 'sales-pipeline'];
const internal = ['automation-run', 'notification', 'call-job', 'lead-favourite'];
const types = [...admissions, ...directory, ...hr, ...money, ...operations, ...internal];
const relations = { studentId: 'student', leadId: 'leads', applicationId: 'applications', universityId: 'universities', countryId: 'countries', courseId: 'courses', partnerId: 'partners', parentId: 'partners', invoiceId: 'sales-finance', serviceId: 'service', companyId: 'company', contactId: 'contact' };
export const stages = defaultLeadStages;
export const forecastCurrencies = z.enum(['INR', 'USD', 'GBP', 'EUR', 'AUD', 'CAD', 'NZD', 'AED', 'SGD']);
const leadForecast = z.object({ forecastAmount: z.number().min(0).max(1_000_000_000), forecastCurrency: forecastCurrencies, forecastDate: z.iso.date() });
const dateFilter = z.union([z.literal(''), z.iso.date()]);
const leadList = z.object({
  mode: z.enum(['Refreshing', 'Fixed']), shared: z.boolean(), archived: z.boolean().default(false),
  stage: z.string().max(120).default(''), assignee: z.string().max(80).default(''), source: z.string().max(120).default(''),
  createdDays: z.number().int().min(0).max(3650).default(0), inactiveDays: z.number().int().min(0).max(3650).default(0),
  members: z.array(z.string().min(1).max(80)).max(100).default([]),
});
const reportFilters = z.object({
  metric: z.enum(['New leads', 'Converted leads', 'First response (minutes)', 'Calls answered', 'Completed tasks', 'Applications', 'Appointments']),
  group: z.enum(['Date', 'Stage', 'Source', 'Owner', 'Team', 'Pipeline', 'Priority', 'First campaign', 'Latest campaign', 'Custom lead field']),
  chart: z.enum(['Number', 'Bar', 'Stacked bar', 'Line', 'Donut', 'Table', 'Funnel']),
  split: z.enum(['', 'Stage', 'Source', 'Priority']), period: z.enum(['7', '30', '90', '365', 'custom']),
  from: dateFilter, to: dateFilter, ownerFilter: z.string().max(80), stage: z.string().max(120), customField: z.string().max(80).optional(),
});
const validReportDates = (data: z.infer<typeof reportFilters>) => data.period !== 'custom' || Boolean(data.from && data.to && data.from <= data.to);
const savedReport = reportFilters.extend({ archived: z.boolean() }).refine(validReportDates);
const reportBoard = z.object({ shared: z.boolean(), archived: z.boolean(), widgets: z.string().max(16000) }).strict();
const reportWidgets = z.array(reportFilters.extend({ id: z.string().min(1).max(80), title: z.string().trim().min(1).max(200) }).refine(validReportDates))
  .min(1).max(8).refine(widgets => new Set(widgets.map(widget => widget.id)).size === widgets.length);

export function recordScope(user: SessionUser): Prisma.CrmRecordWhereInput {
  const accessible = types.filter(type => allowedRecord(user, type));
  const scope: Prisma.CrmRecordWhereInput = { tenantId: user.tenantId, type: { in: accessible } };
  const ownViews: Prisma.CrmRecordWhereInput = {
    OR: [{ type: { notIn: ['lead-view', 'report-dashboard', 'lead-favourite'] } }, { ownerId: user.id }],
  };
  const sharedLists = { type: 'lead-list', data: { path: ['shared'], equals: true } };
  const listPrivacy = { OR: [{ type: { not: 'lead-list' } }, { ownerId: user.id }, sharedLists] };
  const sharedBoards = { type: 'report-board', AND: [{ data: { path: ['shared'], equals: true } }, { data: { path: ['archived'], equals: false } }] };
  const boardPrivacy = { OR: [{ type: { not: 'report-board' } }, { ownerId: user.id }, sharedBoards] };
  if (user.role === 'ADMIN') return { ...scope, AND: [ownViews, listPrivacy, boardPrivacy] };
  const sameBranch = user.branch ? { branch: { in: [user.branch, ''] } } : {};
  const personallyAssigned: Prisma.CrmRecordWhereInput[] = [
    { type: { in: ['report-dashboard', 'report-board'] }, ownerId: user.id },
    sharedBoards,
    { type: 'tasks-workflows', data: { path: ['approverId'], equals: user.id }, ...sameBranch },
  ];
  const restricted: Prisma.CrmRecordWhereInput[] = [ownViews, listPrivacy, boardPrivacy];
  if (!allowedArea(user, 'voice')) restricted.push({ NOT: { type: 'communications', data: { path: ['channel'], equals: 'call' } } });
  if (!allowedArea(user, 'documents')) restricted.push({ NOT: { type: 'notification', OR: [{ identity: { startsWith: 'doc:' } }, { title: 'Document uploaded' }] } });
  if (user.role === 'HR') return { ...scope, AND: restricted, OR: [{ type: { in: hr }, ...(user.branch ? { branch: user.branch } : {}), ...(user.department ? { data: { path: ['department'], equals: user.department } } : {}) }, { type: { in: ['tasks-workflows', 'notification'] }, ownerId: user.id }, { type: { in: ['org-branch', 'org-department', 'task-board'] } }, ...personallyAssigned] };
  if (user.role === 'MANAGER') return { ...scope, type: { in: accessible.filter(type => !hr.includes(type)) }, AND: restricted, ...sameBranch };
  if (user.role === 'CALLER') return { ...scope, AND: [...restricted, { OR: [
    { type: { in: [...directory, 'message-template', 'ai-agent', 'ai-knowledge', 'lead-stage', 'lead-field', 'lead-tag', 'task-board', 'sales-pipeline'] } },
    { type: 'communications', data: { path: ['channel'], equals: 'internal' }, ...sameBranch },
    { type: { in: [...admissions, 'call-job', 'notification'] }, ownerId: user.id, ...sameBranch },
    { type: 'lead-view', ownerId: user.id },
    { type: 'lead-list', ownerId: user.id },
    sharedLists,
    { type: 'lead-favourite', ownerId: user.id },
    ...personallyAssigned,
  ] }] };
  return { ...scope, type: { in: [] } };
}

function canWrite(user: SessionUser, type: string) {
  if (!types.includes(type) || internal.includes(type) || !allowedRecord(user, type)) return false;
  if (user.role === 'ADMIN') return true;
  if (organizations.includes(type) || ['lead-stage', 'lead-field', 'lead-tag', 'lead-routing', 'task-board', 'sales-pipeline'].includes(type)) return false;
  if (type === 'report-dashboard' || type === 'report-board') return user.role !== 'PARTNER';
  if (type === 'lead-view' || type === 'lead-list') return user.role === 'MANAGER' || user.role === 'CALLER';
  if (user.role === 'MANAGER') return !hr.includes(type);
  if (user.role === 'HR') return hr.includes(type) || type === 'tasks-workflows';
  return user.role === 'CALLER' && admissions.includes(type) && type !== 'communications';
}

@Injectable()
export class RecordsService {
  constructor(private readonly db: PrismaService) {}

  async list(user: SessionUser, type?: string, cursor?: string) {
    const scope = recordScope(user);
    const rows = await this.db.crmRecord.findMany({ where: { AND: [scope, ...(type ? [{ type }] : []), ...(cursor ? [{ id: { lt: cursor } }] : [])] }, orderBy: { id: 'desc' }, take: 200 });
    const shared = rows.filter(row => row.type === 'lead-list' && row.ownerId !== user.id && Array.isArray((row.data as Values).members));
    if (shared.length) {
      const ids = [...new Set(shared.flatMap(row => (row.data as Values).members as string[]))];
      const visible = new Set((await this.db.crmRecord.findMany({ where: { AND: [scope, { type: 'leads', id: { in: ids } }] }, select: { id: true } })).map(row => row.id));
      for (const row of shared) {
        const data = row.data as Values;
        row.data = { ...data, members: (data.members as string[]).filter(id => visible.has(id)) };
      }
    }
    return rows;
  }

  async validate(tx: Prisma.TransactionClient, user: SessionUser, type: string, data: Values, existingId?: string, previous?: Values) {
    if (type === 'appointments') validateAppointment(data);
    if (type === 'sales-pipeline') await validatePipeline(tx, user.tenantId, data, previous, existingId);
    if (type === 'lead-routing') await validateLeadRouting(tx, user.tenantId, data);
    if (type === 'lead-tag') {
      data.status ||= 'Active';
      if (!['Active', 'Archived'].includes(String(data.status))) throw new BadRequestException('Choose Active or Archived');
    }
    if (type === 'lead-list') {
      const parsed = leadList.safeParse(data);
      if (!parsed.success) throw new BadRequestException('Choose a valid lead list and date filters');
      const members = parsed.data.mode === 'Fixed' ? [...new Set(parsed.data.members)] : [];
      if (members.length && JSON.stringify(previous?.members) !== JSON.stringify(members) &&
        members.length !== await tx.crmRecord.count({ where: { AND: [recordScope(user), { type: 'leads', id: { in: members } }] } })) {
        throw new BadRequestException('Select leads from your workspace');
      }
      Object.assign(data, parsed.data, { members });
    }
    if (type === 'leads' || type === 'opportunity') await validatePipelineEntry(tx, user.tenantId, type, data, previous);
    if (['company', 'contact'].includes(type)) {
      data.status ||= 'Active';
      if (!['Active', 'Archived'].includes(String(data.status))) throw new BadRequestException('Choose Active or Archived');
      if (data.email && typeof data.email !== 'string') throw new BadRequestException('Enter a valid email address');
      if (data.phone && typeof data.phone !== 'string') throw new BadRequestException('Enter a valid phone number');
    }
    if (type === 'opportunity') {
      data.currency ||= 'INR';
      if (!forecastCurrencies.safeParse(data.currency).success) throw new BadRequestException('Choose a valid opportunity currency');
      if (data.customerPhase && !customerPhases.includes(String(data.customerPhase))) throw new BadRequestException('Choose a valid customer phase');
      if ([data.expectedClose, data.nextReview].some(date => date && !z.iso.date().safeParse(date).success)) throw new BadRequestException('Enter valid opportunity dates');
    }
    if (type === 'lead-field') await validateLeadField(tx, user.tenantId, data, existingId);
    if (type === 'leads' && data.archived !== undefined && typeof data.archived !== 'boolean') throw new BadRequestException('Choose a valid lead archive state');
    if (type === 'ai-agent' && data.accessMode && !['All AI-enabled staff', 'Admins and managers', 'Admins only'].includes(String(data.accessMode))) throw new BadRequestException('Choose a valid AI agent access policy');
    if (type === 'leads' && data.forecastAmount !== undefined && data.forecastAmount !== null && data.forecastAmount !== '' && !leadForecast.safeParse(data).success) throw new BadRequestException('Enter a forecast value, currency and expected closing date');
    if (type === 'report-dashboard' && data.reportKind === 'builder' && !savedReport.safeParse(data).success) throw new BadRequestException('Choose a valid report measure, chart and date range');
    if (type === 'report-dashboard' && data.reportKind === 'builder' && data.group === 'Custom lead field' && data.archived !== true) {
      if (!allowedArea(user, 'leads') || typeof data.customField !== 'string' || !data.customField ||
        !await tx.crmRecord.findFirst({ where: { id: data.customField, tenantId: user.tenantId, type: 'lead-field' }, select: { id: true } })) {
        throw new BadRequestException('Choose a custom lead field in this workspace');
      }
    }
    if (type === 'report-dashboard' && existingId && (data.reportKind || '') !== (previous?.reportKind || '')) throw new BadRequestException('Create a new report to use a different report type');
    if (type === 'report-board') {
      const payload = reportBoard.safeParse({ shared: data.shared, archived: data.archived, widgets: data.widgets });
      if (!payload.success) throw new BadRequestException('Choose the visibility and reports for this dashboard');
      let input: unknown;
      try { input = JSON.parse(payload.data.widgets); } catch { throw new BadRequestException('Choose valid dashboard reports'); }
      const parsed = reportWidgets.safeParse(input);
      if (!parsed.success) throw new BadRequestException('Choose up to eight valid dashboard reports');
      const fields = [...new Set(parsed.data.filter(widget => widget.group === 'Custom lead field').map(widget => widget.customField || ''))];
      if (fields.length && (!allowedArea(user, 'leads') || fields.includes('') ||
        (!payload.data.archived && fields.length !== await tx.crmRecord.count({ where: { tenantId: user.tenantId, type: 'lead-field', id: { in: fields } } })))) {
        throw new BadRequestException('Choose custom lead fields in this workspace');
      }
      for (const key of Object.keys(data)) delete data[key];
      Object.assign(data, payload.data, { widgets: JSON.stringify(parsed.data) });
    }
    if (type === 'automation') {
      delete data.planActorId;
      if (data.planMode === 'workflow') {
        const plan = readAutomationPlan(data.planSteps);
        const audience = readWorkflowAudience(data.planAudience);
        const source = recordTypeForTrigger(data.trigger);
        if (!plan || !source || !['Active', 'Paused'].includes(String(data.status))) throw new BadRequestException('Choose a trigger and provide up to 24 valid workflow steps');
        if (!audience) throw new BadRequestException('Choose valid audience filters');
        if ((audience.stage || audience.source || audience.priority || audience.tag) && (!allowedArea(user, 'leads') || !['leads', 'communications', 'tasks-workflows', 'sales-finance'].includes(source))) {
          throw new BadRequestException('This trigger cannot filter by lead details');
        }
        if (audience.owner && audience.owner !== 'unassigned' && !await tx.user.findFirst({ where: { id: audience.owner, tenantId: user.tenantId, role: { not: 'PARTNER' } }, select: { id: true } })) throw new BadRequestException('Choose a workspace owner');
        if (audience.tag && !await tx.crmRecord.findFirst({ where: { id: audience.tag, tenantId: user.tenantId, type: 'lead-tag' }, select: { id: true } })) throw new BadRequestException('Choose a workspace lead tag');
        if (!allowedRecord(user, source) || (source === 'communications' && !allowedArea(user, 'voice'))) throw new ForbiddenException('Your account cannot access this automation trigger');
        const actions = planInstructions(plan);
        if (actions.some(step => step.kind === 'task') && !allowedArea(user, 'tasks')) throw new ForbiddenException('Your account cannot create tasks');
        const destinations = [...new Set(actions.flatMap(step => step.kind === 'delivery' ? [step.destination] : []))];
        if (destinations.length && data.status === 'Active' && destinations.length !== await tx.crmRecord.count({
          where: { tenantId: user.tenantId, type: 'provider-config', identity: { in: destinations } },
        })) throw new BadRequestException('Connect each destination in Settings → Integrations before activating this workflow');
        const stageSteps = actions.flatMap(step => step.kind === 'stage' ? [step.stage] : []);
        if (stageSteps.length) {
          if (!allowedArea(user, 'leads')) throw new ForbiddenException('Your account cannot access lead stages');
          if (!['leads', 'communications', 'sales-finance'].includes(source)) throw new BadRequestException('This trigger cannot update a lead stage');
          const active = await activeLeadStages(tx, user.tenantId);
          if (stageSteps.some(stage => !active.has(stage))) throw new BadRequestException('Choose active lead stages for this workflow');
        }
        data.planSteps = JSON.stringify(plan);
        data.planAudience = JSON.stringify(audience);
        data.planActorId = user.id;
        delete data.action;
        delete data.delay;
      }
    }
    if (type === 'automation' && data.trigger === 'Invoice paid' && data.status === 'Active') {
      if (!allowedArea(user, 'finance')) throw new ForbiddenException('Your account cannot access invoice payments');
      if (data.action === 'Queue a call') throw new BadRequestException('Use a lead-created trigger to queue calls');
      if (data.action === 'Qualify the lead' && !allowedArea(user, 'leads')) throw new ForbiddenException('Your account cannot access lead stages');
      if (data.action === 'Change the linked lead stage') {
        if (!allowedArea(user, 'leads')) throw new ForbiddenException('Your account cannot access lead stages');
        const next = data.targetLeadStage;
        if (typeof next !== 'string' || !(await activeLeadStages(tx, user.tenantId)).has(next)) throw new BadRequestException('Choose an active lead stage');
      }
    }
    if (type === 'automation' && data.action === 'Change the linked lead stage' && data.trigger !== 'Invoice paid') throw new BadRequestException('Choose the invoice paid trigger for this action');
    const destination = type === 'automation' && destinationForAction(data.action);
    if (destination && data.status === 'Active') {
      const source = recordTypeForTrigger(data.trigger);
      if (!source) throw new BadRequestException('Choose a trigger for this automation');
      if (!allowedRecord(user, source) || (source === 'communications' && !allowedArea(user, 'voice'))) throw new ForbiddenException('Your account cannot access this automation trigger');
      const configured = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId: user.tenantId, type: 'provider-config', identity: destination } }, select: { id: true } });
      if (!configured) throw new BadRequestException('Connect the destination in Settings → Integrations before activating this rule');
    }
    if (typeof data.email === 'string' && data.email) {
      const email = z.email().safeParse(data.email.trim().toLowerCase());
      if (!email.success) throw new BadRequestException('Enter a valid email address');
      data.email = email.data;
    }
    if (type === 'student' && data.email && typeof data.email !== 'string') throw new BadRequestException('Enter a valid email address');
    if (type === 'student' && typeof data.phone === 'string') {
      const phone = data.phone.trim().replace(/[\s()-]/g, '');
      if (phonePattern.test(phone)) {
        data.phone = phone;
        const phoneMatch = data.email ? { identity: `phone:${phone}` } : { data: { path: ['phone'], equals: phone } };
        if (await tx.crmRecord.findFirst({ where: { tenantId: user.tenantId, type: 'student', ...(existingId ? { id: { not: existingId } } : {}), ...phoneMatch }, select: { id: true } })) throw new ConflictException('A student with this phone number already exists');
      }
    }
    if (type === 'student' && (typeof data.email !== 'string' || !data.email)) {
      if (typeof data.phone !== 'string' || !phonePattern.test(data.phone)) throw new BadRequestException('Enter an email address or a phone number with country code');
    }
    if (type === 'tasks-workflows' && data.status === 'Approval needed' && !data.approverId) throw new BadRequestException('Select an approver');
    if (type === 'tasks-workflows') await applyTaskBoard(tx, user.tenantId, data, previous);
    if (type === 'task-board') Object.assign(data, validateTaskBoard(data));
    if (['applications', 'visa-tracker', 'partner-assignment'].includes(type) && !data.studentId) throw new BadRequestException('Select a student');
    if (['quote', 'sales-finance'].includes(type) && !data.studentId && !data.leadId && !data.billingName) throw new BadRequestException('Select a student or lead, or enter the billing name');
    if (['applications', 'courses'].includes(type) && !data.universityId) throw new BadRequestException('Select a university');
    if (type === 'partner-assignment' && !data.partnerId) throw new BadRequestException('Select a partner');
    if (['partners', 'universities'].includes(type) && data.commission !== undefined && data.commission !== '' && (typeof data.commission !== 'number' || data.commission < 0 || data.commission > 100)) throw new BadRequestException('Commission must be between 0% and 100%');
    if (type === 'payment' && !data.invoiceId) throw new BadRequestException('Select an invoice');
    if (type === 'payment') {
      if (typeof data.amount !== 'number' || data.amount <= 0) throw new BadRequestException('Enter a payment amount greater than zero');
      data.status ||= 'Pending';
      if (!['Pending', 'Received', 'Refunded'].includes(String(data.status))) throw new BadRequestException('Choose a valid payment status');
    }
    if (data.expires && (typeof data.expires !== 'string' || !z.iso.date().safeParse(data.expires).success)) throw new BadRequestException('Enter a valid expiry date');
    if (data.amount !== undefined && data.amount !== '' && (typeof data.amount !== 'number' || data.amount < 0 || data.amount > 1e12)) throw new BadRequestException('Enter a valid non-negative amount');
    if (type === 'payroll') {
      for (const key of ['deductions', 'incentive']) {
        const amount = data[key];
        if (amount !== undefined && amount !== '' && (typeof amount !== 'number' || amount < 0 || amount > 1e12)) throw new BadRequestException(`Enter valid payroll ${key}`);
      }
      data.net = (Math.round(Number(data.amount || 0) * 100) + Math.round(Number(data.incentive || 0) * 100) - Math.round(Number(data.deductions || 0) * 100)) / 100;
      if (data.net < 0) throw new BadRequestException('Deductions exceed the gross pay and incentives');
    }
    if (type === 'leads') {
      if (data.tagIds !== undefined) {
        const ids = z.array(z.string().min(1).max(80)).max(30).safeParse(data.tagIds);
        if (!ids.success) throw new BadRequestException('Select up to 30 lead tags');
        const retained = Array.isArray(previous?.tagIds) ? previous.tagIds : [];
        const added = [...new Set(ids.data.filter(id => !retained.includes(id)))];
        if (added.length && await tx.crmRecord.count({ where: { tenantId: user.tenantId, type: 'lead-tag', id: { in: added }, data: { path: ['status'], equals: 'Active' } } }) !== added.length) throw new BadRequestException('Select active workspace tags');
        data.tagIds = [...new Set(ids.data)];
      }
      const score = data.score === '' || data.score === undefined ? (data.email ? 20 : 0) + (data.phone ? 20 : 0) + (data.destination ? 25 : 0) + (data.course ? 25 : 0) : Number(data.score);
      if (!Number.isInteger(score) || score < 0 || score > 100) throw new BadRequestException('Score must be between 0 and 100');
      data.score = score;
    }
    if (type === 'lead-stage') {
      data.status ||= 'Active';
      if (!['Active', 'Archived'].includes(String(data.status))) throw new BadRequestException('Choose an active or archived stage');
      if (data.position !== undefined && data.position !== '' && (typeof data.position !== 'number' || !Number.isInteger(data.position) || data.position < 0 || data.position > 1000)) {
        throw new BadRequestException('Stage order must be a whole number between 0 and 1,000');
      }
    }
    for (const [key, relatedType] of Object.entries(relations)) {
      const id = data[key];
      if (!id) continue;
      const related = typeof id === 'string' ? await tx.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: relatedType }] }, select: { data: true } }) : null;
      if (!related) throw new BadRequestException(`Invalid ${key}`);
      const relatedData = related.data as Values;
      if (key === 'applicationId' && data.studentId && relatedData.studentId !== data.studentId) throw new BadRequestException('Select an application for this student');
      if (key === 'courseId' && data.universityId && relatedData.universityId !== data.universityId) throw new BadRequestException('Select a course from this university');
      if (key === 'invoiceId' && type === 'payment') {
        if (relatedData.razorpayState === 'created' && data.status !== previous?.status && ['Received', 'Refunded'].includes(String(data.status))) throw new BadRequestException('Cancel the active Razorpay link before changing receipts for this invoice');
        if (['Void', 'Draft'].includes(String(relatedData.status))) throw new BadRequestException('Payments require an issued invoice');
        if (data.currency && data.currency !== (relatedData.currency || 'INR')) throw new BadRequestException('Use the currency of the invoice');
        data.currency = relatedData.currency || 'INR';
      }
    }
    if (type === 'sales-finance' && data.paymentLink && !/^https:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(String(data.paymentLink))) throw new BadRequestException('The payment link must use HTTPS');
    const personalView = ['report-dashboard', 'report-board', 'lead-view', 'lead-list'].includes(type);
    const ownerId = personalView || user.role === 'CALLER' || user.role === 'HR' && type === 'tasks-workflows' ? user.id : typeof data.ownerId === 'string' && data.ownerId ? data.ownerId : null;
    if (type === 'tasks-workflows' && data.status === 'Approval needed' && user.role === 'CALLER' && data.approverId === ownerId) throw new BadRequestException('Choose a different staff member to approve this task');
    const staffKeys = ['employeeId', 'approverId', 'partnerUserId'];
    const ids = [...new Set([ownerId, ...staffKeys.map(key => typeof data[key] === 'string' && data[key] ? String(data[key]) : null)].filter((id): id is string => Boolean(id)))];
    const users = ids.length ? await tx.user.findMany({ where: { id: { in: ids }, tenantId: user.tenantId, isActive: true, ...(['MANAGER', 'HR'].includes(user.role) && user.branch ? { branch: user.branch } : {}), ...(user.role === 'HR' && user.department ? { department: user.department } : {}) }, select: { id: true, name: true, role: true, branch: true, department: true } }) : [];
    if (ids.length !== users.length) throw new BadRequestException('Select an active user in your workspace');
    for (const key of ['ownerId', ...staffKeys]) {
      const staff = users.find(candidate => candidate.id === (key === 'ownerId' ? ownerId : data[key]));
      if (staff && (key === 'partnerUserId' ? staff.role !== 'PARTNER' : staff.role === 'PARTNER')) throw new BadRequestException('The selected user has an incompatible role');
      if (staff && key === 'approverId' && user.role === 'CALLER' && (!['ADMIN', 'MANAGER'].includes(staff.role) || (user.branch && staff.branch && staff.branch !== user.branch))) throw new BadRequestException('Choose a manager or admin for your branch');
    }
    const owner = users.find(candidate => candidate.id === ownerId);
    const employee = hr.includes(type) ? users.find(candidate => candidate.id === data.employeeId) : undefined;
    const branch = organizations.includes(type) || ['lead-view', 'lead-list', 'lead-stage', 'lead-field', 'lead-tag', 'lead-routing', 'task-board', 'sales-pipeline', 'report-board'].includes(type) ? '' : employee?.branch || owner?.branch || user.branch;
    if (hr.includes(type)) data.department = employee?.department || user.department;
    if (owner) { data.ownerId = owner.id; data.owner = owner.name; }
    else { delete data.ownerId; delete data.owner; }
    const identity = type === 'student' ? (data.email ? String(data.email) : `phone:${data.phone}`) : type === 'contact' ? (data.leadId ? `lead:${data.leadId}` : null) : type === 'lead-routing' ? String(data.source || '*') : undefined;
    return { ownerId, branch, ...(identity !== undefined ? { identity } : {}) };
  }

  async create(user: SessionUser, input: Input) {
    const internalChat = input.type === 'communications' && input.data.channel === 'internal' && allowedArea(user, 'communications') && ['ADMIN', 'MANAGER', 'CALLER'].includes(user.role);
    if ((!canWrite(user, input.type) && !internalChat) || (input.type === 'communications' && !internalChat)) throw new ForbiddenException();
    if (input.type === 'leads' && input.data.status === 'Converted') throw new BadRequestException('Use Convert to student');
    if (input.type === 'tasks-workflows' && input.data.status === 'Completed' && input.data.approverId) throw new BadRequestException('Send this task for approval before completing it');
    if (input.type === 'commission' && (input.data.paymentId || input.data.calculated)) throw new BadRequestException('Calculated commissions are generated from payments');
    if (input.type === 'broadcast' && !['Draft', 'Ready for review'].includes(String(input.data.status))) throw new BadRequestException('Create a broadcast draft or mark it ready for review');
    if (input.type === 'payment' && input.data.status === 'Refunded') throw new BadRequestException('Record the payment before refunding it');
    const organization = organizations.includes(input.type);
    const customLeadStage = input.type === 'lead-stage';
    if (customLeadStage && (input.title.length > 60 || stages.some(stage => stage.toLowerCase() === input.title.toLowerCase()))) {
      throw new BadRequestException('Choose a stage name of up to 60 characters that differs from the built-in stages');
    }
    if (organization && input.title.length > 80) throw new BadRequestException('Organization names must be 80 characters or fewer');
    try {
      return await this.db.$transaction(async tx => {
        const data = input.type === 'appointments' ? appointmentInput(input.data) : { ...input.data };
        if (input.type === 'leads') delete data.mergedIntoId;
        applyBillingLines(input.type, data);
        if (input.type === 'sales-finance') {
          preservePaymentLink(data);
          if (['Partially paid', 'Paid'].includes(String(data.status))) throw new BadRequestException('Record a payment to update the invoice balance');
          data.received = 0;
          data.outstanding = Number(data.amount || 0);
        }
        if (input.type === 'payment') {
          delete data.verifiedProvider;
          delete data.refundedAmount;
          if (typeof data.invoiceId === 'string' && data.invoiceId) await lockInvoice(tx, user.tenantId, data.invoiceId);
        }
        if (internalChat) {
          if (typeof data.message !== 'string' || !data.message.trim() || typeof data.recipient !== 'string' || !data.recipient.trim()) throw new BadRequestException('A team thread and a message are required');
          Object.assign(data, { ownerId: user.id, status: 'Sent', direction: 'outbound' });
        }
        if (input.type === 'student') data.stage ||= String(data.status || 'New lead');
        const fields = await this.validate(tx, user, input.type, data);
        if (input.type === 'leads') await validateLeadValues(tx, user.tenantId, data);
        await setBillingDocument(tx, user.tenantId, input.type, data);
        if (input.type === 'appointments') await protectPublicBookings(tx, user.tenantId, fields.ownerId ?? null, data);
        if (input.type === 'tasks-workflows' && data.status === 'Approval needed') await this.taskNotice(tx, user.tenantId, String(data.approverId), input.title, 'Review requested');
        const identity = input.type === 'task-board' ? taskBoardIdentity(input.title, data) : input.type === 'sales-pipeline' ? `${data.holds}:${input.title.toLowerCase()}` : organization || customLeadStage || ['lead-field', 'lead-tag'].includes(input.type) ? input.title.toLowerCase() : undefined;
        const record = await tx.crmRecord.create({ data: { tenantId: user.tenantId, type: input.type, title: input.title, data, ...fields, ...(identity ? { identity } : {}) } });
        if (input.type === 'payment') await this.updateInvoice(tx, user, String(data.invoiceId), record.id, data);
        await this.audit(tx, user, 'create', record.type, record.id);
        return record;
      });
    } catch (error) { this.translate(error, input.type); }
  }

  async update(user: SessionUser, id: string, input: z.infer<typeof recordPatch>) {
    try {
      return await this.db.$transaction(async tx => {
        const scope = { id, AND: [recordScope(user)] };
        let existing = await tx.crmRecord.findFirst({ where: scope });
        if (existing && ['sales-finance', 'quote', 'payment', 'commission'].includes(existing.type)) {
          const invoiceId = ['payment', 'commission'].includes(existing.type) ? (existing.data as Values).invoiceId : id;
          if (typeof invoiceId === 'string' && invoiceId) {
            await lockInvoice(tx, user.tenantId, invoiceId);
            existing = await tx.crmRecord.findFirst({ where: scope });
          }
        }
        if (!existing) throw new NotFoundException('Record not found');
        if (!canWrite(user, existing.type) || existing.type === 'communications') throw new ForbiddenException();
        const previous = existing.data as Values;
        const data = { ...previous, ...(existing.type === 'appointments' ? appointmentInput(input.data || {}) : input.data) };
        if (existing.type === 'leads') {
          delete data.mergedIntoId;
          if (previous.mergedIntoId) {
            if (data.archived !== true) throw new BadRequestException('This lead is part of a merged record');
            data.mergedIntoId = previous.mergedIntoId;
          }
        }
        if (existing.type === 'payment') {
          if (previous.verifiedProvider) throw new BadRequestException('This payment is verified by Razorpay');
          delete data.verifiedProvider;
          delete data.refundedAmount;
        }
        applyBillingLines(existing.type, data);
        const organization = organizations.includes(existing.type);
        if (existing.type === 'task-board' && Boolean(previous.defaultBoard) !== Boolean(data.defaultBoard)) throw new BadRequestException('The default board designation cannot be changed');
        if (organization && input.title && input.title.length > 80) throw new BadRequestException('Organization names must be 80 characters or fewer');
        if (existing.type === 'lead-stage' && input.title && input.title !== existing.title) throw new BadRequestException('Create a new stage to use a different name');
        if (existing.type === 'broadcast' && ![previous.status, data.status].every(status => ['Draft', 'Ready for review'].includes(String(status)))) throw new BadRequestException('Queued broadcasts are locked against changes');
        if (existing.type === 'commission' && previous.calculated === true) {
          for (const key of ['paymentId', 'invoiceId', 'partnerId', 'amount', 'paidAmount', 'currency', 'calculated', 'rate']) {
            if (data[key] !== previous[key]) throw new BadRequestException('This commission is calculated from a payment');
          }
          if (data.status !== previous.status && (!['Pending', 'Approved', 'Paid'].includes(String(data.status)) || ['Paid', 'Reversed', 'Recovery due'].includes(String(previous.status)))) throw new BadRequestException('This commission status cannot be changed');
          if (data.status === 'Paid') data.paidAmount = data.amount;
        }
        if (existing.type === 'commission' && previous.calculated !== true && (data.calculated || data.paymentId)) throw new BadRequestException('Calculated commissions are generated from payments');
        if (existing.type === 'leads' && data.status !== previous.status && [data.status, previous.status].includes('Converted')) throw new BadRequestException('Converted leads are linked to students');
        if (['report-dashboard', 'report-board', 'lead-list'].includes(existing.type) && existing.ownerId !== user.id) throw new ForbiddenException();
        if (existing.type === 'tasks-workflows') {
          if (['CALLER', 'HR'].includes(user.role) && existing.ownerId !== user.id) throw new ForbiddenException('Only the assignee can edit this task');
          if (previous.status === 'Approval needed' && (data.status !== previous.status || data.approverId !== previous.approverId)) throw new BadRequestException('Use the task approval action');
          if (previous.status !== 'Completed' && data.status === 'Completed' && data.approverId) throw new BadRequestException('Send this task for approval before completing it');
        }
        if (existing.type === 'payment' && data.invoiceId !== previous.invoiceId) throw new BadRequestException('A recorded payment cannot be moved to another invoice');
        if (existing.type === 'payment' && data.status === 'Refunded' && !['Received', 'Refunded'].includes(String(previous.status))) throw new BadRequestException('Only a received payment can be refunded');
        if (existing.type === 'payment' && ['Received', 'Refunded'].includes(String(previous.status)) && (data.amount !== previous.amount || data.status === 'Pending' || previous.status === 'Refunded' && data.status !== previous.status)) throw new BadRequestException('A received payment can be refunded or have its reference corrected');
        if (existing.type === 'sales-finance' && Number(previous.received) > 0 && ['studentId', 'leadId', 'partnerId', 'amount', 'currency', 'status', 'billingLines'].some(key => data[key] !== previous[key])) throw new BadRequestException('Payment activity determines this invoice balance and status');
        if (existing.type === 'sales-finance') {
          preservePaymentLink(data, previous);
          if (data.status !== previous.status && ['Partially paid', 'Paid'].includes(String(data.status))) throw new BadRequestException('Record a payment to update the invoice balance');
          data.received = Number(previous.received || 0);
          data.outstanding = Math.max(0, Math.round((Number(data.amount || 0) - data.received) * 100) / 100);
        }
        if (existing.type === 'student' && input.data?.status) data.stage = String(data.status);
        const fields = await this.validate(tx, user, existing.type, data, existing.id, previous);
        if (existing.type === 'leads' && input.data?.leadFieldValues !== undefined) await validateLeadValues(tx, user.tenantId, data, previous);
        await setBillingDocument(tx, user.tenantId, existing.type, data, previous);
        if (existing.type === 'appointments' && (fields.ownerId !== existing.ownerId || ['due', 'endsAt', 'status'].some(key => data[key] !== previous[key]))) {
          await protectPublicBookings(tx, user.tenantId, fields.ownerId ?? null, data, existing.id);
        }
        const title = input.title || existing.title;
        const identity = existing.type === 'task-board' ? taskBoardIdentity(title, data) : existing.type === 'sales-pipeline' ? `${data.holds}:${title.toLowerCase()}` : organization || ['lead-field', 'lead-tag'].includes(existing.type) ? title.toLowerCase() : undefined;
        const record = await tx.crmRecord.update({ where: { id, updatedAt: existing.updatedAt }, data: { ...(input.title ? { title } : {}), data, ...fields, ...(identity ? { identity } : {}) } });
        if (organization && record.title !== existing.title) await this.renameOrganization(tx, user.tenantId, existing.type, existing.title, record.title);
        if (existing.type === 'payment') await this.updateInvoice(tx, user, String(data.invoiceId), record.id, data);
        if (existing.type === 'tasks-workflows' && previous.status !== 'Approval needed' && data.status === 'Approval needed') await this.taskNotice(tx, user.tenantId, String(data.approverId), record.title, 'Review requested');
        await this.audit(tx, user, 'update', record.type, record.id);
        return record;
      });
    } catch (error) { this.translate(error); }
  }

  async convert(user: SessionUser, id: string) {
    if (!canWrite(user, 'leads')) throw new ForbiddenException();
    try {
      return await this.db.$transaction(async tx => {
        await lockPortal(tx, user.tenantId);
        const lead = await tx.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'leads' }] } });
        if (!lead) throw new NotFoundException('Lead not found');
        const leadData = lead.data as Values;
        if (leadData.archived === true) throw new ConflictException('Restore this lead before converting it');
        if (leadData.status === 'Converted') throw new ConflictException('Lead was already converted');
        const { email, phone, destination, course, notes, score, ownerId, emailOptIn, whatsappOptIn } = leadData;
        const data: Values = { email: email ?? '', phone: phone ?? '', destination: destination ?? '', course: course ?? '', notes: notes ?? '', score: score ?? 0, ownerId: ownerId ?? '', leadId: id, stage: 'Counselling', status: 'Counselling', emailOptIn: emailOptIn === true, whatsappOptIn: whatsappOptIn === true };
        const fields = await this.validate(tx, user, 'student', data);
        const student = await tx.crmRecord.create({ data: { tenantId: user.tenantId, type: 'student', title: lead.title, data, ...fields } });
        await tx.vaultDocument.updateMany({ where: { tenantId: user.tenantId, leadId: id, studentId: null }, data: { studentId: student.id } });
        await tx.crmRecord.update({ where: { id, updatedAt: lead.updatedAt }, data: { data: { ...leadData, status: 'Converted', studentId: student.id } } });
        await this.audit(tx, user, 'convert', 'leads', id);
        await this.audit(tx, user, 'create', 'student', student.id);
        return student;
      });
    } catch (error) { this.translate(error, 'student'); }
  }

  async mergeLeads(user: SessionUser, primaryId: string, duplicateId: string) {
    if (!canWrite(user, 'leads')) throw new ForbiddenException();
    if (primaryId === duplicateId) throw new BadRequestException('Choose two different leads');
    try {
      return await this.db.$transaction(async tx => {
        await tx.$queryRaw`SELECT 1::int AS locked FROM pg_advisory_xact_lock(hashtextextended(${'lead-merge:' + user.tenantId}, 0))`;
        const rows = await tx.crmRecord.findMany({ where: { AND: [recordScope(user), { type: 'leads', id: { in: [primaryId, duplicateId] } }] } });
        const primary = rows.find(row => row.id === primaryId);
        const duplicate = rows.find(row => row.id === duplicateId);
        if (!primary || !duplicate) throw new NotFoundException('Lead not found');
        const data = { ...primary.data as Values };
        const other = duplicate.data as Values;
        if (other.mergedIntoId === primaryId) return primary;
        if (data.archived === true || other.archived === true || other.status === 'Converted') throw new ConflictException('Keep an active lead and choose an active, unconverted duplicate');
        const email = (value: Values[string]) => String(value || '').trim().toLowerCase();
        const phone = (value: Values[string]) => String(value || '').replace(/[^\d]/g, '');
        if (!(email(data.email) && email(data.email) === email(other.email)) && !(phone(data.phone).length >= 7 && phone(data.phone) === phone(other.phone))) {
          throw new BadRequestException('The two leads must share a phone number or email address');
        }
        for (const field of ['email', 'phone', 'birthDate', 'gender', 'address', 'addressLine2', 'city', 'state', 'postalCode', 'destination', 'course']) {
          if (!data[field] && typeof other[field] === 'string' && other[field]) {
            data[field] = other[field];
            if (field === 'email') data.emailOptIn = false;
            if (field === 'phone') Object.assign(data, { callConsent: false, aiCallConsent: false, whatsappOptIn: false });
          }
        }
        const saved = await tx.crmRecord.update({ where: { id: primaryId, updatedAt: primary.updatedAt }, data: { data } });
        await tx.crmRecord.update({ where: { id: duplicateId, updatedAt: duplicate.updatedAt }, data: { data: { ...other, archived: true, mergedIntoId: primaryId } } });
        await this.audit(tx, user, 'merge duplicate lead', 'leads', primaryId);
        await this.audit(tx, user, 'archived by merge', 'leads', duplicateId);
        return saved;
      });
    } catch (error) { this.translate(error); }
  }

  async timeline(user: SessionUser, id: string) {
    const scope = recordScope(user);
    const record = await this.db.crmRecord.findFirst({ where: { id, AND: [scope] }, select: { id: true, type: true, data: true } });
    if (!record) throw new NotFoundException('Record not found');
    const ids = [id];
    if (record.type === 'leads') {
      let parents = [id];
      while (parents.length && ids.length < 200) {
        const duplicates = await this.db.crmRecord.findMany({ where: { AND: [scope, { type: 'leads', id: { notIn: ids }, OR: parents.map(parent => ({ data: { path: ['mergedIntoId'], equals: parent } })) }] }, select: { id: true }, take: 200 - ids.length });
        parents = duplicates.map(row => row.id);
        ids.push(...parents);
      }
    }
    const audit = await this.db.auditEvent.findMany({ where: { resourceId: { in: ids }, tenantId: user.tenantId }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, action: true, resource: true, createdAt: true, detail: true } });
    if (!['student', 'leads', 'contact', 'opportunity'].includes(record.type)) return audit;
    const data = record.data as Values;
    const related: Prisma.CrmRecordWhereInput[] = [
      { data: { path: [record.type === 'student' ? 'studentId' : record.type === 'leads' ? 'leadId' : record.type === 'contact' ? 'contactId' : 'opportunityId'], equals: id } },
    ];
    if (record.type === 'leads') for (const merged of ids.slice(1)) related.push({ data: { path: ['leadId'], equals: merged } });
    if (typeof data.leadId === 'string' && data.leadId) related.push({ data: { path: ['leadId'], equals: data.leadId } });
    for (const contact of [data.phone, data.email]) {
      if (typeof contact === 'string' && contact) related.push({ data: { path: ['recipient'], equals: contact } });
    }
    const messages = await this.db.crmRecord.findMany({ where: { AND: [scope, { type: 'communications', OR: related }] }, select: { id: true, data: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 100 });
    const communications = messages.map(message => {
      const data = message.data as Values;
      return { id: message.id, resource: 'communications', createdAt: message.createdAt, action: [data.channel === 'call' ? 'Call' : data.direction === 'inbound' ? 'Received' : 'Sent', data.channel, data.channel === 'call' ? data.status : ''].filter(Boolean).join(' · '), detail: String(data.subject || data.summary || data.message || '') };
    });
    return [...audit, ...communications].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 100);
  }

  async recentNotes(user: SessionUser) {
    const audit = await this.db.auditEvent.findMany({
      where: { tenantId: user.tenantId, OR: [{ action: { startsWith: 'Note by ' } }, { action: { startsWith: 'Comment by ' } }] },
      orderBy: { createdAt: 'desc' }, take: 200, select: { id: true, resourceId: true, action: true, detail: true, createdAt: true },
    });
    if (!audit.length) return [];
    const ids = [...new Set(audit.flatMap(row => row.resourceId ? [row.resourceId] : []))];
    const visible = await this.db.crmRecord.findMany({ where: { id: { in: ids }, AND: [recordScope(user)] }, select: { id: true, title: true } });
    const records = new Map(visible.map(row => [row.id, row.title]));
    return audit.flatMap(row => {
      const title = row.resourceId ? records.get(row.resourceId) : undefined;
      return title ? [{ ...row, title }] : [];
    });
  }

  async comment(user: SessionUser, id: string, body: string) {
    const target = await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: { in: ['leads', 'contact', 'opportunity', 'tasks-workflows'] } }] }, select: { type: true } });
    if (!target) throw new NotFoundException('Record not found');
    return this.db.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action: `${target.type === 'tasks-workflows' ? 'Comment' : 'Note'} by ${user.name}`, resource: target.type, resourceId: id, detail: body }, select: { id: true, action: true, resource: true, createdAt: true, detail: true } });
  }

  async favourite(user: SessionUser, id: string, selected: boolean) {
    const lead = await this.db.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'leads' }] }, select: { id: true } });
    if (!lead) throw new NotFoundException('Lead not found');
    const key = { tenantId: user.tenantId, type: 'lead-favourite', identity: `${user.id}:${id}` };
    if (selected) await this.db.crmRecord.upsert({ where: { tenantId_type_identity: key }, update: {}, create: { ...key, ownerId: user.id, branch: user.branch, title: 'Favourite lead', data: { leadId: id } } });
    else await this.db.crmRecord.deleteMany({ where: { ...key, ownerId: user.id } });
    return { selected };
  }

  async reviewTask(user: SessionUser, id: string, decision: 'approve' | 'return') {
    return this.db.$transaction(async tx => {
      const task = await tx.crmRecord.findFirst({ where: { id, AND: [recordScope(user), { type: 'tasks-workflows' }] } });
      if (!task) throw new NotFoundException('Task not found');
      const data = task.data as Values;
      if (data.status !== 'Approval needed') throw new ConflictException('This task is not awaiting approval');
      if (data.approverId !== user.id) throw new ForbiddenException('Only the assigned approver can review this task');
      const status = decision === 'approve' ? 'Completed' : 'In progress';
      const saved = await tx.crmRecord.updateMany({ where: { id, updatedAt: task.updatedAt }, data: { data: { ...data, status } } });
      if (!saved.count) throw new ConflictException('The task changed. Refresh and try again.');
      await this.audit(tx, user, decision, task.type, id);
      if (task.ownerId) await this.taskNotice(tx, user.tenantId, task.ownerId, task.title, decision === 'approve' ? 'Task approved' : 'Task returned');
      return { status };
    });
  }

  private async taskNotice(tx: Prisma.TransactionClient, tenantId: string, userId: string, title: string, detail: string) {
    const owner = await tx.user.findFirst({ where: { id: userId, tenantId, isActive: true }, select: { branch: true } });
    if (owner) await tx.crmRecord.create({ data: { tenantId, branch: owner.branch, ownerId: userId, type: 'notification', title, data: { detail, status: 'Unread' } } });
  }

  private async renameOrganization(tx: Prisma.TransactionClient, tenantId: string, type: string, previous: string, next: string) {
    if (type === 'org-branch') {
      await tx.user.updateMany({ where: { tenantId, branch: previous }, data: { branch: next } });
      await tx.crmRecord.updateMany({ where: { tenantId, branch: previous }, data: { branch: next } });
    } else {
      await tx.user.updateMany({ where: { tenantId, department: previous }, data: { department: next } });
      const attached = await tx.crmRecord.findMany({ where: { tenantId, type: { in: hr }, data: { path: ['department'], equals: previous } }, select: { id: true, data: true, updatedAt: true } });
      for (const item of attached) {
        await tx.crmRecord.update({ where: { id: item.id, updatedAt: item.updatedAt }, data: { data: { ...item.data as Values, department: next } } });
      }
    }
  }

  audit(tx: Prisma.TransactionClient, user: { tenantId: string; id: string | null }, action: string, resource: string, resourceId: string) {
    return tx.auditEvent.create({ data: { tenantId: user.tenantId, userId: user.id, action, resource, resourceId } });
  }

  async updateInvoice(tx: Prisma.TransactionClient, user: { tenantId: string; id: string | null }, id: string, paymentId: string, payment: Values) {
    const invoice = await tx.crmRecord.findFirstOrThrow({ where: { id, tenantId: user.tenantId, type: 'sales-finance' } });
    const current = invoice.data as Values;
    const entries = await tx.crmRecord.findMany({ where: { tenantId: user.tenantId, type: 'payment', AND: [{ data: { path: ['invoiceId'], equals: id } }, { data: { path: ['status'], equals: 'Received' } }] }, select: { data: true } });
    const receivedCents = entries.reduce((total, item) => total + receivedPaymentCents(item.data as Values), 0);
    const dueCents = Math.round(Number(current.amount || 0) * 100);
    const status = receivedCents === 0 ? 'Issued' : receivedCents >= dueCents ? 'Paid' : 'Partially paid';
    const paidAt = status === 'Paid' ? current.paidAt || new Date().toISOString() : null;
    await tx.crmRecord.update({ where: { id, updatedAt: invoice.updatedAt }, data: { data: { ...current, status, paidAt, received: receivedCents / 100, outstanding: Math.max(dueCents - receivedCents, 0) / 100 } } });
    if (typeof current.partnerId !== 'string' || !current.partnerId) return;
    const identity = `payment:${paymentId}`;
    const key = { tenantId: user.tenantId, type: 'commission', identity };
    const existing = await tx.crmRecord.findUnique({ where: { tenantId_type_identity: key } });
    if (existing) {
      const commission = existing.data as Values;
      if (payment.verifiedProvider === 'Razorpay' && Number(payment.refundedAmount) > 0) {
        const amount = Math.round(receivedPaymentCents(payment) * Number(commission.rate) / 100) / 100;
        const paidAmount = Number(commission.paidAmount ?? (commission.status === 'Paid' ? commission.amount : 0));
        const status = paidAmount > amount ? 'Recovery due' : amount === 0 ? 'Reversed' : String(commission.status);
        if (amount !== commission.amount || status !== commission.status) {
          await tx.crmRecord.update({ where: { id: existing.id, updatedAt: existing.updatedAt }, data: { data: { ...commission, amount, paidAmount, status } } });
          await this.audit(tx, user, 'adjust commission for Razorpay refund', 'commission', existing.id);
        }
      } else if (payment.status === 'Refunded' && !['Reversed', 'Recovery due'].includes(String(commission.status))) {
        await tx.crmRecord.update({ where: { id: existing.id, updatedAt: existing.updatedAt }, data: { data: { ...commission, status: commission.status === 'Paid' ? 'Recovery due' : 'Reversed' } } });
        await this.audit(tx, user, 'reverse commission', 'commission', existing.id);
      }
      return;
    }
    if (payment.status !== 'Received') return;
    const partner = await tx.crmRecord.findFirst({ where: { id: current.partnerId, tenantId: user.tenantId, type: 'partners' }, select: { title: true, data: true } });
    if (!partner) return;
    const rate = Number((partner.data as Values).commission || 0);
    const amount = Math.round(receivedPaymentCents(payment) * rate / 100) / 100;
    if (!(rate > 0 && rate <= 100 && amount > 0)) return;
    const commission = await tx.crmRecord.create({ data: {
      ...key, title: `${partner.title.slice(0, 95)} · ${invoice.title.slice(0, 100)}`, branch: invoice.branch, ownerId: invoice.ownerId,
      data: { partnerId: current.partnerId, invoiceId: id, paymentId, rate, amount, currency: String(payment.currency || 'INR'), calculated: true, status: 'Pending' },
    } });
    await this.audit(tx, user, 'calculate commission', 'commission', commission.id);
  }

  private translate(error: unknown, type?: string): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') throw new ConflictException(type === 'student' ? 'A student with this contact already exists' : 'A record with this identifier already exists');
      if (error.code === 'P2025' || error.code === 'P2034') throw new ConflictException('This record changed. Refresh and try again.');
    }
    throw error;
  }
}
