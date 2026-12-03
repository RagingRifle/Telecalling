import { asString, leadRegister, opportunityStages, type Entry } from './workspace'

export type PipelineType = 'leads' | 'opportunity'
export const pipelineType = (type: string): type is PipelineType => type === 'leads' || type === 'opportunity'
const holds = (type: PipelineType) => type === 'leads' ? 'Leads' : 'Opportunities'

export function pipelines(entries: Entry[], type: PipelineType) {
  return entries.filter(row => row.type === 'sales-pipeline' && row.data.holds === holds(type))
}

export function pipelineStages(entries: Entry[], type: PipelineType, id: string) {
  const pipeline = pipelines(entries, type).find(row => row.id === id)
  if (pipeline && Array.isArray(pipeline.data.stageNames)) {
    return [...pipeline.data.stageNames, type === 'leads' ? 'Converted' : 'Won', 'Lost']
  }
  return type === 'leads' ? leadRegister(entries).states : opportunityStages
}

export function automationLeadStages(entries: Entry[]) {
  const active = pipelines(entries, 'leads').filter(row => row.data.status === 'Active')
  return [...new Set(['', ...active.map(row => row.id)].flatMap(id => pipelineStages(entries, 'leads', id)))].filter(stage => stage !== 'Converted')
}

export function pipelineOf(entry: Entry) {
  return asString(entry.data.pipelineId)
}
