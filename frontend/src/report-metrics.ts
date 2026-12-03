import { asString, leadStages, type Entry, type User } from './workspace'
import { readCustomLeadValues } from './LeadCustomFields'

export const reportMetrics = ['New leads', 'Converted leads', 'First response (minutes)', 'Calls answered', 'Completed tasks', 'Applications', 'Appointments'] as const
export const reportDimensions = ['Date', 'Stage', 'Source', 'Owner', 'Team', 'Pipeline', 'Priority', 'First campaign', 'Latest campaign', 'Custom lead field'] as const
export const reportCharts = ['Number', 'Bar', 'Stacked bar', 'Line', 'Donut', 'Table', 'Funnel'] as const
export type ReportFilters = { metric: typeof reportMetrics[number]; group: typeof reportDimensions[number]; chart: typeof reportCharts[number]; split: '' | 'Stage' | 'Source' | 'Priority'; period: '7' | '30' | '90' | '365' | 'custom'; from: string; to: string; ownerFilter: string; stage: string; customField: string }
export const reportDefaults: ReportFilters = { metric: 'New leads', group: 'Date', chart: 'Bar', split: '', period: '30', from: '', to: '', ownerFilter: '', stage: '', customField: '' }
export function savedReportFilters(entry: Entry): ReportFilters {
  return Object.fromEntries(Object.entries(reportDefaults).map(([key, value]) => [key, entry.data[key] === undefined ? value : asString(entry.data[key])])) as ReportFilters
}
export const reportPresets: { title: string; settings: Partial<ReportFilters> }[] = [
  { title: 'Daily lead intake', settings: { chart: 'Line' } },
  { title: 'Lead pipeline by stage', settings: { group: 'Stage', chart: 'Funnel' } },
  { title: 'Converted leads by source', settings: { metric: 'Converted leads', group: 'Source', chart: 'Donut' } },
  { title: 'First response by owner', settings: { metric: 'First response (minutes)', group: 'Owner', chart: 'Bar' } },
  { title: 'Completed work by team', settings: { metric: 'Completed tasks', group: 'Team', chart: 'Table' } },
]
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' })
const dateKey = (value: number) => {
  const parts = Object.fromEntries(dateFormat.formatToParts(value).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}
const time = (value: unknown) => typeof value === 'string' ? new Date(value).getTime() : NaN
const averageMetric = 'First response (minutes)'
const oneDay = 86_400_000
const status = (row: Entry) => asString(row.data.status ?? row.data.stage)

export function reportData(entries: Entry[], people: User[], options: ReportFilters, now = Date.now()) {
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const staff = new Map(people.map(person => [person.id, person]))
  const leads = entries.filter(entry => entry.type === 'leads')
  const start = options.period === 'custom' ? options.from : dateKey(now - (Number(options.period) - 1) * oneDay)
  const end = options.period === 'custom' ? options.to : dateKey(now)
  const firstResponse = new Map<string, number>()
  if (options.metric === averageMetric) for (const communication of entries) {
    if (communication.type !== 'communications' || communication.data.direction !== 'outbound') continue
    const channel = communication.data.channel
    if (!(channel === 'call' ? ['Answered', 'Completed'].includes(status(communication)) : channel !== 'internal' && ['Sent', 'Delivered', 'Read'].includes(status(communication)))) continue
    const leadId = asString(communication.data.leadId)
    const lead = byId.get(leadId)
    const sent = time(communication.data.sentAt) || time(communication.createdAt)
    if (lead?.type === 'leads' && sent >= time(lead.createdAt) && sent <= now && sent < (firstResponse.get(leadId) ?? Infinity)) firstResponse.set(leadId, sent)
  }
  const samples = options.metric === 'New leads' || options.metric === averageMetric || options.metric === 'Converted leads' ? leads
    : options.metric === 'Calls answered' ? entries.filter(entry => entry.type === 'communications' && entry.data.channel === 'call' && ['Answered', 'Completed'].includes(status(entry)))
    : options.metric === 'Completed tasks' ? entries.filter(entry => entry.type === 'tasks-workflows' && status(entry) === 'Completed')
    : options.metric === 'Applications' ? entries.filter(entry => entry.type === 'applications') : entries.filter(entry => entry.type === 'appointments' && status(entry) !== 'Cancelled');
  const groups = new Map<string, { sum: number; count: number; split: Map<string, number> }>()
  const series = new Set<string>()
  let sum = 0
  let count = 0
  for (const row of samples) {
    if (options.metric === 'Converted leads' && status(row) !== 'Converted') continue
    const lead = row.type === 'leads' ? row : byId.get(asString(row.data.leadId))
    const owner = asString(row.ownerId || row.data.ownerId || lead?.ownerId || lead?.data.ownerId)
    const stage = lead ? status(lead) : ''
    if ((options.ownerFilter && owner !== options.ownerFilter) || (options.stage && stage !== options.stage)) continue
    const instant = row.type === 'appointments' ? time(row.data.due) : row.type === 'tasks-workflows' ? time(row.data.completedAt) || time(row.updatedAt) : time(row.createdAt)
    if (!Number.isFinite(instant)) continue
    const day = dateKey(instant)
    if ((start && day < start) || (end && day > end)) continue
    const response = firstResponse.get(row.id)
    if (options.metric === averageMetric && response === undefined) continue
    const value = response === undefined ? 1 : (response - time(row.createdAt)) / 60_000
    const person = staff.get(owner)
    const dimensions: Record<typeof reportDimensions[number], string> = {
      Date: day, Stage: stage, Source: asString(lead?.data.source), Owner: person?.name || asString(row.data.owner),
      Team: row.branch || person?.branch || lead?.branch || '', Pipeline: byId.get(asString(lead?.data.pipelineId))?.title || asString(lead?.data.pipeline) || (lead ? 'Main pipeline' : ''),
      Priority: asString(lead?.data.priority || row.data.priority), 'First campaign': asString(lead?.data.firstCampaign || lead?.data.sourceCampaignId),
      'Latest campaign': asString(lead?.data.latestCampaign || lead?.data.sourceCampaignId),
      'Custom lead field': options.group === 'Custom lead field' ? readCustomLeadValues(lead?.data.leadFieldValues)[options.customField] || '' : '',
    }
    const name = (options.chart === 'Funnel' ? dimensions.Stage : dimensions[options.group]) || 'Unassigned'
    const bucket = groups.get(name) || { sum: 0, count: 0, split: new Map() }
    if (options.chart === 'Stacked bar' && options.split && options.metric !== averageMetric) {
      const key = dimensions[options.split] || 'Unassigned'
      series.add(key)
      bucket.split.set(key, (bucket.split.get(key) || 0) + 1)
    }
    bucket.sum += value
    bucket.count++
    groups.set(name, bucket)
    sum += value
    count++
  }
  const activeStages = [...leadStages, ...entries.filter(row => row.type === 'lead-stage' && status(row) === 'Active').sort((a, b) => Number(a.data.position || 0) - Number(b.data.position || 0)).map(row => row.title)]
  const labels = Array.from(groups.keys()).sort()
  if (options.chart === 'Funnel') labels.sort((a, b) => (activeStages.indexOf(a) < 0 ? Infinity : activeStages.indexOf(a)) - (activeStages.indexOf(b) < 0 ? Infinity : activeStages.indexOf(b)))
  const seriesNames = Array.from(series).sort()
  return {
    total: options.metric === averageMetric && count ? sum / count : sum, count, series: seriesNames,
    rows: labels.map(name => {
      const bucket = groups.get(name)!
      return { name, value: options.metric === averageMetric ? bucket.sum / bucket.count : bucket.sum, split: seriesNames.map(label => bucket.split.get(label) || 0) }
    }),
  }
}
