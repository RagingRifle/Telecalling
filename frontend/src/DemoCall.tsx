import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AudioLines, Mic, Phone, PhoneOff, Send, Sparkles, Square, Volume2 } from 'lucide-react'
import { Status } from './ui'
import { asString, type Entry } from './workspace'

type RecognitionResult = ArrayLike<{ transcript: string }> & { isFinal: boolean }
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
type ModelAvailability = 'unavailable' | 'downloadable' | 'downloading' | 'available'
type ModelSession = {
  prompt(input: string, options: { signal: AbortSignal }): Promise<string>
  destroy(): void
}
type BrowserModel = {
  availability(): Promise<ModelAvailability>
  create(options: {
    signal: AbortSignal
    initialPrompts: { role: 'system'; content: string }[]
    monitor(monitor: EventTarget): void
  }): Promise<ModelSession>
}
const voiceWindow = window as Window & {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
  LanguageModel?: BrowserModel
}
const SpeechRecognition = voiceWindow.SpeechRecognition ?? voiceWindow.webkitSpeechRecognition
const greeting = 'Hi, this is the admissions team. What would you like to study, and is there a country you’re considering?'
const defaultInstruction = 'Ask about the student’s course, preferred destination and intake, then suggest a practical next step.'
const startingTurns = [{ from: 'agent', text: greeting }] as const
type Turn = { from: 'you' | 'agent'; text: string }
type CallState = 'ready' | 'live' | 'ended'

function sampleReply(text: string, count: number) {
  if (/thank|bye/i.test(text)) return 'Thanks for speaking with me today. A counsellor can help you compare options and plan your next steps.'
  if (/cost|fee|budget|scholarship/i.test(text)) return 'Your budget will help narrow the list. What annual tuition range are you comfortable with?'
  if (/deadline|intake|september|january/i.test(text)) return 'We can shortlist courses for your preferred intake. Have you started gathering your transcripts?'
  return [
    'Thanks for sharing that. Which intake are you aiming for, and what is your latest qualification?',
    'That helps. Would you prefer to compare a few universities first, or focus on preparing your application?',
    'A counsellor can review your qualifications and suggest suitable programmes. Is there anything else you would like to ask?',
  ][Math.min(count, 2)]
}

const speechErrors: Record<string, string> = {
  'not-allowed': 'Allow microphone access in your browser, then try again.',
  'service-not-allowed': 'Your browser has blocked speech recognition. You can type your turn below.',
  'audio-capture': 'No microphone is available. Check your input device or type your turn.',
  'no-speech': 'No speech was detected. Try the microphone again or type your turn.',
  network: 'The browser’s speech recognition service is unavailable. You can type your turn.',
}

export function DemoCall({ entries }: { entries: Entry[] }) {
  const agents = entries.filter(entry => entry.type === 'ai-agent' && entry.data.purpose === 'First caller')
  const [agentId, setAgentId] = useState('')
  const agent = agents.find(entry => entry.id === agentId)
  const [mode, setMode] = useState(voiceWindow.LanguageModel ? 'model' : 'sample')
  const [availability, setAvailability] = useState<ModelAvailability>()
  const [prepared, setPrepared] = useState(false)
  const [download, setDownload] = useState<number>()
  const [preparing, setPreparing] = useState(false)
  const [call, setCall] = useState<CallState>('ready')
  const [callMode, setCallMode] = useState(mode)
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [listening, setListening] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [thinking, setThinking] = useState(false)
  const [language, setLanguage] = useState('en-IN')
  const [voiceId, setVoiceId] = useState('')
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [error, setError] = useState('')
  const recognition = useRef<Recognition>(null)
  const utterance = useRef<SpeechSynthesisUtterance>(null)
  const session = useRef<ModelSession>(null)
  const modelController = useRef<AbortController>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const studentTurns = turns.filter(turn => turn.from === 'you').length
  const playback = window.speechSynthesis
  const englishVoices = voices.filter(voice => voice.lang.toLowerCase().startsWith('en'))

  useEffect(() => {
    let mounted = true
    const refreshVoices = () => setVoices(playback?.getVoices() || [])
    refreshVoices()
    playback?.addEventListener('voiceschanged', refreshVoices)
    void voiceWindow.LanguageModel?.availability()
      .then(state => { if (mounted) setAvailability(state) })
      .catch(() => { if (mounted) setAvailability('unavailable') })
    return () => {
      mounted = false
      playback?.removeEventListener('voiceschanged', refreshVoices)
      const activeMic = recognition.current
      recognition.current = null
      activeMic?.abort()
      if (utterance.current) {
        utterance.current = null
        playback?.cancel()
      }
      modelController.current?.abort()
      session.current?.destroy()
    }
  }, [playback])

  useEffect(() => {
    const log = transcript.current
    if (log) log.scrollTop = log.scrollHeight
  }, [turns, thinking])

  function resetModel() {
    modelController.current?.abort()
    modelController.current = null
    session.current?.destroy()
    session.current = null
    setPrepared(false)
  }

  async function prepareModel() {
    const model = voiceWindow.LanguageModel
    if (!model || preparing) return
    resetModel()
    const controller = new AbortController()
    modelController.current = controller
    setPreparing(true)
    setDownload(undefined)
    setError('')
    try {
      const created = await model.create({
        signal: controller.signal,
        initialPrompts: [{ role: 'system', content: `You are the admissions counsellor on a simulated phone call. Speak in plain English in one to three short sentences. Ask only one question at a time. Use these instructions from the workspace: ${asString(agent?.data.instructions).slice(0, 4000) || defaultInstruction}` }],
        monitor(monitor) {
          monitor.addEventListener('downloadprogress', event => {
            if (!controller.signal.aborted) setDownload(Math.round((event as ProgressEvent).loaded * 100))
          })
        },
      })
      if (controller.signal.aborted) { created.destroy(); return }
      session.current = created
      setPrepared(true)
      setAvailability('available')
    } catch {
      if (!controller.signal.aborted) setError('The browser could not load its language model. You can retry or switch to sample replies.')
    } finally {
      if (!controller.signal.aborted) setPreparing(false)
    }
  }

  function stopPlayback() {
    if (utterance.current) {
      utterance.current = null
      playback?.cancel()
    }
    setSpeaking(false)
  }

  function speak(text: string) {
    if (!playback || !window.SpeechSynthesisUtterance) {
      setError('Speech playback is unavailable in this browser. The transcript is available below.')
      return
    }
    stopPlayback()
    const speech = new SpeechSynthesisUtterance(text)
    const voice = englishVoices.find(option => option.voiceURI === voiceId)
      || englishVoices.find(option => option.lang.toLowerCase() === language.toLowerCase())
    speech.voice = voice ?? null
    speech.lang = voice?.lang || language
    utterance.current = speech
    const finish = () => {
      if (utterance.current !== speech) return
      utterance.current = null
      setSpeaking(false)
    }
    speech.onend = finish
    speech.onerror = () => {
      if (utterance.current !== speech) return
      finish()
      setError('The selected voice could not play. Try another voice or check your audio output.')
    }
    setSpeaking(true)
    playback.speak(speech)
  }

  function startListening() {
    if (!SpeechRecognition || recognition.current) return
    stopPlayback()
    setError('')
    const mic = new SpeechRecognition()
    mic.lang = language
    mic.continuous = true
    mic.interimResults = true
    mic.onresult = event => {
      if (recognition.current !== mic) return
      setDraft(Array.from(event.results, result => result[0].transcript.trim()).join(' ').slice(0, 4000))
    }
    mic.onerror = event => {
      if (recognition.current === mic && event.error !== 'aborted') setError(speechErrors[event.error] || 'Speech recognition stopped. Try again or type your turn.')
    }
    mic.onend = () => {
      if (recognition.current !== mic) return
      recognition.current = null
      setListening(false)
    }
    try {
      recognition.current = mic
      mic.start()
      setListening(true)
    } catch {
      recognition.current = null
      setError('The microphone could not start. Check browser permissions or type your turn.')
    }
  }

  async function sendTurn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = draft.trim()
    if (!text || listening || thinking || call !== 'live') return
    const current = modelController.current
    const activeModel = session.current
    stopPlayback()
    setError('')
    setDraft('')
    setThinking(true)
    try {
      if (callMode === 'model' && (!activeModel || !current)) throw new Error('Model session lost')
      const reply = activeModel && current ? (await activeModel.prompt(text, { signal: current.signal })).trim() : sampleReply(text, studentTurns)
      if (current?.signal.aborted) return
      if (!reply) throw new Error('Empty response')
      setTurns(previous => [...previous, { from: 'you', text }, { from: 'agent', text: reply }])
      speak(reply)
    } catch {
      if (current?.signal.aborted) return
      setDraft(text)
      setError('The model could not answer this turn. Try a shorter message or end the call to reset the session.')
    } finally {
      if (!current?.signal.aborted) setThinking(false)
    }
  }

  function startCall() {
    setTurns([...startingTurns])
    setDraft('')
    setError('')
    setCall('live')
    setCallMode(mode)
    speak(greeting)
  }

  function endCall() {
    const mic = recognition.current
    recognition.current = null
    mic?.abort()
    stopPlayback()
    resetModel()
    setListening(false)
    setThinking(false)
    setError('')
    setCall('ended')
  }

  const live = call === 'live'
  const lastReply = [...turns].reverse().find(turn => turn.from === 'agent')
  const modelUnsupported = !voiceWindow.LanguageModel || availability === 'unavailable'
  return <div className={live ? 'demo-call-layout active-call' : 'demo-call-layout'}>
    <section className="glass-card settings-card demo-call-settings">
      <div className="integration-heading">
        <span className="section-icon violet"><AudioLines size={22} aria-hidden="true" /></span>
        <div><h2>Simulate a call</h2><p>Play the student and speak with an admissions agent using your browser’s microphone and audio.</p></div>
      </div>
      <fieldset className="demo-call-fields" disabled={live || preparing}>
        <label>Agent instructions<select value={agentId} onChange={event => { setAgentId(event.target.value); resetModel() }}>
          <option value="">Default admissions agent</option>
          {agents.map(option => <option key={option.id} value={option.id}>{option.title}</option>)}
        </select></label>
        <label>Speech recognition language<select value={language} onChange={event => setLanguage(event.target.value)}>
          <option value="en-IN">English (India)</option><option value="en-US">English (United States)</option><option value="en-GB">English (United Kingdom)</option>
        </select></label>
        <label>Speaking voice<select value={voiceId} onChange={event => setVoiceId(event.target.value)} disabled={!englishVoices.length}>
          <option value="">Browser default</option>
          {englishVoices.map(voice => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} ({voice.lang})</option>)}
        </select></label>
        <label>Reply engine<select value={mode} onChange={event => { setMode(event.target.value); setError(''); resetModel() }}>
          <option value="model">On-device language model</option><option value="sample">Sample replies</option>
        </select></label>
      </fieldset>
      {mode === 'model' ? <>
        <p>{modelUnsupported ? 'The on-device model is unavailable on this browser or device. Choose Sample replies to try the microphone and voice playback.' : 'The browser runs this model on your device. The first use may download a model.'}</p>
        {!live && !modelUnsupported && !prepared && <button className="button secondary" disabled={preparing} onClick={() => void prepareModel()}><Sparkles size={16} aria-hidden="true" /> {preparing ? download === undefined ? 'Preparing model…' : `Downloading model · ${download}%` : 'Prepare browser model'}</button>}
        {prepared && !live && <Status value="Model ready" />}
      </> : <p>Sample replies are scripted. Use the on-device language model to test generated responses and custom agent instructions.</p>}
      <p className="demo-call-note">Your browser may use an online service to transcribe speech. The call transcript clears when you leave this tab.</p>
    </section>
    <section className="glass-card demo-call-session">
      <header className="demo-call-header">
        <div><h2>Practice conversation</h2><Status value={live ? 'In call' : call === 'ended' ? 'Call ended' : 'Ready'} /></div>
        {live ? <button className="button secondary" onClick={endCall}><PhoneOff size={16} aria-hidden="true" /> End call</button> :
          <button className="button primary" disabled={mode === 'model' && !prepared} onClick={startCall}><Phone size={16} aria-hidden="true" /> {call === 'ended' ? 'New call' : 'Start call'}</button>}
      </header>
      <div className="demo-call-transcript" ref={transcript} role="log" aria-label="Call transcript">
        {turns.length ? turns.map((turn, index) => <div className={`demo-turn ${turn.from}`} key={index}>
          <b>{turn.from === 'you' ? 'You' : callMode === 'sample' ? 'Agent · sample' : 'Agent'}</b><p>{turn.text}</p>
        </div>) : <p className="demo-call-empty">Start a call to hear the greeting. Then use your microphone or type a reply.</p>}
      </div>
      <div className="demo-call-controls">
        {error && <p className="inline-error" role="alert">{error}</p>}
        {live && <>
          <div className="demo-call-actions">
            <button type="button" className="button secondary" disabled={!SpeechRecognition || thinking} onClick={() => listening ? recognition.current?.stop() : startListening()}>
              {listening ? <Square size={15} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}{listening ? 'Stop microphone' : 'Use microphone'}
            </button>
            <button type="button" className="button secondary" disabled={!playback || !lastReply || listening || thinking} onClick={() => speaking ? stopPlayback() : lastReply && speak(lastReply.text)}>
              <Volume2 size={16} aria-hidden="true" />{speaking ? 'Stop audio' : 'Replay reply'}
            </button>
          </div>
          <p className="demo-call-state" role="status">{listening ? 'Listening… stop the microphone when you finish.' : thinking ? 'The agent is thinking…' : !SpeechRecognition ? 'Microphone transcription is unavailable here. You can type a reply.' : 'Review the transcription or type a reply before sending.'}</p>
          <form className="demo-call-reply" onSubmit={event => void sendTurn(event)}>
            <label>Your reply<textarea value={draft} onChange={event => setDraft(event.target.value)} rows={2} maxLength={4000} readOnly={listening || thinking} placeholder="Speak or type your response" /></label>
            <button className="button primary" disabled={!draft.trim() || listening || thinking}><Send size={16} aria-hidden="true" /> Send reply</button>
          </form>
        </>}
      </div>
    </section>
  </div>
}
