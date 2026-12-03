import { BadRequestException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

const statuses = ['To do', 'In progress', 'Approval needed', 'Completed', 'Cancelled'] as const;
const stageName = z.string().trim().min(1).max(70);
const list = z.array(stageName).max(40);
const settings = z.object({
  defaultBoard: z.boolean().default(false), archivedBoard: z.boolean().default(false),
  stageIds: z.array(z.string().regex(/^[a-zA-Z0-9-]{1,80}$/)).min(2).max(20),
  stageNames: z.array(stageName).min(2).max(20), stageStatuses: z.array(z.enum(statuses)).min(2).max(20),
  stageColours: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(2).max(20),
  archivedStages: list, startStage: stageName, taskTypes: list, taskTags: list,
}).superRefine((board, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message });
  if ([board.stageNames, board.stageStatuses, board.stageColours].some(items => items.length !== board.stageIds.length)) issue('Provide a name, colour and status for each stage');
  for (const items of [board.stageIds, board.stageNames, board.taskTypes, board.taskTags]) {
    if (new Set(items.map(name => name.toLowerCase())).size !== items.length) issue('Stage names, types and tags must be unique');
  }
  if (board.archivedStages.some(id => !board.stageIds.includes(id))) issue('Choose existing stages to archive');
  const start = board.stageIds.indexOf(board.startStage);
  if (start < 0 || board.archivedStages.includes(board.startStage) || !['To do', 'In progress'].includes(board.stageStatuses[start])) {
    issue('Choose an active stage for new tasks');
  }
  if (!board.stageIds.some((id, index) => board.stageStatuses[index] === 'Completed' && !board.archivedStages.includes(id))) issue('Keep an active stage for completed tasks');
  if (board.defaultBoard && board.archivedBoard) issue('The default task board must stay available');
});

const fallback: z.infer<typeof settings> = {
  defaultBoard: true, archivedBoard: false,
  stageIds: ['todo', 'doing', 'review', 'done', 'cancelled'], stageNames: [...statuses],
  stageStatuses: [...statuses], stageColours: ['#6f7d67', '#3e6b89', '#9a6d33', '#4c7354', '#8b5452'],
  archivedStages: [], startStage: 'todo', taskTypes: [], taskTags: [],
};

export function validateTaskBoard(data: Record<string, unknown>) {
  const parsed = settings.safeParse(data);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues[0].message);
  return parsed.data;
}

export function taskBoardIdentity(title: string, data: Record<string, unknown>) {
  return data.defaultBoard === true ? 'default' : 'name:' + title.toLowerCase();
}

export async function applyTaskBoard(tx: Prisma.TransactionClient, tenantId: string, data: Record<string, unknown>, previous?: Record<string, unknown>) {
  const boardId = typeof data.boardId === 'string' ? data.boardId : '';
  const row = boardId
    ? await tx.crmRecord.findFirst({ where: { id: boardId, tenantId, type: 'task-board' }, select: { data: true } })
    : await tx.crmRecord.findUnique({ where: { tenantId_type_identity: { tenantId, type: 'task-board', identity: 'default' } }, select: { data: true } });
  const board = row ? validateTaskBoard(row.data as Prisma.JsonObject) : fallback;
  const changedBoard = boardId !== (previous?.boardId || '') || !previous;
  if (boardId && (!row || board.defaultBoard)) throw new BadRequestException('Choose a task board in this workspace');
  if (board.archivedBoard && changedBoard) throw new BadRequestException('Choose an active task board');

  const lane = typeof data.taskLane === 'string' ? data.taskLane : '';
  const changedLane = lane !== (previous?.taskLane || '');
  const index = board.stageIds.indexOf(lane);
  if (lane && (changedBoard || changedLane) && (index < 0 || board.archivedStages.includes(lane))) throw new BadRequestException('Choose an active task stage');
  if (!data.status && !previous) data.status = board.stageStatuses[board.stageIds.indexOf(board.startStage)] || 'To do';
  const status = String(data.status || 'To do');
  const matching = board.stageIds.filter((id, i) => board.stageStatuses[i] === status && !board.archivedStages.includes(id));
  if (previous && changedBoard && !matching.length) throw new BadRequestException('Choose a board with a stage for this task status');
  if (index < 0 || board.stageStatuses[index] !== status) data.taskLane = matching[0] || (status === 'To do' ? board.startStage : '');
  if (data.taskType && (changedBoard || data.taskType !== previous?.taskType) &&
     (typeof data.taskType !== 'string' || !board.taskTypes.includes(data.taskType))) throw new BadRequestException('Choose a task type from this board');
  if (data.taskTags !== undefined) {
    const tags = list.safeParse(data.taskTags);
    if (!tags.success || tags.data.some(tag => !board.taskTags.includes(tag) && (changedBoard || !Array.isArray(previous?.taskTags) || !previous.taskTags.includes(tag)))) {
      throw new BadRequestException('Choose task tags from this board');
    }
    data.taskTags = [...new Set(tags.data)];
  }
}
