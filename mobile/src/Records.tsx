import { useState } from 'react'
import { Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native'
import { json } from './api'
import { active, asString, dateText, dateTime, dateTimeInput, dayKey, errorText, initials, laneFor, leadStages, list, matches, owned, recordId, status, taskBoards, timeText, types, type Board, type Data, type Entry, type Field, type Timeline } from './model'
import { Badge, Button, Chips, Empty, ErrorText, Glass, Glyph, IconButton, Muted, Row, Search, Title, choices, color, styles } from './ui'
import { useRemote, useWorkspace } from './workspace'

const text = (key: string, label: string, required = false): Field => ({ key, label, required })
const choice = (key: string, label: string, options: string[]): Field => ({ key, label, type: 'choice', choices: options })
const notes: Field = { key: 'notes', label: 'Notes', type: 'multiline' }
const email: Field = { key: 'email', label: 'Email', type: 'email' }
const phone: Field = { key: 'phone', label: 'Phone', type: 'phone' }
const priorities = ['Low', 'Normal', 'High', 'Urgent']
const sources = ['Website', 'External form', 'Meta Ads', 'Google Ads', 'WhatsApp', 'Referral', 'Walk-in', 'Phone', 'Other']
export const labels: Record<string, string> = { leads: 'lead', 'tasks-workflows': 'task', contact: 'contact', company: 'company', opportunity: 'opportunity', appointments: 'appointment', leave: 'leave request', timesheet: 'timesheet entry' }
type RecordOptions = { entry?: Entry; type?: string; board?: Board; stage?: string; day?: string }

export function useRecordEditor() {
  const { entries, edit, user, save } = useWorkspace()
  return ({ entry, type = entry?.type || '', board, stage, day }: RecordOptions) => {
    const currentBoard = board || taskBoards(entries).find(item => item.id === asString(entry?.data.boardId))
    const lanes = currentBoard?.lanes.filter(lane => !lane.archived && (lane.status !== 'Approval needed' || !!entry?.data.approverId)) || []
    const chosen = currentBoard?.lanes.find(lane => lane.id === stage) || currentBoard?.lanes.find(lane => lane.id === currentBoard.start) || lanes[0]
    const pipelines = types(entries, 'sales-pipeline').filter(row => active(row) && row.data.holds === 'Leads')
    const pipeline = pipelines.find(row => row.id === entry?.data.pipelineId) || (!entry && pipelines.find(row => row.data.defaultForNew === true))
    const pipelineStages = list(pipeline ? pipeline.data.stageNames : undefined)
    const stages = pipelineStages.length ? pipelineStages : leadStages(entries)
    const fieldsByType: Record<string, Field[]> = {
      leads: [choice('status', 'Stage', stages.filter(item => item !== 'Converted')), email, phone, choice('source', 'Source', sources), text('destination', 'Preferred country'), text('course', 'Course interest'), choice('priority', 'Priority', priorities), text('due', 'Follow-up (YYYY-MM-DD HH:mm IST)'), { key: 'callConsent', label: 'Consent to phone contact', type: 'toggle' }, notes],
      'tasks-workflows': [choice('lane', 'Column', lanes.map(lane => lane.title)), choice('priority', 'Priority', priorities), text('due', 'Due at (YYYY-MM-DD HH:mm IST)'), { key: 'detail', label: 'Details', type: 'multiline' }, notes],
      contact: [email, phone, notes],
      company: [text('website', 'Website'), email, phone, notes],
      opportunity: [choice('status', 'Stage', ['New', 'Discovery', 'Proposal', 'Negotiation', 'Won', 'Lost']), { key: 'amount', label: 'Value', type: 'number' }, choice('currency', 'Currency', ['INR', 'USD', 'GBP', 'EUR', 'AUD', 'CAD', 'NZD', 'AED', 'SGD']), text('expectedClose', 'Expected close (YYYY-MM-DD)'), notes],
      appointments: [text('due', 'Starts (YYYY-MM-DD HH:mm IST)', true), text('endsAt', 'Ends (YYYY-MM-DD HH:mm IST)'), choice('status', 'Status', ['Scheduled', 'Completed', 'No show', 'Cancelled']), choice('meetingMode', 'Meeting method', ['In person', 'Phone call', 'Online']), text('location', 'Location or meeting link'), { ...email, key: 'guestEmail', label: 'Guest email' }, notes],
    }
    const custom = type === 'leads' ? types(entries, 'lead-field').filter(active).filter(row => status(row) === 'Active').sort((a, b) => Number(a.data.order || 0) - Number(b.data.order || 0)) : []
    let previousCustom: Record<string, string> = {}
    try { previousCustom = JSON.parse(asString(entry?.data.leadFieldValues) || '{}') || {} } catch { /* Older records can omit custom values. */ }
    const fields = [text('title', ['leads', 'contact'].includes(type) ? 'Full name' : 'Title', true), ...fieldsByType[type] || [notes], ...custom.map((row): Field => {
      const key = 'custom:' + row.id
      if (row.data.kind === 'Dropdown' || row.data.kind === 'Yes or no') return choice(key, row.title, row.data.kind === 'Dropdown' ? list(row.data.options) : ['Yes', 'No'])
      return { key, label: row.title + (row.data.kind === 'Date' ? ' (YYYY-MM-DD)' : ''), type: row.data.kind === 'Long text' ? 'multiline' : row.data.kind === 'Number' ? 'number' : undefined }
    })]
    const defaults: Data = { leads: stages.find(item => !['Converted', 'Lost'].includes(item)) || '', appointments: 'Scheduled', contact: 'Active', company: 'Active', opportunity: 'New' }
    const values: Data = { title: entry?.title, status: entry?.data.status || defaults[type] }
    for (const field of fields.slice(1)) if (entry?.data[field.key] !== undefined) values[field.key] = entry.data[field.key]
    if (fields.some(field => field.key === 'due')) values.due = dateTimeInput(entry?.data.due) || (day ? day + ' 10:00' : '')
    if (type === 'appointments') values.endsAt = dateTimeInput(entry?.data.endsAt)
    if (type === 'tasks-workflows') values.lane = (entry && currentBoard ? laneFor(currentBoard, entry)?.title : chosen?.title) || ''
    for (const row of custom) values['custom:' + row.id] = previousCustom[row.id]

    edit({
      title: (entry ? 'Edit ' : 'New ') + (labels[type] || 'record'), fields, values,
      submit: async ({ title, lane, ...data }) => {
        for (const key of ['due', 'endsAt']) if (key in data) {
          if (entry && data[key] === values[key]) delete data[key]
          else if (asString(data[key])) data[key] = dateTime(asString(data[key]))
          else if (entry?.data[key] && type !== 'appointments') data[key] = null
          else if (!entry) delete data[key]
        }
        if (data.expectedClose && dayKey(asString(data.expectedClose)) !== data.expectedClose) throw new Error('Enter an expected close date as YYYY-MM-DD.')
        if (!entry && ['tasks-workflows', 'appointments'].includes(type)) data.ownerId = user.id
        if (!entry && pipeline) data.pipelineId = pipeline.id
        if (type === 'tasks-workflows') {
          const next = lanes.find(item => item.title === lane)
          if (next) { data.taskLane = next.id; data.status = next.status }
          if (!entry && currentBoard?.id) data.boardId = currentBoard.id
        }
        if (custom.length) {
          const next = { ...previousCustom }
          for (const row of custom) {
            const key = 'custom:' + row.id
            if (data[key] !== undefined) next[row.id] = asString(data[key])
            delete data[key]
          }
          data.leadFieldValues = JSON.stringify(next)
        }
        await save({ id: entry?.id, type, title: asString(title), data })
      },
    })
  }
}

export function RecordRows({ entries, icon = 'document-text-outline' }: { entries: Entry[]; icon?: React.ComponentProps<typeof Row>['icon'] }) {
  const { detail } = useWorkspace()
  return <Glass>{entries.map((row, index) => <View key={row.id}>
    {index > 0 && <View style={styles.line} />}
    <Row title={row.title} subtitle={[status(row), asString(row.data.due) && dateText(asString(row.data.due)), row.type === 'appointments' && timeText(asString(row.data.due))].filter(Boolean).join(' · ')} icon={icon} onPress={() => detail(row)} />
  </View>)}</Glass>
}

export function Leads() {
  const { entries, detail, user } = useWorkspace()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('All')
  const [source, setSource] = useState('Any source')
  const [mine, setMine] = useState(false)
  const [filters, setFilters] = useState(false)
  const leads = types(entries, 'leads').filter(active)
  const stars = new Set(types(entries, 'lead-favourite').map(row => asString(row.data.leadId)))
  const available = leads.filter(row => matches(row, query) && (!mine || owned(row, user)) && (source === 'Any source' || row.data.source === source))
  const byFilter = (name: string) => available.filter(row => name === 'All' || (name === 'Favourites' ? stars.has(row.id) : status(row) === name))
  const segments = ['All', 'Favourites', ...new Set([...leadStages(entries), ...leads.map(status).filter(Boolean)])]
  const shown = byFilter(filter)
  return <>
    <View style={leadStyles.controls}>
      <View style={styles.horizontal}>
        <View style={styles.grow}><Search value={query} onChange={setQuery} placeholder="Search name or number" /></View>
        <IconButton icon="options-outline" label="Lead filters" selected={filters || mine || source !== 'Any source'} onPress={() => setFilters(!filters)} />
      </View>
      {filters && <Glass style={styles.panel}><Chips options={choices(['Everyone', 'Mine'])} value={mine ? 'Mine' : 'Everyone'} onChange={value => setMine(value === 'Mine')} /><Chips scroll options={choices(['Any source', ...new Set(leads.map(row => asString(row.data.source)).filter(Boolean))])} value={source} onChange={setSource} /></Glass>}
      <Chips scroll options={segments.map(name => ({ key: name, label: name + '  ' + byFilter(name).length }))} value={filter} onChange={setFilter} />
    </View>
    {shown.length ? shown.map(row => {
      const phone = asString(row.data.phone)
      const contact = phone || asString(row.data.email)
      const stage = status(row)
      return <Glass key={row.id} style={leadStyles.card}>
        <Pressable accessibilityRole="button" style={[styles.row, styles.grow, leadStyles.details]} onPress={() => detail(row)}>
          <View style={leadStyles.avatar}><Text style={styles.rowTitle}>{initials(row.title)}</Text></View>
          <View style={styles.grow}>
            <View style={leadStyles.nameRow}>
              <Text numberOfLines={1} style={[styles.rowTitle, leadStyles.name]}>{row.title}</Text>
              {stars.has(row.id) && <Glyph name="star" size={14} tint={color.olive} />}
            </View>
            {!!stage && <Text style={styles.muted}>{stage}</Text>}
            {!!contact && <Text numberOfLines={1} style={styles.muted}>{contact}</Text>}
          </View>
        </Pressable>
        <IconButton icon="call-outline" label={'Call options for ' + row.title} disabled={!phone} onPress={() => detail(row)} />
      </Glass>
    }) : <Glass><Empty icon="people-outline" title="No leads found" detail="Try another filter or add a lead." /></Glass>}
  </>
}

const leadStyles = StyleSheet.create({
  controls: { gap: 8 },
  card: { flexDirection: 'row', alignItems: 'center', paddingRight: 11, gap: 8 },
  details: { paddingRight: 0 },
  avatar: { width: 42, height: 42, flexShrink: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: color.light, borderRadius: 15 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  name: { flexShrink: 1 },
})

export function Tasks({ boardId, lane, setBoard, setLane }: { boardId: string; lane: string; setBoard: (id: string) => void; setLane: (id: string) => void }) {
  const { entries, user } = useWorkspace()
  const [mine, setMine] = useState(false)
  const boards = taskBoards(entries)
  const board = boards.find(item => item.id === boardId) || boards[0]
  const rows = types(entries, 'tasks-workflows').filter(row => asString(row.data.boardId) === board.id && row.data.taskArchived !== true && (!mine || owned(row, user)))
  const lanes = board.lanes.filter(item => !item.archived || rows.some(row => laneFor(board, row)?.id === item.id))
  const selected = lanes.find(item => item.id === lane) || lanes[0]
  const byLane = (id: string) => rows.filter(row => laneFor(board, row)?.id === id)
  const shown = selected ? byLane(selected.id) : []
  return <>
    <Chips scroll={boards.length > 2} options={boards.map(board => ({ key: board.id, label: board.title }))} value={board.id} onChange={id => { setBoard(id); setLane('') }} />
    <Chips options={choices(['Team', 'Mine'])} value={mine ? 'Mine' : 'Team'} onChange={value => setMine(value === 'Mine')} />
    <Chips scroll options={lanes.map(item => ({ key: item.id, label: item.title + '  ' + byLane(item.id).length }))} value={selected?.id || ''} onChange={setLane} />
    {shown.length ? <RecordRows entries={shown} icon="checkbox-outline" /> : <Glass><Empty icon="albums-outline" title="This column is clear" detail="Add a task or switch to another column." /></Glass>}
  </>
}

export function Customers({ tab, setTab }: { tab: string; setTab: (value: string) => void }) {
  const [query, setQuery] = useState('')
  const { entries } = useWorkspace()
  const options = [{ key: 'contact', label: 'People' }, { key: 'company', label: 'Companies' }, { key: 'opportunity', label: 'Opportunities' }]
  const shown = types(entries, tab).filter(row => active(row) && matches(row, query))
  return <><Chips options={options} value={tab} onChange={setTab} /><Search value={query} onChange={setQuery} placeholder="Search customers" />
    {shown.length ? <RecordRows entries={shown} icon="person-circle-outline" /> : <Glass><Empty icon="person-circle-outline" title="No records found" detail="New customer records appear here." /></Glass>}</>
}

export function Detail({ entry, token, demoTimeline }: { entry: Entry; token: string; demoTimeline: Timeline[] }) {
  const w = useWorkspace()
  const edit = useRecordEditor()
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const noteable = ['leads', 'contact', 'opportunity', 'tasks-workflows'].includes(entry.type)
  const isLead = entry.type === 'leads'
  const isTask = entry.type === 'tasks-workflows'
  const star = types(w.entries, 'lead-favourite').some(row => row.data.leadId === entry.id)
  const remote = useRemote<Timeline[]>(token, noteable ? recordId(entry.id) + '/timeline' : '', version)
  async function act(action: () => Promise<unknown>) {
    setBusy(true); setError('')
    try { await action() } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }
  function note() {
    w.edit({ title: isTask ? 'Add comment' : 'Add note', fields: [{ key: 'body', label: 'Message', type: 'multiline', required: true }], submit: async values => {
      const body = asString(values.body)
      if (w.demo) w.demoNote(entry.id, body)
      else await w.call(recordId(entry.id) + '/comments', json('POST', { body }))
      setVersion(value => value + 1)
    } })
  }
  const fields = [
    ['Email', entry.data.email], ['Phone', entry.data.phone], ['Source', entry.data.source], ['Preferred country', entry.data.destination],
    ['Course', entry.data.course], ['Priority', entry.data.priority], ['Assigned to', entry.data.owner],
    ['Starts / due', entry.data.due && dateText(asString(entry.data.due), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })],
    ['Location', entry.data.location], ['Hours', entry.data.hours], ['Starts', entry.data.start], ['Ends', entry.data.end],
    ['Date', entry.data.date], ['Check-in', entry.data.checkIn], ['Check-out', entry.data.checkOut], ['Review note', entry.data.note],
    ['Reason', entry.data.reason], ['Notes', entry.data.notes], ['Details', entry.data.detail], ['Message', entry.data.message], ['Summary', entry.data.summary],
  ].filter(([, value]) => asString(value))
  const canEdit = !!labels[entry.type] && !['leave', 'timesheet'].includes(entry.type) && (!isTask || status(entry) !== 'Approval needed' && (!['CALLER', 'HR'].includes(w.user.role) || owned(entry, w.user)))
  const timeline = w.demo ? demoTimeline : remote.data || []
  return <>
    <Glass tone="mint" style={styles.panel} blur>
      <View style={styles.horizontal}><Badge icon={isLead ? 'person-outline' : isTask ? 'checkbox-outline' : 'document-text-outline'} /><View style={styles.grow}><Title small>{entry.title}</Title><Muted>{status(entry) || labels[entry.type] || entry.type}</Muted></View>
        {isLead && <IconButton icon={star ? 'star' : 'star-outline'} label={star ? 'Remove favourite' : 'Add favourite'} selected={star} disabled={busy} onPress={() => void act(async () => {
          if (w.demo) w.demoFavourite(entry.id, !star)
          else { await w.call(recordId(entry.id) + '/favourite', json('PUT', { selected: !star })); await w.reload() }
        })} />}
      </View>
      {canEdit && <Button label="Edit details" secondary icon="create-outline" onPress={() => edit({ entry })} />}
    </Glass>
    <ErrorText>{error}</ErrorText>
    {fields.length > 0 && <Glass>{fields.map(([label, value], index) => <View key={asString(label)}>{index > 0 && <View style={styles.line} />}<Row title={asString(label)} subtitle={asString(value)} /></View>)}</Glass>}
    {Array.isArray(entry.data.bookingAnswers) && entry.data.bookingAnswers.length > 0 && <Glass style={styles.panel}><Title small>Booking answers</Title>{entry.data.bookingAnswers.map((answer, index) => <Muted key={index}>{answer}</Muted>)}</Glass>}
    {isLead && Boolean(asString(entry.data.phone)) && <View style={styles.stack}>
      <Button label="Open phone dialer" icon="call-outline" secondary onPress={() => void act(async () => {
        if (w.demo) throw new Error('Phone calls are disabled in the demo workspace.')
        const number = asString(entry.data.phone).replace(/[^+\d]/g, '')
        if (!/^\+?\d{3,15}$/.test(number)) throw new Error('This lead needs a valid phone number.')
        await Linking.openURL('tel:' + number)
      })} />
      {entry.data.callConsent === true && !w.demo && <Button label="Queue CRM call" icon="headset-outline" busy={busy} onPress={() => Alert.alert('Queue CRM call?', entry.title, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Queue call', onPress: () => void act(async () => {
          await w.call('/api/voice/queue/' + encodeURIComponent(entry.id), { method: 'POST' })
          setVersion(value => value + 1)
          Alert.alert('Call queued')
        }) },
      ])} />}
    </View>}
    {noteable && <><View style={styles.horizontal}><View style={styles.grow}><Title small>Activity</Title></View><IconButton icon="create-outline" label={isTask ? 'Add comment' : 'Add note'} onPress={note} /></View>
      <ErrorText>{remote.error}</ErrorText>
      {timeline.length ? <Glass>{timeline.map(row => <Row key={row.id} title={row.action} subtitle={row.detail} right={dateText(row.createdAt)} />)}</Glass> : <Glass style={styles.panel}><Muted>{remote.loading && !w.demo ? 'Loading activity…' : 'No activity yet.'}</Muted></Glass>}
    </>}
  </>
}
