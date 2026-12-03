import { z } from 'zod';
import { destinationId } from './automation-destinations.js';

const message = z.string().trim().min(1).max(200);
const instruction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), title: message, dueIn: z.number().int().min(0).max(10_080) }),
  z.object({ kind: z.literal('notification'), title: message }),
  z.object({ kind: z.literal('stage'), stage: message }),
  z.object({ kind: z.literal('wait'), minutes: z.number().int().min(1).max(10_080) }),
  z.object({ kind: z.literal('delivery'), destination: destinationId }),
]);
const branch = z.object({
  kind: z.literal('branch'), field: z.enum(['Status', 'Priority', 'Source']), equals: message,
  yes: z.array(instruction).max(6), no: z.array(instruction).max(6),
}).refine(value => value.yes.length + value.no.length > 0);
const step = z.union([instruction, branch]);
const plan = z.array(step).min(1).max(12).refine(steps => steps.some(item => item.kind !== 'wait') &&
  steps.reduce((count, item) => count + (item.kind === 'branch' ? 1 + item.yes.length + item.no.length : 1), 0) <= 24);
export type AutomationInstruction = z.infer<typeof instruction>;
export type AutomationStep = z.infer<typeof step>;
const audience = z.object({
  owner: z.string().max(80).default(''), stage: z.string().trim().max(120).default(''),
  source: z.string().trim().max(120).default(''), priority: z.enum(['', 'Low', 'Normal', 'High', 'Urgent']).default(''), tag: z.string().max(80).default(''),
});
export type WorkflowAudience = z.infer<typeof audience>;

export function readWorkflowAudience(input: unknown) {
  if (input === undefined || input === '') return audience.parse({});
  if (typeof input !== 'string') return;
  try { return audience.safeParse(JSON.parse(input)).data; } catch { return; }
}

export function matchesWorkflowAudience(criteria: WorkflowAudience, ownerId: string | null, lead?: Record<string, unknown> | null) {
  if (criteria.owner && criteria.owner !== (ownerId || 'unassigned')) return false;
  if (!criteria.stage && !criteria.source && !criteria.priority && !criteria.tag) return true;
  if (!lead || lead.archived === true) return false;
  return (!criteria.stage || criteria.stage === lead.status) && (!criteria.source || criteria.source === lead.source) &&
    (!criteria.priority || criteria.priority === lead.priority) &&
    (!criteria.tag || (Array.isArray(lead.tagIds) && lead.tagIds.includes(criteria.tag)));
}

export function readAutomationPlan(input: unknown, queued = false) {
  if (typeof input !== 'string') return;
  try { return (queued ? z.array(step).max(24) : plan).safeParse(JSON.parse(input)).data; } catch { return; }
}

export function planInstructions(steps: AutomationStep[]) {
  return steps.flatMap(item => item.kind === 'branch' ? [...item.yes, ...item.no] : [item]);
}
