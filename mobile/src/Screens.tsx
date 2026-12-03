import { useState } from 'react'
import { Alert, Pressable, Share, StyleSheet, Text, View } from 'react-native'
import { json, webUrl } from './api'
import { active, addDays, asString, canAccess, canUse, dateText, dayKey, days, duplicateGroups, errorText, initials, matches, owned, rangeText, recordId, roleLabels, status, timeText, types, weekStart, type BookingPage, type Entry, type Section, type Timeline } from './model'
import { RecordRows } from './Records'
import { Badge, Button, Chips, Empty, ErrorText, Glass, IconButton, Input, Muted, Row, Search, Title, choices, color, styles, type Icon, type Tone } from './ui'
import { openWeb, useRemote, useWorkspace } from './workspace'
import { VoiceInput } from './VoiceInput'

type Module = { page: Section; title: string; icon: Icon; tone: Tone; area: string }
const work: Module[] = [
  { page: 'Appointments', title: 'Appointments', icon: 'calendar-outline', tone: 'blue', area: 'appointments' },
  { page: 'Customers', title: 'Customers', icon: 'people-outline', tone: 'mint', area: 'leads' },
  { page: 'Reports', title: 'Reports', icon: 'bar-chart-outline', tone: 'lemon', area: 'reports' },
  { page: 'Duplicates', title: 'Duplicates', icon: 'copy-outline', tone: 'rose', area: 'leads' },
  { page: 'Activity', title: 'Activity', icon: 'time-outline', tone: 'violet', area: 'communications' },
  { page: 'Voice calls', title: 'Voice calls', icon: 'call-outline', tone: 'mint', area: 'voice' },
]
const team: Module[] = [
  { page: 'Attendance', title: 'Attendance', icon: 'finger-print-outline', tone: 'mint', area: 'hr' },
  { page: 'Leave', title: 'Leave', icon: 'sunny-outline', tone: 'lemon', area: 'hr' },
  { page: 'Timesheets', title: 'Timesheets', icon: 'stopwatch-outline', tone: 'blue', area: 'hr' },
  { page: 'My requests', title: 'My requests', icon: 'clipboard-outline', tone: 'violet', area: 'hr' },
  { page: 'Approvals', title: 'Approvals', icon: 'checkmark-done-outline', tone: 'mint', area: 'hr' },
]
export function Tile({ title, icon, tone, onPress, children }: { title: string; icon: Icon; tone: Tone; onPress: () => void; children?: React.ReactNode }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={children ? undefined : title} onPress={onPress} style={({ pressed }) => [s.tile, pressed && styles.pressed]}>
    <Glass tone={tone} style={[styles.panel, s.tileGlass]}><Badge icon={icon} tone={tone} /><Text style={styles.rowTitle}>{title}</Text>{children}</Glass>
  </Pressable>
}

export function Menu() {
  const { user, go } = useWorkspace()
  const sections = [
    { label: 'Work', modules: work.filter(item => canUse(user, item.area)) },
    { label: 'HR', modules: team.filter(item => canAccess(user, item.area) && (item.page !== 'Approvals' || user.role !== 'CALLER')) },
  ]
  return <>
    <Glass blur><Row icon="person-circle-outline" title={user.name} subtitle={roleLabels[user.role] + ' · Account and settings'} onPress={() => go('Account')} /></Glass>
    {sections.filter(section => section.modules.length).map(section => <View style={styles.stack} key={section.label}>
      <Title small>{section.label}</Title><View style={s.grid}>{section.modules.map(item => <Tile key={item.page} title={item.title} icon={item.icon} tone={item.tone} onPress={() => go(item.page)} />)}</View>
    </View>)}
  </>
}

export function Home() {
  const { attendance, entries, user, go } = useWorkspace()
  const today = dayKey()
  const leads = types(entries, 'leads').filter(row => active(row) && !['Lost', 'Converted'].includes(status(row)))
  const due = leads.filter(row => dayKey(asString(row.data.due)) === today)
  const overdue = leads.filter(row => { const day = dayKey(asString(row.data.due)); return day && day < today })
  const calls = types(entries, 'communications').filter(row => row.data.channel === 'call')
  const callCount = calls.filter(row => dayKey(row.createdAt) === today).length
  const appointments = types(entries, 'appointments').filter(row => status(row) !== 'Cancelled' && dayKey(asString(row.data.due)) === today)
  const tiles: { title: string; count: number; caption: string; tone: Tone; page: Section; icon: Icon; area: string }[] = [
    { title: 'Follow-ups today', count: due.length, caption: due.length ? 'Due today' : 'Nothing due today', tone: 'mint', page: 'Leads', icon: 'checkmark-circle-outline', area: 'leads' },
    { title: 'Overdue follow-ups', count: overdue.length, caption: overdue.length ? 'Need attention' : 'You’re up to date', tone: 'rose', page: 'Leads', icon: 'alarm-outline', area: 'leads' },
    { title: 'Calls today', count: callCount, caption: 'Voice activity', tone: 'blue', page: 'Voice calls', icon: 'call-outline', area: 'voice' },
    { title: 'Appointments today', count: appointments.length, caption: appointments.length ? 'On your calendar' : 'Nothing booked', tone: 'violet', page: 'Appointments', icon: 'calendar-outline', area: 'appointments' },
  ]
  return <>
    {canAccess(user, 'hr') && <Glass tone="lemon" style={[styles.panel, styles.horizontal]} blur>
      <Badge icon="sunny-outline" tone="lemon" size={44} />
      <View style={styles.grow}><Muted>{attendance?.expectedStart ? 'Shift starts ' + timeText(attendance.expectedStart) : 'Your workday'}</Muted><Text style={s.shift}>{attendance?.status === 'Checked in' ? 'Checked in' : attendance?.status === 'Checked out' ? 'Checked out' : attendance?.workday === 'Off day' ? 'Off day' : 'Attendance'}</Text></View>
      <Button label={attendance?.status === 'Checked in' ? 'Check out' : attendance?.status === 'Not checked in' && attendance.workday !== 'Off day' ? 'Check in' : 'View'} onPress={() => go('Attendance')} />
    </Glass>}
    <View style={s.grid}>{tiles.filter(tile => canUse(user, tile.area)).map(tile => <Tile key={tile.title} title={tile.title} icon={tile.icon} tone={tile.tone} onPress={() => go(tile.page)}>
      <Text style={styles.metric}>{tile.count}</Text><Muted>{tile.caption}</Muted>
    </Tile>)}</View>
    {!!due.length && <><Title small>Due today</Title><RecordRows entries={due.slice(0, 3)} icon="person-outline" /></>}
    {!!overdue.length && <><Title small>Overdue</Title><RecordRows entries={overdue.slice(0, 3)} icon="alarm-outline" /></>}
  </>
}

type Draft = { id: string; prompt: string; result: string }
export function Ask({ token, draft, setDraft, history, addDraft, showHistory }: { token: string; draft?: Draft; setDraft: (draft: Draft) => void; history: Draft[]; addDraft: (draft: Draft) => void; showHistory: boolean }) {
  const { call, entries, demo, user } = useWorkspace()
  const [prompt, setPrompt] = useState('')
  const [agent, setAgent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const provider = useRemote<{ available: boolean }>(token, '/api/ai/status')
  const stored = useRemote<{ id: string; title: string; actor: string; createdAt: string; data: { result?: string } }[]>(token, showHistory ? '/api/ai/activity' : '')
  const agents = types(entries, 'ai-agent').filter(row => status(row) === 'Active' &&
    (row.data.accessMode !== 'Admins only' || user.role === 'ADMIN') &&
    (row.data.accessMode !== 'Admins and managers' || ['ADMIN', 'MANAGER'].includes(user.role)))
  const selected = agents.find(item => item.id === agent) || agents[0]
  const run = async () => {
    if (!prompt.trim() || busy) return
    const input = prompt.trim()
    setBusy(true); setError('')
    try {
      const result = demo ? 'Review the lead’s preferred destination and course, check the latest contact notes, then prepare a follow-up with the next admissions deadline.'
        : (await call<{ result: string }>('/api/ai/assist', json('POST', { prompt: input, agentId: selected?.id, consent: true }))).result
      addDraft({ id: String(Date.now()), prompt: input, result })
      setPrompt('')
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  if (showHistory) {
    const saved = stored.data?.filter(item => item.data.result) || []
    return <><ErrorText>{stored.error}</ErrorText>
      <Glass>{history.map(item => <Row key={item.id} title={item.prompt} icon="chatbubbles-outline" onPress={() => setDraft(item)} />)}
        {saved.map(item => <Row key={item.id} title={item.title} subtitle={[item.actor, dateText(item.createdAt)].filter(Boolean).join(' · ')} icon="document-text-outline" onPress={() => setDraft({ id: item.id, prompt: '', result: item.data.result! })} />)}
        {!history.length && !saved.length && <Empty icon="time-outline" title={!demo && stored.loading ? 'Loading drafts…' : 'No drafts yet'} />}
      </Glass></>
  }
  return <>
    {draft ? <>{!!draft.prompt && <Glass tone="mint" style={styles.panel}><Muted>You asked</Muted><Text style={styles.body}>{draft.prompt}</Text></Glass>}<Glass style={styles.panel}><Title small>Draft</Title><Text selectable style={styles.body}>{draft.result}</Text></Glass></>
      : <Glass tone="lemon" style={[styles.panel, s.askHero]} blur><Badge icon="sparkles-outline" size={51} /><Title>How can I help?</Title><Muted>Ask a workspace agent to prepare a draft for you to review.</Muted></Glass>}
    <Glass style={styles.panel} blur>
      {!!agents.length && <Chips scroll options={agents.map(item => ({ key: item.id, label: item.title }))} value={selected?.id || ''} onChange={setAgent} />}
      {!demo && provider.data?.available === false && <Muted>Connect a language model in the web workspace to use Ask.</Muted>}
      {!demo && provider.data?.available && !agents.length && <Muted>Activate an AI agent in the web workspace to use Ask.</Muted>}
      <Input label="Your prompt" placeholder="What would you like help with?" multiline maxLength={8000} value={prompt} onChangeText={setPrompt} />
      <VoiceInput token={token} disabled={busy} onText={value => setPrompt(previous => [previous.trim(), value].filter(Boolean).join('\n').slice(0, 8000))} />
      <ErrorText>{error || provider.error}</ErrorText>
      <Button label="Generate draft" icon="arrow-up-outline" disabled={!prompt.trim() || !demo && (!provider.data?.available || !selected)} busy={busy} onPress={() => {
        if (demo) { void run(); return }
        Alert.alert('Send prompt to the AI provider?', 'The CRM will send your prompt and published workspace knowledge to the configured provider and save the draft in AI activity.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Generate draft', onPress: () => void run() }])
      }} />
    </Glass>
  </>
}

export function PeriodControl({ label, previous, next, subtitle }: { label: string; previous: () => void; next: () => void; subtitle?: string }) {
  return <Glass style={[styles.horizontal, s.period]}>
    <IconButton icon="chevron-back" label="Previous period" onPress={previous} />
    <View style={{ flex: 1, alignItems: 'center' }}><Text style={styles.rowTitle}>{label}</Text>{subtitle && <Muted>{subtitle}</Muted>}</View>
    <IconButton icon="chevron-forward" label="Next period" onPress={next} />
  </Glass>
}

export function Appointments({ token, focus, setFocus }: { token: string; focus: string; setFocus: (date: string) => void }) {
  const { entries, user } = useWorkspace()
  const [period, setPeriod] = useState('Week')
  const [owner, setOwner] = useState('Team')
  const [mode, setMode] = useState('')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const bookings = useRemote<BookingPage[]>(token, mode && mode !== 'By answer' ? '/api/booking-pages' : '')
  const first = period === 'Month' ? focus.slice(0, 7) + '-01' : period === 'Week' ? weekStart(focus) : focus
  const nextMonth = (offset: number) => dayKey(new Date(Date.UTC(Number(focus.slice(0, 4)), Number(focus.slice(5, 7)) - 1 + offset, 1, 12)))
  const last = period === 'Month' ? addDays(nextMonth(1), -1) : addDays(first, period === 'Week' ? 6 : 0)
  const move = (direction: number) => setFocus(period === 'Month' ? nextMonth(direction) : addDays(focus, direction * (period === 'Week' ? 7 : 1)))
  const rows = types(entries, 'appointments').filter(row => {
    const date = dayKey(asString(row.data.due))
    return status(row) !== 'Cancelled' && date >= first && date <= last && (owner !== 'Mine' || owned(row, user)) &&
      (mode !== 'By answer' || Array.isArray(row.data.bookingAnswers) && row.data.bookingAnswers.some(value => value.toLowerCase().includes(answer.trim().toLowerCase())))
  }).sort((a, b) => asString(a.data.due).localeCompare(asString(b.data.due)))
  return <>
    <Chips options={choices(['Day', 'Week', 'Month'])} value={period} onChange={setPeriod} />
    <PeriodControl label={period === 'Month' ? dateText(first, { month: 'long', year: 'numeric' }) : rangeText(first, last)} previous={() => move(-1)} next={() => move(1)} />
    {period === 'Week' && <View style={s.week}>{days(first, 7).map(day => <Pressable key={day} accessibilityRole="button" accessibilityLabel={dateText(day, { weekday: 'long', day: 'numeric', month: 'long' })} onPress={() => { setFocus(day); setPeriod('Day') }} style={[s.day, day === dayKey() && styles.selected]}>
      <Muted>{dateText(day, { weekday: 'short' })}</Muted><Text style={styles.rowTitle}>{Number(day.slice(-2))}</Text>
    </Pressable>)}</View>}
    <Chips options={choices(['Team', 'Mine'])} value={owner} onChange={setOwner} />
    {mode === 'By answer' && <Search value={answer} onChange={setAnswer} placeholder="Search booking answers" />}
    {rows.length ? <RecordRows entries={rows} icon="calendar-outline" /> : <Glass><Empty icon="calendar-outline" title={mode === 'By answer' ? 'No matching bookings' : 'Nothing booked'} detail="Appointments for this period appear here." /></Glass>}
    <View style={s.grid}>{([{ title: 'Availability', icon: 'time-outline' }, { title: 'Booking link', icon: 'link-outline' }, { title: 'By answer', icon: 'list-outline' }] as const).map(item => <Tile key={item.title} {...item} tone="mint" onPress={() => { setMode(mode === item.title ? '' : item.title); setError('') }} />)}</View>
    {(mode === 'Availability' || mode === 'Booking link') && <Glass style={styles.panel}>
      <Title small>{mode}</Title>
      <ErrorText>{error || bookings.error}</ErrorText>
      {!bookings.data?.length && <Muted>{token && bookings.loading ? 'Loading booking pages…' : 'Create a booking page in the web workspace.'}</Muted>}
      {bookings.data?.map(page => <View key={page.id} style={styles.stack}>
        <Text style={styles.rowTitle}>{page.name}</Text>
        {mode === 'Availability' ? page.days.map((day, index) => <Row key={index} title={['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][index]} right={day.enabled ? day.start + '–' + day.end : 'Closed'} />)
          : <Button label={page.enabled ? 'Share booking link' : 'Booking page is paused'} disabled={!page.enabled} icon="share-outline" secondary onPress={() => {
            if (!webUrl) { setError('This build needs a CRM web URL to share booking links.'); return }
            const url = webUrl + '/booking/' + encodeURIComponent(page.id) + '/' + encodeURIComponent(page.slug)
            void Share.share({ message: url }).catch(cause => setError(errorText(cause)))
          }} />}
      </View>)}
      <Button label="Manage on the web" secondary onPress={() => void openWeb().catch(cause => setError(errorText(cause)))} />
    </Glass>}
  </>
}

export function Duplicates() {
  const { call, entries, detail, reload, demo } = useWorkspace()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const groups = duplicateGroups(types(entries, 'leads').filter(active))
  async function merge(keep: Entry, discard: Entry) {
    setBusy(true); setError('')
    try {
      const merged = await call<Entry>(recordId(keep.id) + '/merge', json('POST', { duplicateId: discard.id }))
      await reload()
      detail(merged)
    } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }
  return <><ErrorText>{error}</ErrorText>{groups.length ? groups.map(([key, group]) => <Glass key={key} style={styles.panel}>
    <Title small>{key}</Title>{group.map(item => <Row key={item.id} title={item.title} subtitle={status(item)} onPress={() => detail(item)} />)}
    {!demo && group.length === 2 && group.some(row => status(row) !== 'Converted') && <Button label="Review merge" secondary busy={busy} onPress={() => Alert.alert('Which lead should be kept?', 'The other lead will be archived and its activity will stay linked.', [
      { text: 'Cancel', style: 'cancel' },
      ...group.filter(item => status(group.find(row => row.id !== item.id)!) !== 'Converted').map(item => ({ text: 'Keep ' + item.title, onPress: () => void merge(item, group.find(row => row.id !== item.id)!) })),
    ])} />}
  </Glass>) : <Glass><Empty icon="copy-outline" title="No duplicates found" detail="Leads with a shared email address or phone number appear here." /></Glass>}</>
}

export function Activity({ voice = false, token = '' }: { voice?: boolean; token?: string }) {
  const { entries, detail } = useWorkspace()
  const [search, setSearch] = useState('')
  const [channel, setChannel] = useState('All channels')
  const notes = useRemote<(Timeline & { title: string })[]>(token, voice ? '' : '/api/records/activity')
  const noteRows = (notes.data || []).map((note): Entry => ({ id: note.id, title: note.title, type: 'mobile-note', data: { message: note.detail, channel: 'note', status: note.action }, createdAt: note.createdAt, updatedAt: note.createdAt }))
  const merged = [...types(entries, 'communications', ...(voice ? ['call-job'] : ['mobile-note'])), ...noteRows]
  const rows = merged.filter(row => (voice ? row.data.channel === 'call' || row.type === 'call-job' : channel === 'All channels' || asString(row.data.channel) === channel) && matches(row, search))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const channels = [...new Set(merged.map(row => asString(row.data.channel)).filter(Boolean))]
  return <>
    <Search value={search} onChange={setSearch} placeholder={voice ? 'Search calls' : 'Search lead, number or text'} />
    {!voice && <Chips scroll options={choices(['All channels', ...channels])} value={channel} onChange={setChannel} />}
    <ErrorText>{notes.error}</ErrorText>
    {rows.length ? <Glass>{rows.map((row, index) => <View key={row.id}>{index > 0 && <View style={styles.line} />}<Row title={row.title} subtitle={[row.data.channel || (voice ? 'Call queue' : 'Note'), status(row)].filter(Boolean).join(' · ')} right={dateText(row.createdAt)} icon={voice ? 'call-outline' : 'chatbubble-ellipses-outline'} onPress={() => detail(row)} /></View>)}</Glass>
      : <Glass><Empty icon={voice ? 'call-outline' : 'time-outline'} title={voice ? 'No calls found' : 'No activity found'} detail={voice ? 'Inbound calls and queued calls appear here.' : 'Workspace communications appear here.'} /></Glass>}
  </>
}

export function Reports() {
  const { entries, user } = useWorkspace()
  const [period, setPeriod] = useState('30 days')
  const [mine, setMine] = useState('All leads')
  const count = period === 'Today' ? 1 : Number(period.split(' ')[0])
  const now = dayKey()
  const start = addDays(now, 1 - count)
  const leads = types(entries, 'leads').filter(row => active(row) && (mine === 'All leads' || owned(row, user)))
  const current = leads.filter(row => dayKey(row.createdAt) >= start && dayKey(row.createdAt) <= now)
  const previous = leads.filter(row => dayKey(row.createdAt) >= addDays(start, -count) && dayKey(row.createdAt) < start)
  const converted = current.filter(row => status(row) === 'Converted').length
  const graph = days(start, count).map(day => current.filter(row => dayKey(row.createdAt) === day).length)
  const ceil = Math.max(1, ...graph)
  const byStage = [...new Set(current.map(status))].filter(Boolean)
  const leadDates = new Map(current.map(row => [row.id, Date.parse(row.createdAt)]))
  const firstReplies = new Map<string, number>()
  const instant = Date.now()
  for (const message of types(entries, 'communications')) {
    if (message.data.direction !== 'outbound') continue
    const states = message.data.channel === 'call' ? ['Answered', 'Completed'] : ['Sent', 'Delivered', 'Read']
    if (message.data.channel === 'internal' || !states.includes(status(message))) continue
    const id = asString(message.data.leadId)
    const leadDate = leadDates.get(id)
    const sent = Date.parse(asString(message.data.sentAt) || message.createdAt)
    if (leadDate !== undefined && sent >= leadDate && sent <= instant) {
      firstReplies.set(id, Math.min(firstReplies.get(id) ?? Infinity, (sent - leadDate) / 60_000))
    }
  }
  const replies = [...firstReplies.values()]
  const average = replies.reduce((sum, reply) => sum + reply, 0) / replies.length
  const withinTarget = replies.filter(reply => reply <= 15).length
  return <>
    <Chips options={choices(['Today', '7 days', '30 days', '90 days'])} value={period} onChange={setPeriod} />
    <Chips options={choices(['All leads', 'Mine'])} value={mine} onChange={setMine} />
    <Glass><Row icon="calendar-outline" title={rangeText(start, now)} subtitle={mine} /></Glass>
    <Glass style={styles.panel} blur>
      <Title small>New leads and conversions</Title>
      <View style={s.reportGrid}>
        <View style={styles.grow}><Text style={styles.metric}>{current.length}</Text><Muted>New leads</Muted></View>
        <View style={styles.grow}><Text style={styles.metric}>{converted}</Text><Muted>Converted</Muted></View>
        <View style={styles.grow}><Text style={styles.metric}>{current.length ? Math.round(converted * 100 / current.length) : 0}%</Text><Muted>Conversion rate</Muted></View>
      </View>
      <Muted>{previous.length} new leads in the preceding period</Muted>
      <View accessibilityLabel={current.length + ' new leads across ' + count + ' days'} style={s.chart}>
        {graph.map((value, index) => <View key={index} style={[s.bar, { height: Math.max(2, 74 * value / ceil), backgroundColor: value ? '#89812d' : '#cfdbd3' }]} />)}
      </View>
      <View style={[styles.horizontal, { justifyContent: 'space-between' }]}><Muted>{dateText(start)}</Muted><Muted>{dateText(now)}</Muted></View>
    </Glass>
    <Glass style={styles.panel}>
      <Title small>Replying to new leads</Title>
      <View style={s.reportGrid}>
        <View style={styles.grow}><Text style={styles.metric}>{replies.length ? average < 1 ? '<1 min' : Math.round(average) + ' min' : '–'}</Text><Muted>Average first reply</Muted></View>
        <View style={styles.grow}><Text style={styles.metric}>{replies.length ? Math.round(withinTarget * 100 / replies.length) + '%' : '–'}</Text><Muted>Within 15 minutes</Muted></View>
        <View style={styles.grow}><Text style={styles.metric}>{replies.length}/{current.length}</Text><Muted>Replied to</Muted></View>
      </View>
    </Glass>
    {byStage.length > 0 && <Glass style={styles.panel}><Title small>Leads by stage</Title>{byStage.map(stage => <Row key={stage} title={stage} right={String(current.filter(row => status(row) === stage).length)} />)}</Glass>}
  </>
}

export function SearchWorkspace() {
  const [query, setQuery] = useState('')
  const { entries } = useWorkspace()
  const rows = query.trim() ? types(entries, 'leads', 'tasks-workflows', 'contact', 'company', 'opportunity', 'appointments').filter(row => active(row) && matches(row, query)).slice(0, 100) : []
  return <><Search value={query} onChange={setQuery} placeholder="Search your workspace" />{rows.length ? <RecordRows entries={rows} />
    : <Glass><Empty icon="search-outline" title={query.trim() ? 'No results' : 'Find a workspace record'} detail="Search leads, tasks, contacts or appointments." /></Glass>}</>
}

export function Account() {
  const { user, signOut, demo } = useWorkspace()
  const [error, setError] = useState('')
  return <><Glass tone="lemon" style={styles.panel} blur><View style={styles.horizontal}><View style={s.avatar}><Text style={styles.rowTitle}>{initials(user.name)}</Text></View><View style={styles.grow}><Title small>{user.name}</Title><Muted>{roleLabels[user.role]}</Muted></View></View></Glass>
    <Glass><Row title="Email" subtitle={user.email} icon="mail-outline" /><View style={styles.line} /><Row title="Workspace" subtitle={user.company || 'CRM Workspace'} icon="business-outline" />{user.branch && <><View style={styles.line} /><Row title="Branch" subtitle={user.branch} icon="location-outline" /></>}</Glass>
    {!demo && <Button label="Open workspace settings on the web" secondary icon="open-outline" onPress={() => void openWeb().catch(cause => setError(errorText(cause)))} />}
    <ErrorText>{error}</ErrorText><Button label={demo ? 'Exit demo' : 'Sign out'} icon="log-out-outline" onPress={() => void signOut().catch(cause => setError(errorText(cause)))} />
  </>
}

const s = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10 },
  tile: { width: '48%', minWidth: 0 },
  tileGlass: { flex: 1, minHeight: 109, gap: 8 },
  shift: { fontSize: 17, fontWeight: '700', color: color.ink },
  askHero: { minHeight: 214, justifyContent: 'center', padding: 22 },
  period: { padding: 5 },
  week: { flexDirection: 'row', justifyContent: 'space-between', gap: 2 },
  day: { flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: 13, borderWidth: 1, borderColor: '#ffffffa0', backgroundColor: '#ffffff6e' },
  reportGrid: { flexDirection: 'row', gap: 10, paddingVertical: 9 },
  chart: { borderBottomWidth: 1, borderColor: '#b4c5b9', height: 82, flexDirection: 'row', alignItems: 'flex-end', gap: 1, paddingHorizontal: 1 },
  bar: { flex: 1, maxWidth: 26, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  avatar: { width: 50, height: 50, backgroundColor: '#fff4b2', alignItems: 'center', justifyContent: 'center', borderRadius: 18 },
})
