import { createContext, useContext, useState, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native'
import { BlurView } from 'expo-blur'
import { LinearGradient } from 'expo-linear-gradient'
import Ionicons from '@expo/vector-icons/Ionicons'
import { asString, errorText, type Data, type Editor, type Field } from './model'

export const color = { ink: '#232925', muted: '#58625b', olive: '#625b13', line: '#dce2dd', lemon: '#ffdc18', light: '#fff4b2', sage: '#d1e6df', base: '#ebefed', paper: '#f8f9f6', error: '#9b2f31' }
export const tones = {
  lemon: ['#fff8cde6', '#ffe7829c', '#675513'],
  mint: ['#e9f8efe6', '#c6e5d6b0', '#315d4b'],
  blue: ['#eef5fce6', '#d7e4f2c2', '#3c5574'],
  violet: ['#f4effde6', '#e6dcf4be', '#695696'],
  rose: ['#fff1ece6', '#f3d7d2aa', '#944b4e'],
  neutral: ['#ffffffd9', '#f4f8f3ad', '#58625b'],
} as const
export type Tone = keyof typeof tones
export type Icon = keyof typeof Ionicons.glyphMap
export const BlurTarget = createContext<RefObject<ComponentRef<typeof View> | null> | undefined>(undefined)

export function Glyph({ name, size = 21, tint = color.ink }: { name: Icon; size?: number; tint?: string }) {
  return <Ionicons name={name} color={tint} size={size} accessible={false} aria-hidden />
}

export function Glass({ children, style, tone = 'neutral', blur = false }: { children: ReactNode; style?: StyleProp<ViewStyle>; tone?: Tone; blur?: boolean }) {
  const target = useContext(BlurTarget)
  return <View style={[styles.glass, style]}>
    {blur && <BlurView pointerEvents="none" style={StyleSheet.absoluteFill} tint="light" intensity={58} blurTarget={target} blurMethod="dimezisBlurViewSdk31Plus" />}
    <LinearGradient pointerEvents="none" style={StyleSheet.absoluteFill} colors={[tones[tone][0], tones[tone][1]]} start={{ x: 0.05, y: 0 }} end={{ x: 1, y: 1 }} />
    {children}
  </View>
}

export function Ambient() {
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <LinearGradient style={StyleSheet.absoluteFill} colors={['#f8f9f6', '#edf1ee', '#dce2ee']} locations={[0, 0.68, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} />
    <LinearGradient style={StyleSheet.absoluteFill} colors={['#ffe891a0', '#ffe89135', '#ffe89100']} locations={[0, 0.37, 1]} start={{ x: 1, y: 0 }} end={{ x: 0.28, y: 0.52 }} />
    <LinearGradient style={StyleSheet.absoluteFill} colors={['#d1e6df00', '#d1e6dfa8', '#d1e6df00']} locations={[0, 0.45, 1]} start={{ x: 0, y: 0 }} end={{ x: 0.9, y: 0.88 }} />
  </View>
}

export function Badge({ icon, tone = 'lemon', size = 40 }: { icon: Icon; tone?: Tone; size?: number }) {
  return <LinearGradient colors={[tones[tone][0], tones[tone][1]]} style={[styles.badge, { height: size, width: size, borderRadius: size * 0.34 }]}>
    <Glyph name={icon} tint={tones[tone][2]} size={Math.round(size * 0.48)} />
  </LinearGradient>
}

export function IconButton({ icon, label, onPress, selected = false, disabled = false }: { icon: Icon; label: string; onPress: () => void; selected?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.iconButton, selected && styles.selected, pressed && styles.pressed, disabled && styles.disabled]}>
    <Glyph name={icon} tint={selected ? color.olive : color.ink} />
  </Pressable>
}

export function Button({ label, onPress, icon, secondary = false, disabled = false, busy = false }: { label: string; onPress: () => void; icon?: Icon; secondary?: boolean; disabled?: boolean; busy?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: disabled || busy, busy }} onPress={onPress} disabled={disabled || busy} style={({ pressed }) => [styles.button, secondary && styles.secondary, pressed && styles.pressed, (disabled || busy) && styles.disabled]}>
    {busy ? <ActivityIndicator color={color.ink} size="small" /> : icon && <Glyph name={icon} size={17} />}
    <Text style={styles.buttonLabel}>{label}</Text>
  </Pressable>
}

export function Title({ children, small = false }: { children: ReactNode; small?: boolean }) {
  return <Text accessibilityRole="header" style={small ? styles.sectionTitle : styles.title}>{children}</Text>
}

export function Muted({ children }: { children: ReactNode }) {
  return <Text style={styles.muted}>{children}</Text>
}

export function ErrorText({ children }: { children?: ReactNode }) {
  return children ? <Text accessibilityRole="alert" style={styles.error}>{children}</Text> : null
}

export function Empty({ icon, title, detail }: { icon: Icon; title: string; detail?: string }) {
  return <View style={styles.empty}>
    <Badge icon={icon} size={52} tone="mint" />
    <Text style={styles.sectionTitle}>{title}</Text>
    {detail && <Text style={styles.emptyDetail}>{detail}</Text>}
  </View>
}

export function Search({ value, onChange, placeholder = 'Search' }: { value: string; onChange: (value: string) => void; placeholder?: string }) {
  return <View style={styles.search}>
    <Glyph name="search-outline" size={19} tint={color.muted} />
    <TextInput accessibilityLabel={placeholder} value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={color.muted} style={styles.searchInput} returnKeyType="search" autoCorrect={false} />
    {!!value && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={9} onPress={() => onChange('')}><Glyph name="close-circle-outline" size={20} tint={color.muted} /></Pressable>}
  </View>
}

export function Chips({ options, value, onChange, scroll = false }: { options: { key: string; label: string }[]; value: string; onChange: (key: string) => void; scroll?: boolean }) {
  const content = options.map(item => <Pressable key={item.key} accessibilityRole="tab" accessibilityState={{ selected: item.key === value }} onPress={() => onChange(item.key)} style={[styles.chip, !scroll && { flex: 1 }, item.key === value && styles.selected]}>
    <Text style={[styles.chipLabel, item.key === value && styles.activeLabel]}>{item.label}</Text>
  </Pressable>)
  return scroll ? <ScrollView horizontal style={styles.chipStrip} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll} keyboardShouldPersistTaps="handled">{content}</ScrollView> : <View style={styles.chips}>{content}</View>
}
export const choices = (values: string[]) => values.map(value => ({ key: value, label: value }))

export function Row({ title, subtitle, right, icon, tone, onPress }: { title: string; subtitle?: string; right?: string; icon?: Icon; tone?: Tone; onPress?: () => void }) {
  const body = <>
    {icon && <Badge icon={icon} tone={tone || 'mint'} />}
    <View style={styles.grow}><Text style={styles.rowTitle} numberOfLines={2}>{title}</Text>{!!subtitle && <Text style={styles.muted} numberOfLines={2}>{subtitle}</Text>}</View>
    {!!right && <Text style={styles.right}>{right}</Text>}
    {onPress && <Glyph name="chevron-forward" size={16} tint={color.muted} />}
  </>
  return onPress ? <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.pressed]}>{body}</Pressable> : <View style={styles.row}>{body}</View>
}

export function Input({ label, trailing, style, ...props }: TextInputProps & { label: string; trailing?: ReactNode }) {
  const input = <TextInput accessibilityLabel={label} placeholderTextColor={color.muted} style={[styles.input, props.multiline && styles.multiline, trailing ? styles.inputWithAction : undefined, style]} {...props} />
  return <View style={styles.field}>
    <Text style={styles.label}>{label}</Text>
    {trailing ? <View>{input}<View style={styles.inputAction}>{trailing}</View></View> : input}
  </View>
}

function EditorField({ field, value, change }: { field: Field; value: Data[string]; change: (value: Data[string]) => void }) {
  if (field.type === 'toggle') return <View style={styles.row}><Text style={[styles.label, styles.grow]}>{field.label}</Text><Switch accessibilityLabel={field.label} value={value === true} onValueChange={change} trackColor={{ true: '#dcc33e' }} /></View>
  const label = field.label + (field.required ? ' *' : '')
  if (field.type === 'choice') return <View style={styles.field}><Text style={styles.label}>{label}</Text><View style={styles.wrap}>
    {field.choices?.map(item => <Pressable accessibilityRole="radio" accessibilityState={{ checked: item === value }} key={item} onPress={() => change(item)} style={[styles.chip, item === value && styles.selected]}><Text style={styles.chipLabel}>{item}</Text></Pressable>)}
  </View></View>
  const keyboardType = field.type === 'email' ? 'email-address' : field.type === 'phone' ? 'phone-pad' : field.type === 'number' ? 'decimal-pad' : 'default'
  return <Input label={label} keyboardType={keyboardType} autoCapitalize={['email', 'phone'].includes(field.type || '') ? 'none' : 'sentences'} value={asString(value)} onChangeText={change} multiline={field.type === 'multiline'} />
}

export function EditorBody({ editor, close }: { editor: Editor; close: () => void }) {
  const [values, setValues] = useState<Data>(editor.values || {})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const missing = editor.fields.find(field => field.required && !asString(values[field.key]).trim())
      if (missing) throw new Error('Enter ' + missing.label.toLowerCase() + '.')
      const next = { ...values }
      for (const field of editor.fields) {
        const value = next[field.key]
        if (typeof value === 'string') next[field.key] = value.trim()
        if (field.type === 'number' && asString(value).trim()) {
          const number = Number(value)
          if (!Number.isFinite(number)) throw new Error('Enter a number for ' + field.label.toLowerCase() + '.')
          next[field.key] = number
        }
      }
      await editor.submit(next)
      close()
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  return <View style={styles.stack}>
    {editor.fields.map(field => <EditorField key={field.key} field={field} value={values[field.key]} change={value => setValues(previous => ({ ...previous, [field.key]: value }))} />)}
    <ErrorText>{error}</ErrorText>
    <Button label={editor.button || 'Save'} busy={busy} onPress={() => void submit()} />
  </View>
}

export const styles = StyleSheet.create({
  glass: { borderRadius: 24, borderWidth: 1, borderColor: '#ffffffeb', overflow: 'hidden', backgroundColor: '#ffffff20' },
  badge: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#ffffffaf', flexShrink: 0 },
  iconButton: { width: 43, height: 43, borderRadius: 15, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#ffffffde', backgroundColor: '#ffffff93' },
  button: { minHeight: 48, paddingHorizontal: 15, paddingVertical: 10, borderRadius: 15, backgroundColor: color.lemon, borderWidth: 1, borderColor: '#e5c120', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  secondary: { backgroundColor: '#ffffffa6', borderColor: '#ffffff' },
  buttonLabel: { fontSize: 14, fontWeight: '700', color: color.ink, textAlign: 'center', flexShrink: 1 },
  pressed: { opacity: 0.73 },
  disabled: { opacity: 0.55 },
  title: { fontSize: 30, fontWeight: '800', color: color.ink, letterSpacing: -1.25 },
  sectionTitle: { fontSize: 17, fontWeight: '700', color: color.ink, letterSpacing: -0.3 },
  muted: { color: color.muted, fontSize: 13, lineHeight: 19 },
  error: { color: color.error, fontSize: 13, lineHeight: 19, fontWeight: '600' },
  empty: { alignItems: 'center', paddingVertical: 40, paddingHorizontal: 18, gap: 11 },
  emptyDetail: { color: color.muted, fontSize: 13, lineHeight: 19, textAlign: 'center', maxWidth: 290 },
  search: { minHeight: 47, borderRadius: 15, borderWidth: 1, borderColor: '#ffffff', paddingHorizontal: 13, backgroundColor: '#ffffffac', flexDirection: 'row', alignItems: 'center', gap: 9 },
  searchInput: { flex: 1, color: color.ink, fontSize: 14, paddingVertical: 11 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, padding: 3, borderWidth: 1, borderColor: '#fff', borderRadius: 18, backgroundColor: '#ffffff66' },
  chipStrip: { flexGrow: 0, flexShrink: 0 },
  chipScroll: { alignItems: 'center', flexDirection: 'row', gap: 6, paddingVertical: 2, paddingRight: 4 },
  chip: { minHeight: 37, minWidth: 42, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 14, borderWidth: 1, borderColor: '#ffffffdd', backgroundColor: '#ffffff68' },
  selected: { backgroundColor: '#fff0a6', borderColor: '#ebcd59' },
  chipLabel: { color: color.muted, fontSize: 12, fontWeight: '600', textAlign: 'center' },
  activeLabel: { color: color.ink, fontWeight: '700' },
  grow: { flex: 1, minWidth: 0 },
  row: { minHeight: 62, paddingVertical: 11, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowTitle: { fontSize: 15, fontWeight: '700', color: color.ink },
  right: { fontSize: 12, color: color.muted, maxWidth: 105, textAlign: 'right' },
  field: { gap: 6 },
  label: { fontSize: 13, color: color.ink, fontWeight: '700' },
  input: { minHeight: 46, padding: 12, borderWidth: 1, borderColor: color.line, borderRadius: 13, fontSize: 15, color: color.ink, backgroundColor: '#ffffffab' },
  inputWithAction: { paddingEnd: 49 },
  inputAction: { position: 'absolute', top: 0, bottom: 0, end: 1 },
  multiline: { minHeight: 98, textAlignVertical: 'top' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  stack: { gap: 12 },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: '#dbe2db', marginHorizontal: 13 },
  horizontal: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  panel: { padding: 15, gap: 10 },
  metric: { color: color.ink, fontSize: 30, fontWeight: '800', letterSpacing: -0.8, fontVariant: ['tabular-nums'] },
  body: { color: color.ink, fontSize: 14, lineHeight: 21 },
  keyboard: { flex: 1 },
})
