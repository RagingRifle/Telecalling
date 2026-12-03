import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, AppState, BackHandler, Image, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { BlurTargetView } from 'expo-blur'
import * as ImagePicker from 'expo-image-picker'
import * as Location from 'expo-location'
import * as SecureStore from 'expo-secure-store'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { ApiError, json, records, request, saveRecord } from './api'
import { demoEntries, demoUser } from './demo'
import { AttendanceScreen, Leave, Requests, TeamCalendar, Timesheets, useLeaveRequest } from './Hr'
import { canAccess, canUse, dateText, dayKey, errorText, initials, taskBoards, type Attendance, type Editor, type Entry, type Save, type Section, type Timeline, type User } from './model'
import { Customers, Detail, Leads, Tasks, labels, useRecordEditor } from './Records'
import { Account, Activity, Appointments, Ask, Duplicates, Home, Menu, Reports, SearchWorkspace } from './Screens'
import { Ambient, BlurTarget, Button, EditorBody, Empty, ErrorText, Glass, Glyph, IconButton, Input, Muted, Title, color, styles, type Icon } from './ui'
import { Workspace, openWeb, sampleEntry, useWorkspace } from './workspace'

const sessionKey = 'telecalling.workspace.session'
const selfPath = '/api/hr/self'
const clockPath = '/api/hr/attendance/me'
const sampleAttendance: Attendance = { status: 'Not checked in', date: dayKey(), workday: 'Full day', expectedStart: dayKey() + 'T10:00:00+05:30', expectedEnd: dayKey() + 'T18:00:00+05:30' }
type Session = { token: string; user: User; demo?: boolean }
type Draft = { id: string; prompt: string; result: string }
type Route = { page: Section } | { record: Entry } | { editor: Editor }

export default function App() {
  return <SafeAreaProvider><StatusBar style="dark" /><Root /></SafeAreaProvider>
}

function Root() {
  const [session, setSession] = useState<Session>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setLoading(true); setError('')
    void (async () => {
      const token = await SecureStore.getItemAsync(sessionKey)
      if (token) {
        const user = await request<User>('/auth/me', token)
        if (active) setSession({ token, user })
      }
    })().catch(async cause => {
      if (cause instanceof ApiError && cause.status === 401) await SecureStore.deleteItemAsync(sessionKey).catch(() => undefined)
      else if (active) setError(errorText(cause))
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [retry])
  const signIn = async (value: Session) => {
    if (!value.demo) await SecureStore.setItemAsync(sessionKey, value.token)
    setSession(value)
  }
  const signOut = async () => {
    if (!session?.demo) await SecureStore.deleteItemAsync(sessionKey)
    setSession(undefined); setError('')
  }
  if (loading) return <Frame><View style={s.center}><ActivityIndicator color={color.olive} size="large" /></View></Frame>
  if (!session || session.user.mfaSetupRequired) return <SignIn session={session} onSignIn={signIn} onSignOut={signOut} onRetry={error ? () => setRetry(value => value + 1) : undefined} initialError={error} />
  return <SignedIn key={session.user.id} session={session} signOut={signOut} />
}

function Frame({ children, overlay }: { children: ReactNode; overlay?: ReactNode }) {
  const insets = useSafeAreaInsets()
  const target = useRef<ComponentRef<typeof View>>(null)
  return <BlurTarget.Provider value={target}>
    <View style={s.frame}>
      <BlurTargetView ref={target} style={StyleSheet.absoluteFill}><Ambient /></BlurTargetView>
      <View style={[s.frame, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>{children}</View>
      {overlay}
    </View>
  </BlurTarget.Provider>
}

function SignIn({ session, onSignIn, onSignOut, onRetry, initialError }: { session?: Session; onSignIn: (value: Session) => Promise<void>; onSignOut: () => Promise<void>; onRetry?: () => void; initialError: string }) {
  const insets = useSafeAreaInsets()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [code, setCode] = useState('')
  const [secret, setSecret] = useState('')
  const [showCode, setShowCode] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const setup = !!session?.user.mfaSetupRequired
  async function submit() {
    setBusy(true); setError('')
    try {
      if (session && setup) {
        if (!secret) {
          const result = await request<{ secret: string }>('/auth/mfa/setup', session.token, json('POST', { password }))
          setSecret(result.secret); setCode(''); setPassword(''); setPasswordVisible(false)
        } else {
          const { token } = await request<{ token: string }>('/auth/mfa/enable', session.token, json('POST', { code }))
          await onSignIn({ token, user: await request<User>('/auth/me', token) })
        }
      } else {
        const result = await request<Session>('/auth/login', '', json('POST', { email: email.trim().toLowerCase(), password, code: code.trim() || undefined }))
        await onSignIn(result)
        setPassword(''); setPasswordVisible(false); setCode('')
      }
    } catch (cause) {
      const message = errorText(cause)
      if (!setup && message.includes('authenticator code')) setShowCode(true)
      setError(message)
    } finally { setBusy(false) }
  }
  return <Frame><KeyboardAvoidingView style={s.frame} behavior="padding">
    <ScrollView style={s.scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={[s.signInScroll, { paddingBottom: insets.bottom + 22 }]}>
      <View style={s.signInInner}>
        <View style={s.brand}><Image source={require('../assets/icon.png')} style={s.brandImage} /><Text style={s.brandText}>CRM Workspace</Text></View>
        <Glass blur style={s.signInCard}>
          <Title>{setup ? 'Set up your authenticator' : 'Sign in'}</Title>
          <Muted>{setup ? 'Your workspace requires an authenticator code to continue.' : 'Use the same account as your web workspace.'}</Muted>
          {!setup && <Input label="Work email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" />}
          {!secret && <Input label="Password" value={password} onChangeText={setPassword} secureTextEntry={!passwordVisible} autoCapitalize="none" autoCorrect={false} autoComplete="current-password" trailing={
            <Pressable accessibilityRole="button" accessibilityLabel={passwordVisible ? 'Hide password' : 'Show password'} onPress={() => setPasswordVisible(value => !value)} style={s.passwordToggle}>
              <Glyph name={passwordVisible ? 'eye-off-outline' : 'eye-outline'} size={20} tint={color.muted} />
            </Pressable>
          } />}
          {!!secret && <Glass tone="lemon" style={styles.panel}><Muted>Add your CRM account to an authenticator app using this setup key.</Muted><Text selectable style={s.secret}>{secret}</Text></Glass>}
          {((setup && !!secret) || (!setup && showCode)) && <Input label="Authenticator code" value={code} onChangeText={setCode} keyboardType="number-pad" maxLength={6} autoComplete="one-time-code" />}
          <ErrorText>{error || initialError}</ErrorText>
          <Button label={setup ? secret ? 'Verify code' : 'Get setup key' : 'Sign in'} icon="arrow-forward-outline" busy={busy} disabled={setup ? secret ? code.length !== 6 : !password : !email.trim() || !password} onPress={() => void submit()} />
          {setup ? <><Button label="Sign out" secondary onPress={() => void onSignOut().catch(cause => setError(errorText(cause)))} />
            {!!secret && <Button label="Get a new setup key" secondary onPress={() => { setSecret(''); setCode(''); setError('') }} />}</> :
            <><Button label="Explore demo workspace" secondary onPress={() => void onSignIn({ token: '', user: demoUser, demo: true })} /><Button label="Open the web workspace" secondary icon="open-outline" onPress={() => void openWeb().catch(cause => setError(errorText(cause)))} /></>}
          {!!onRetry && <Button label="Retry saved session" secondary onPress={onRetry} />}
        </Glass>
      </View>
    </ScrollView>
  </KeyboardAvoidingView></Frame>
}

function SignedIn({ session, signOut }: { session: Session; signOut: () => Promise<void> }) {
  const { token, user, demo = false } = session
  const [entries, setEntries] = useState<Entry[]>(demo ? demoEntries : [])
  const [attendance, setAttendance] = useState<Attendance | undefined>(demo ? sampleAttendance : undefined)
  const [workdays, setWorkdays] = useState<string[]>(demo ? Array(7).fill('Full day') : [])
  const [attendanceError, setAttendanceError] = useState('')
  const [hrError, setHrError] = useState('')
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(!demo)
  const [tab, setTab] = useState<Section>(user.role === 'PARTNER' ? 'Menu' : 'Home')
  const [routes, setRoutes] = useState<Route[]>([])
  const [noteMap, setNoteMap] = useState<Record<string, Timeline[]>>({})
  const running = useRef<AbortController | undefined>(undefined)
  const revision = useRef(0)
  const logout = useRef(signOut)
  logout.current = signOut
  const current = routes[routes.length - 1]
  const go = (page: Section) => setRoutes(value => [...value, { page }])
  const detail = (record: Entry) => setRoutes(value => [...value, { record }])
  const edit = (editor: Editor) => setRoutes(value => [...value, { editor }])
  const pop = () => setRoutes(value => value.slice(0, -1))
  const select = (item: Section) => { setRoutes([]); setTab(item) }
  useEffect(() => {
    if (Platform.OS !== 'android') return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (routes.length) { pop(); return true }
      if (tab !== 'Home' && user.role !== 'PARTNER') { select('Home'); return true }
      return false
    })
    return () => subscription.remove()
  }, [routes.length, tab, user.role])
  async function call<T>(path: string, options?: RequestInit) {
    try { return await request<T>(path, token, options) }
    catch (cause) {
      if (cause instanceof ApiError && cause.status === 401) await logout.current()
      throw cause
    }
  }
  async function reload() {
    if (demo || user.role === 'PARTNER') { setRefreshing(false); return }
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    const startingRevision = revision.current
    const options = { signal: controller.signal }
    const hr = canAccess(user, 'hr')
    setRefreshing(true); setError('')
    const response = await Promise.allSettled([
      records(token, controller.signal),
      hr ? call<Attendance>(clockPath, options) : Promise.resolve(undefined),
      hr ? call<{ workdays: string[]; records: Entry[] }>(selfPath, options) : Promise.resolve(undefined),
    ] as const)
    if (controller.signal.aborted) return
    const [general, clock, self] = response
    if (general.status === 'fulfilled') {
      const own = self.status === 'fulfilled' ? self.value?.records || [] : []
      const all = [...new Map([...general.value, ...own].map(row => [row.id, row])).values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      if (revision.current === startingRevision) setEntries(all)
    } else {
      if (general.reason instanceof ApiError && general.reason.status === 401 && !hr) await logout.current()
      else setError(errorText(general.reason))
    }
    if (clock.status === 'fulfilled') { setAttendance(clock.value); setAttendanceError('') } else setAttendanceError(errorText(clock.reason))
    if (self.status === 'fulfilled') { setWorkdays(self.value?.workdays || []); setHrError('') } else setHrError(errorText(self.reason))
    setRefreshing(false)
  }
  useEffect(() => {
    void reload()
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void reload() })
    return () => { running.current?.abort(); subscription.remove() }
    // The session is fixed for the lifetime of this workspace.
  }, [token, demo, user.id])
  async function save(input: Save, selfService = false) {
    let entry: Entry
    if (demo) {
      const previous = entries.find(row => row.id === input.id)
      entry = { ...sampleEntry(input.id || 'demo-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), input.type, input.title, { ...previous?.data, ...input.data }), createdAt: previous?.createdAt || new Date().toISOString() }
    } else if (selfService) {
      const { start, end, kind, notes, hours } = input.data
      const kindPath = input.type === 'leave' ? '/leave' : '/timesheets'
      entry = await call<Entry>(selfPath + kindPath + (input.id ? '/' + encodeURIComponent(input.id) : ''), json(input.id ? 'PATCH' : 'POST', { start, end, kind, notes, hours }))
    } else {
      try { entry = await saveRecord(token, input) }
      catch (cause) { if (cause instanceof ApiError && cause.status === 401) await logout.current(); throw cause }
    }
    revision.current++
    setEntries(previous => [entry, ...previous.filter(row => row.id !== entry.id)])
    return entry
  }
  async function clock() {
    if (!attendance) return
    const out = attendance.status === 'Checked in'
    if (demo) {
      setAttendance({ ...attendance, status: out ? 'Checked out' : 'Checked in', ...(out ? { checkOut: new Date().toISOString() } : { checkIn: new Date().toISOString() }) })
      return
    }
    let body: FormData | undefined
    if (!out && (attendance.requirePhoto || attendance.requireLocation)) {
      body = new FormData()
      if (attendance.requirePhoto) {
        if (!(await ImagePicker.requestCameraPermissionsAsync()).granted) throw new Error('Allow camera access to take the check-in photo.')
        const photo = await ImagePicker.launchCameraAsync({ cameraType: ImagePicker.CameraType.front, mediaTypes: ['images'], quality: 0.35, exif: false })
        if (photo.canceled) return
        const image = photo.assets[0]
        if (image.fileSize && image.fileSize > 1_500_000) throw new Error('The photo is larger than 1.5 MB. Try taking it again.')
        const type = image.mimeType === 'image/png' ? 'image/png' : 'image/jpeg'
        body.append('photo', { uri: image.uri, name: type === 'image/png' ? 'check-in.png' : 'check-in.jpg', type } as unknown as Blob)
      }
      if (attendance.requireLocation) {
        if (!(await Location.requestForegroundPermissionsAsync()).granted) throw new Error('Allow location access to check in.')
        const { coords } = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
        if (coords.accuracy == null) throw new Error('Location accuracy is unavailable. Try again with a clearer view of the sky.')
        body.append('location', JSON.stringify({ latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy }))
      }
    }
    const updated = await call<Attendance>(clockPath + (out ? '/out' : '/in'), { method: 'POST', body })
    setAttendance(previous => ({ ...previous, ...updated }))
    await reload()
  }
  function demoFavourite(id: string, selected: boolean) {
    setEntries(previous => {
      const without = previous.filter(row => row.type !== 'lead-favourite' || row.data.leadId !== id)
      return selected ? [sampleEntry('favourite-' + id, 'lead-favourite', 'Favourite lead', { leadId: id }), ...without] : without
    })
  }
  function demoNote(id: string, body: string) {
    const stamp = new Date().toISOString()
    const note = { id: stamp, action: 'Note by ' + user.name, detail: body, createdAt: stamp }
    setNoteMap(previous => ({ ...previous, [id]: [note, ...previous[id] || []] }))
    setEntries(previous => [sampleEntry(stamp, 'mobile-note', previous.find(row => row.id === id)?.title || 'Note', { channel: 'note', message: body }, stamp), ...previous])
  }
  return <Workspace.Provider value={{ user, entries, attendance, attendanceError, workdays, hrError, demo, go, detail, edit, save, call, reload, clock, demoFavourite, demoNote, signOut }}>
    <Shell tab={tab} select={select} route={current} pop={pop} token={token} noteMap={noteMap} refreshing={refreshing} error={error} />
  </Workspace.Provider>
}

const tabs: { page: Section; icon: Icon; filled: Icon; area: string }[] = [
  { page: 'Home', icon: 'home-outline', filled: 'home', area: '' },
  { page: 'Leads', icon: 'people-outline', filled: 'people', area: 'leads' },
  { page: 'Ask', icon: 'sparkles-outline', filled: 'sparkles', area: 'ai' },
  { page: 'Tasks', icon: 'albums-outline', filled: 'albums', area: 'tasks' },
  { page: 'Menu', icon: 'grid-outline', filled: 'grid', area: '' },
]
const titles: Partial<Record<Section, string>> = { Duplicates: 'Possible duplicates', Activity: 'Activity history' }

function Shell({ tab, select, route, pop, token, noteMap, refreshing, error }: { tab: Section; select: (tab: Section) => void; route?: Route; pop: () => void; token: string; noteMap: Record<string, Timeline[]>; refreshing: boolean; error: string }) {
  const w = useWorkspace()
  const insets = useSafeAreaInsets()
  const editor = useRecordEditor()
  const newLeave = useLeaveRequest()
  const [boardId, setBoard] = useState('')
  const [lane, setLane] = useState('')
  const [customerTab, setCustomerTab] = useState('contact')
  const [appointmentDay, setAppointmentDay] = useState(dayKey)
  const [draft, setDraft] = useState<Draft>()
  const [history, setHistory] = useState<Draft[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const page = route && 'page' in route ? route.page : tab
  const record = route && 'record' in route ? w.entries.find(row => row.id === route.record.id) || route.record : undefined
  const currentEditor = route && 'editor' in route ? route.editor : undefined
  const sectionLabel = record ? labels[record.type] || (record.type === 'attendance-correction' ? 'Attendance correction' : 'Activity details') : titles[page] || page
  const heading = currentEditor?.title || (record ? sectionLabel[0].toUpperCase() + sectionLabel.slice(1) : sectionLabel)
  const isHome = !route && page === 'Home'
  const showNav = !route
  const visibleTabs = tabs.filter(item => item.area ? canUse(w.user, item.area) : item.page !== 'Home' || w.user.role !== 'PARTNER')
  const hour = Number(dateText(new Date().toISOString(), { hour: 'numeric', hourCycle: 'h23' }))
  const greeting = hour < 12 ? 'Good morning,' : hour < 18 ? 'Good afternoon,' : 'Good evening,'
  const openAccount = () => w.go('Account')
  const accountButton = <Pressable accessibilityRole="button" accessibilityLabel="Account and settings" onPress={openAccount} style={[styles.iconButton, s.profile]}><Text style={s.profileLabel}>{initials(w.user.name)}</Text></Pressable>
  function add() {
    if (page === 'Tasks') {
      const boards = taskBoards(w.entries)
      editor({ type: 'tasks-workflows', board: boards.find(item => item.id === boardId) || boards[0], stage: lane })
    } else if (page === 'Appointments') editor({ type: 'appointments', day: appointmentDay })
    else if (page === 'Customers') editor({ type: customerTab })
    else if (page === 'Leave') newLeave()
    else editor({ type: 'leads' })
  }
  const actions = !record && !currentEditor ? <>
    {isHome && w.user.role !== 'PARTNER' && <IconButton icon="search-outline" label="Search workspace" onPress={() => w.go('Search')} />}
    {['Leads', 'Tasks', 'Customers', 'Appointments', 'Leave'].includes(page) && <IconButton icon="add" label={'Add ' + (page === 'Customers' ? labels[customerTab] : page === 'Leave' ? 'leave request' : page.toLowerCase().slice(0, -1))} selected onPress={add} />}
    {page === 'Ask' && <><IconButton icon="time-outline" label="Draft history" selected={showHistory} onPress={() => setShowHistory(value => !value)} /><IconButton icon="create-outline" label="New draft" onPress={() => { setDraft(undefined); setShowHistory(false) }} /></>}
    {!route && page !== 'Menu' && accountButton}
  </> : null
  const screens: Record<Section, ReactNode> = {
    Home: <Home />, Leads: <Leads />, Ask: <Ask token={token} draft={draft} setDraft={item => { setDraft(item); setShowHistory(false) }} history={history} showHistory={showHistory} addDraft={item => { setDraft(item); setHistory(value => [item, ...value]) }} />,
    Tasks: <Tasks boardId={boardId} lane={lane} setBoard={setBoard} setLane={setLane} />, Menu: <Menu />,
    Appointments: <Appointments token={token} focus={appointmentDay} setFocus={setAppointmentDay} />, Customers: <Customers tab={customerTab} setTab={setCustomerTab} />,
    Reports: <Reports />, Duplicates: <Duplicates />, Activity: <Activity token={token} />, 'Voice calls': <Activity voice />,
    Attendance: <AttendanceScreen />, Leave: <Leave />, Timesheets: <Timesheets />, 'My requests': <Requests token={token} />, Approvals: <Requests token={token} approvals />,
    Account: <Account />, Search: <SearchWorkspace />, 'Team calendar': <TeamCalendar />,
  }
  return <Frame>
    <View style={s.layout}>
      <Glass style={s.header} blur>
        <View style={styles.horizontal}>
          {!!route && <IconButton icon="chevron-back" label="Go back" onPress={pop} />}
          <View style={styles.grow}>
            {isHome ? <><Muted>{dateText(dayKey(), { weekday: 'long', day: 'numeric', month: 'long' })}</Muted><Text accessibilityRole="header" style={s.greeting}>{greeting} <Text style={s.name}>{w.user.name.split(' ')[0]}</Text></Text></> : <Title small={!!route}>{heading}</Title>}
          </View>
          {actions}
        </View>
      </Glass>
      {!route && w.demo && <Text style={s.demoLabel}>Demo workspace</Text>}
      {!!error && <View style={s.banner}><ErrorText>{error}</ErrorText><IconButton icon="refresh" label="Retry loading workspace" onPress={() => void w.reload()} /></View>}
      <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView key={currentEditor ? 'editor-' + currentEditor.title : record ? 'record-' + record.id : page} style={s.scroll}
          keyboardShouldPersistTaps="handled" contentContainerStyle={[s.scrollContent, { paddingBottom: showNav ? insets.bottom + 95 : insets.bottom + 26 }]}
          refreshControl={!currentEditor && !w.demo && w.user.role !== 'PARTNER' ? <RefreshControl refreshing={refreshing} onRefresh={() => void w.reload()} tintColor={color.olive} colors={[color.olive]} /> : undefined}>
          {currentEditor ? <Glass style={styles.panel} blur><EditorBody editor={currentEditor} close={pop} /></Glass> : record ? <Detail entry={record} token={token} demoTimeline={noteMap[record.id] || []} /> :
            w.user.role === 'PARTNER' && page === 'Menu' ? <><Menu /><Glass><Empty icon="business-outline" title="Partner workspace" detail="Open your account to continue to the web workspace." /></Glass></> : screens[page]}
        </ScrollView>
      </KeyboardAvoidingView>
      {showNav && <View style={[s.dockWrap, { bottom: insets.bottom + 8 }]} pointerEvents="box-none">
        <Glass blur style={s.dock}>
          {visibleTabs.map(item => <Pressable key={item.page} accessibilityRole="tab" accessibilityLabel={item.page} accessibilityState={{ selected: item.page === tab }} onPress={() => select(item.page)} style={[s.tab, item.page === tab && s.tabActive]}>
            <View style={[s.tabIcon, item.page === 'Ask' && s.askIcon]}><Glyph name={item.page === tab ? item.filled : item.icon} size={20} tint={item.page === tab || item.page === 'Ask' ? color.ink : color.muted} /></View>
            <Text style={[s.tabLabel, item.page === tab && s.tabLabelActive]} numberOfLines={1}>{item.page}</Text>
          </Pressable>)}
        </Glass>
      </View>}
    </View>
  </Frame>
}

const s = StyleSheet.create({
  frame: { flex: 1, backgroundColor: 'transparent' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  layout: { flex: 1, width: '100%', maxWidth: 680, alignSelf: 'center' },
  header: { marginTop: 5, marginHorizontal: 15, padding: 11, borderRadius: 21 },
  greeting: { color: color.ink, fontSize: 26, fontWeight: '800', letterSpacing: -0.9, marginTop: 2 },
  name: { color: color.olive },
  profile: { backgroundColor: '#fff4b2', borderColor: '#ebce5e' },
  profileLabel: { color: color.ink, fontSize: 13, fontWeight: '800' },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 15, paddingTop: 13, flexGrow: 1, gap: 12 },
  dockWrap: { position: 'absolute', left: 15, right: 15 },
  dock: { flexDirection: 'row', justifyContent: 'space-between', gap: 3, padding: 5, borderRadius: 23, minHeight: 63, backgroundColor: '#f4f7ede0' },
  tab: { flex: 1, minWidth: 0, borderRadius: 17, paddingVertical: 4, paddingHorizontal: 2, justifyContent: 'center', alignItems: 'center', gap: 2 },
  tabActive: { backgroundColor: '#fff0a6', borderWidth: 1, borderColor: '#ecce58' },
  tabIcon: { minHeight: 28, minWidth: 30, alignItems: 'center', justifyContent: 'center' },
  askIcon: { backgroundColor: color.lemon, borderRadius: 10 },
  tabLabel: { fontSize: 11, color: color.muted, fontWeight: '600' },
  tabLabelActive: { color: color.ink, fontWeight: '800' },
  demoLabel: { color: color.olive, fontSize: 11, fontWeight: '700', marginTop: 7, marginHorizontal: 19 },
  banner: { marginTop: 8, marginHorizontal: 15, paddingLeft: 10, backgroundColor: '#fff3ed', borderRadius: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  signInScroll: { flexGrow: 1, paddingHorizontal: 20, paddingTop: 24 },
  signInInner: { width: '100%', maxWidth: 470, alignSelf: 'center', marginVertical: 'auto', gap: 18 },
  signInCard: { padding: 21, gap: 14 },
  passwordToggle: { width: 46, flex: 1, alignItems: 'center', justifyContent: 'center' },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 11, marginLeft: 4 },
  brandImage: { width: 48, height: 48, borderRadius: 15 },
  brandText: { fontSize: 15, fontWeight: '800', color: color.ink },
  secret: { fontSize: 16, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', color: color.ink },
})
