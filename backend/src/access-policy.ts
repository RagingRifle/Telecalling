import { ForbiddenException } from '@nestjs/common';
import type { SessionUser } from './auth.js';

export const accessAreas = ['leads', 'students', 'applications', 'documents', 'voice', 'communications', 'appointments', 'tasks', 'automations', 'ai', 'catalogue', 'visa', 'finance', 'partners', 'reports', 'hr'] as const;
type AccessArea = typeof accessAreas[number];

const recordAreas: Record<AccessArea, string[]> = {
  leads: ['leads', 'lead-view', 'lead-list', 'lead-stage', 'lead-favourite', 'lead-field', 'lead-tag', 'lead-routing', 'company', 'contact', 'opportunity', 'sales-pipeline'], students: ['student'], applications: ['applications'], documents: [], voice: ['call-job'],
  communications: ['communications', 'message-template', 'broadcast', 'auto-reply'], appointments: ['appointments'], tasks: ['tasks-workflows', 'task-board'],
  automations: ['automation', 'automation-run'], ai: ['ai-agent', 'ai-knowledge'], catalogue: ['countries', 'universities', 'courses'], visa: ['visa-tracker'],
  finance: ['service', 'quote', 'sales-finance', 'payment', 'expense', 'commission'], partners: ['partners', 'partner-assignment', 'commission'],
  reports: ['scheduled-report', 'report-dashboard', 'report-board'], hr: ['hr-attendance', 'leave', 'payroll', 'shift', 'performance', 'timesheet', 'employee-expense'],
};

export function allowedArea(user: SessionUser, area: AccessArea) {
  return user.role === 'ADMIN' || !user.accessRestrictions?.includes(area);
}

export function requireArea(user: SessionUser, area: AccessArea) {
  if (!allowedArea(user, area)) throw new ForbiddenException('Your account is restricted from this area');
}

export function allowedRecord(user: SessionUser, type: string) {
  return accessAreas.every(area => allowedArea(user, area) || !recordAreas[area].includes(type));
}
