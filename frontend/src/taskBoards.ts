import { asString, type Data, type Entry } from './workspace'

export const taskStates = ['To do', 'In progress', 'Approval needed', 'Completed', 'Cancelled'] as const
export type TaskState = typeof taskStates[number]
export type TaskStage = { id: string; name: string; status: TaskState; colour: string; archived: boolean }
export type TaskBoard = {
  id?: string; title: string; defaultBoard: boolean; archived: boolean
  stages: TaskStage[]; startStage: string; types: string[]; tags: string[]
}

const stageIds = ['todo', 'doing', 'review', 'done', 'cancelled']
const colours = ['#6f7d67', '#3e6b89', '#9a6d33', '#4c7354', '#8b5452']
const list = (value: Data[string]) => Array.isArray(value) ? value : []

export function defaultTaskBoard(defaultBoard = true): TaskBoard {
  return { title: defaultBoard ? 'Team tasks' : '', defaultBoard, archived: false, stages: taskStates.map((status, index) => ({
    id: stageIds[index], name: status, status, colour: colours[index], archived: false,
  })), startStage: 'todo', types: [], tags: [] }
}

function readBoard(record: Entry): TaskBoard {
  const { data } = record
  const names = list(data.stageNames)
  const states = list(data.stageStatuses)
  const colors = list(data.stageColours)
  const archived = list(data.archivedStages)
  return {
    id: record.id, title: record.title, defaultBoard: data.defaultBoard === true, archived: data.archivedBoard === true,
    stages: list(data.stageIds).map((id, index) => ({
      id, name: names[index] || id, status: taskStates.find(status => status === states[index]) || 'In progress',
      colour: colors[index] || colours[0], archived: archived.includes(id),
    })),
    startStage: asString(data.startStage), types: list(data.taskTypes), tags: list(data.taskTags),
  }
}

export function taskBoards(entries: Entry[]) {
  const configs = entries.filter(entry => entry.type === 'task-board').map(readBoard)
  return [configs.find(board => board.defaultBoard) || defaultTaskBoard(), ...configs.filter(board => !board.defaultBoard).sort((a, b) => a.title.localeCompare(b.title))]
}

export const boardKey = (board: TaskBoard) => board.defaultBoard ? '' : board.id || ''
export const taskBoardFor = (entries: Entry[], value: Data[string]) => taskBoards(entries).find(board => boardKey(board) === asString(value)) || defaultTaskBoard()

export function taskStage(board: TaskBoard, task: Data) {
  const status = asString(task.status) || 'To do'
  return board.stages.find(stage => stage.id === task.taskLane && stage.status === status) ||
    board.stages.find(stage => stage.status === status && !stage.archived) ||
    board.stages.find(stage => stage.id === board.startStage)
}

export function serializeTaskBoard(board: TaskBoard): Data {
  return {
    defaultBoard: board.defaultBoard, archivedBoard: board.archived,
    stageIds: board.stages.map(stage => stage.id), stageNames: board.stages.map(stage => stage.name),
    stageStatuses: board.stages.map(stage => stage.status), stageColours: board.stages.map(stage => stage.colour),
    archivedStages: board.stages.filter(stage => stage.archived).map(stage => stage.id),
    startStage: board.startStage, taskTypes: board.types, taskTags: board.tags,
  }
}
