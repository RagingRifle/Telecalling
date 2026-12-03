import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mic, Square } from 'lucide-react'
import { request } from './api'

const recordingFormats = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']

export function AssistantVoice({ token, disabled, onText }: { token: string; disabled: boolean; onText: (transcript: string) => void }) {
  const status = useQuery({ queryKey: ['assistant-voice', token], queryFn: () => request<{ available: boolean }>('/api/ai/voice', token), enabled: Boolean(token) })
  const media = useRef<{ stream: MediaStream; recorder: MediaRecorder; timer: number } | undefined>(undefined)
  const mounted = useRef(false)
  const [clip, setClip] = useState<Blob>()
  const [preview, setPreview] = useState('')
  const [recording, setRecording] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (media.current) {
        window.clearTimeout(media.current.timer)
        media.current.stream.getTracks().forEach(track => track.stop())
        media.current = undefined
      }
    }
  }, [])
  useEffect(() => {
    if (!clip) { setPreview(''); return }
    const url = URL.createObjectURL(clip)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [clip])

  async function start() {
    setError('')
    setBusy(true)
    let stream: MediaStream | undefined
    try {
      const mimeType = recordingFormats.find(encoding => MediaRecorder.isTypeSupported(encoding))
      if (!mimeType) throw new Error('This browser does not support a compatible microphone format')
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mounted.current) { stream.getTracks().forEach(track => track.stop()); return }
      const recorder = new MediaRecorder(stream, { mimeType })
      const chunks: Blob[] = []
      const stop = () => { if (recorder.state === 'recording') recorder.stop() }
      media.current = { stream, recorder, timer: window.setTimeout(stop, 45_000) }
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      recorder.onstop = () => {
        window.clearTimeout(media.current?.timer)
        stream?.getTracks().forEach(track => track.stop())
        media.current = undefined
        if (mounted.current) {
          setRecording(false)
          if (chunks.length) setClip(new Blob(chunks, { type: mimeType.split(';')[0] }))
          else setError('No audio was recorded')
        }
      }
      recorder.start()
      setRecording(true)
    } catch (cause) {
      window.clearTimeout(media.current?.timer)
      media.current = undefined
      stream?.getTracks().forEach(track => track.stop())
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not access the microphone')
    } finally { if (mounted.current) setBusy(false) }
  }

  async function send() {
    if (!clip) return
    setError('')
    setBusy(true)
    const data = new FormData()
    data.set('consent', 'true')
    data.set('audio', clip, `recording.${clip.type.split('/')[1]}`)
    try {
      const result = await request<{ text: string }>('/api/ai/voice', token, { method: 'POST', body: data })
      if (mounted.current) { onText(result.text); setClip(undefined) }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not transcribe the recording')
    } finally { if (mounted.current) setBusy(false) }
  }

  if (!status.data?.available || typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return null
  return <div className="full-field assistant-voice">
    {recording ? <button type="button" className="button secondary" onClick={() => { if (media.current?.recorder.state === 'recording') media.current.recorder.stop() }}><Square size={16} /> Stop recording</button>
      : clip ? <><audio controls src={preview || undefined} /><div className="partner-invitation-buttons"><button type="button" className="button secondary" disabled={disabled || busy} onClick={() => void send()}>{busy ? 'Transcribing…' : 'Send recording for transcription'}</button>
        <button type="button" className="text-button" disabled={busy} onClick={() => setClip(undefined)}>Discard</button></div></>
      : <button type="button" className="button secondary" disabled={disabled || busy} onClick={() => void start()}><Mic size={16} /> Record voice input</button>}
    {recording && <small role="status">Recording up to 45 seconds</small>}
    {error && <p role="alert" className="inline-error">{error}</p>}
  </div>
}
