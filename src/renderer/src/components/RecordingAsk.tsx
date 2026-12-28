import { Fragment, useEffect, useRef, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { api } from '../api'
import { askSends } from '../ask'
import { fmtTs } from '../fmt'
import { textDir } from '../textDir'
import { ASK_MAX_QUESTION_CHARS, type AskResult, type AskTurn, type ProviderStatus } from '../../../shared/types'
import type { useRecordingNotes } from '../hooks/useRecordingNotes'

interface Props {
  id: string
  title: string
  elapsed: number
  offline: boolean
  ai: (ProviderStatus & { name: string }) | null
  notes: ReturnType<typeof useRecordingNotes>
}

export default function RecordingAsk({ id, title, elapsed, offline, ai, notes }: Props) {
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<AskTurn[]>([])
  const [pending, setPending] = useState(false)
  const [serverPending, setServerPending] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState<string | null>('Checking transcription…')
  const generation = useRef(0)

  useEffect(() => {
    let mounted = true
    const read = () => {
      void api.liveAskStatus(id).then((s) => { if (mounted) setStatus(s) })
      void api.askBusy(id).then((busy) => { if (mounted) setServerPending(busy) })
      void api.askHistory(id).then((history) => { if (mounted) setTurns(history) }).catch(() => {
        if (mounted) setError('The earlier questions could not be read.')
      })
    }
    read()
    const timer = window.setInterval(read, 3000)
    return () => { mounted = false; window.clearInterval(timer) }
  }, [id, offline])

  const cancel = () => {
    generation.current++
    void api.cancelAsk(id)
    setPending(false)
    setServerPending(false)
  }
  useEffect(() => {
    if (offline) cancel()
  }, [offline, id])

  const send = async () => {
    if (pending || serverPending || offline || status || !ai?.available || !question.trim()) return
    const current = ++generation.current
    const asked = question.trim()
    setPending(true)
    setError('')
    const saved = await notes.flush().catch(() => null)
    if (current !== generation.current) return
    if (!saved || !saved.stored || saved.late.length) {
      setError('Notes or marker stills are still being saved. Try again when they are saved.')
      setPending(false)
      return
    }
    const result: AskResult = await api.askMeeting(id, asked, { title, elapsed }).catch((e) => ({ error: String(e) }))
    if (current !== generation.current) return
    if (result.error) setError(result.error)
    else if (result.answer) {
      const history = await api.askHistory(id).catch(() => null)
      if (current !== generation.current) return
      if (history) setTurns(history)
      else setError('The answer was saved, but the conversation could not be read.')
      setQuestion('')
    }
    setPending(false)
  }
  const busy = pending || serverPending
  const reason = offline ? 'Offline mode is on, so nothing is sent.' : status ||
    (ai === null ? 'Checking for the AI tool…' : !ai.available ? `${ai.reason ?? 'The AI tool is unavailable'}. Choose or install an AI tool in Settings.` : '')

  return <section className="ask" aria-labelledby="record-ask-h">
    <h2 className="ask-h" id="record-ask-h">Ask about the meeting so far</h2>
    <form className="ask-q" onSubmit={(event) => { event.preventDefault(); void send() }}>
      <input aria-labelledby="record-ask-h" aria-describedby="record-ask-note" placeholder="What did we decide?"
        value={question} maxLength={ASK_MAX_QUESTION_CHARS} dir={question ? textDir(question) : undefined}
        disabled={!!reason || busy} onChange={(event) => setQuestion(event.target.value)} />
      {busy ? <button type="button" onClick={cancel}>Cancel</button> :
        <button type="submit" disabled={!!reason || !question.trim()}><Sparkles size={12} aria-hidden="true" /> Ask</button>}
    </form>
    <p className="hint" id="record-ask-note">{reason || `Sends your question and ${askSends({ notes: notes.notes, markers: notes.markers })} so far to ${ai?.name}.${notes.markers.filter((marker) => marker.still).length > 10 ? ' Only the first 10 marker stills are sent.' : ''} Speakers are Mic and Call audio until you stop.`}</p>
    {busy && <div className="ask-a"><p className="hint">Reading the meeting so far…</p><span className="bar indeterminate"><i /></span></div>}
    {error && <div className="warn-banner">{error}</div>}
    {turns.map((turn, i) => <div className="ask-a" key={i}>
      <p className="ask-asked" dir={textDir(turn.question)}>{turn.question}</p>
      <p className="ask-text" dir={textDir(turn.answer.parts.map((part) => part.text).join(' '))}>
        {turn.answer.parts.map((part, j) => <Fragment key={j}>{part.text}{part.cites.map((cite, k) => <span key={k}> {fmtTs(cite.start)}</span>)}</Fragment>)}
      </p>
      <p className="ask-meta">Answered by local {turn.answer.provider} · {turn.answer.model}</p>
    </div>)}
  </section>
}
