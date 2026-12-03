import { useEffect, useRef, useState } from 'react'
import { AppState, Platform, View } from 'react-native'
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio'
import { File } from 'expo-file-system'
import { errorText } from './model'
import { Button, ErrorText, Muted, styles } from './ui'
import { useRemote, useWorkspace } from './workspace'

const path = '/api/ai/voice'
function removeClip(uri: string) {
  if (!uri) return
  try { new File(uri).delete() } catch { /* The OS may already have cleared its cache. */ }
}

export function VoiceInput({ token, disabled, onText }: { token: string; disabled: boolean; onText: (value: string) => void }) {
  const status = useRemote<{ available: boolean }>(token, Platform.OS === 'web' ? '' : path)
  return status.data?.available ? <Recorder disabled={disabled} onText={onText} /> : null
}

function Recorder({ disabled, onText }: { disabled: boolean; onText: (value: string) => void }) {
  const { call } = useWorkspace()
  const [uri, setUri] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef('')
  const mounted = useRef(false)
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY, event => {
    if (event.hasError && mounted.current) setError(event.error || 'Could not record audio.')
    if (!event.isFinished) return
    void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined)
    if (!event.url) return
    if (!mounted.current || event.hasError) { removeClip(event.url); return }
    latest.current = event.url
    setUri(event.url)
  })
  const recording = useAudioRecorderState(recorder)
  useEffect(() => {
    mounted.current = true
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active' && recorder.isRecording) void recorder.stop().catch(() => undefined)
    })
    return () => {
      mounted.current = false
      subscription.remove()
      removeClip(latest.current)
      void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined)
    }
  }, [recorder])
  async function start() {
    setBusy(true); setError('')
    try {
      if (!(await requestRecordingPermissionsAsync()).granted) throw new Error('Allow microphone access to record voice input.')
      if (!mounted.current) return
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
      await recorder.prepareToRecordAsync()
      if (mounted.current) {
        latest.current = recorder.uri || ''
        recorder.record({ forDuration: 45 })
      }
    } catch (cause) {
      void setAudioModeAsync({ allowsRecording: false }).catch(() => undefined)
      if (mounted.current) setError(errorText(cause))
    } finally { if (mounted.current) setBusy(false) }
  }
  function discard() {
    removeClip(uri)
    latest.current = ''
    setUri('')
  }
  async function send() {
    setBusy(true); setError('')
    try {
      const body = new FormData()
      body.append('consent', 'true')
      body.append('audio', { uri, name: 'recording.m4a', type: 'audio/mp4' } as unknown as Blob)
      const result = await call<{ text: string }>(path, { method: 'POST', body })
      if (mounted.current) { onText(result.text); discard() }
    } catch (cause) { if (mounted.current) setError(errorText(cause)) }
    finally { if (mounted.current) setBusy(false) }
  }
  return <View style={styles.stack}>
    {recording.isRecording ? <><Muted>Recording up to 45 seconds</Muted><Button label="Stop recording" secondary icon="stop-outline" onPress={() => void recorder.stop().catch(cause => setError(errorText(cause)))} /></> :
      uri ? <><Muted>Send this recording to the configured speech provider to add its transcript to your prompt.</Muted><Button label="Transcribe recording" secondary icon="mic-outline" disabled={disabled} busy={busy} onPress={() => void send()} /><Button label="Discard recording" secondary disabled={busy} onPress={discard} /></> :
        <Button label="Record voice input" secondary icon="mic-outline" disabled={disabled} busy={busy} onPress={() => void start()} />}
    <ErrorText>{error}</ErrorText>
  </View>
}
