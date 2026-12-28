import { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { api } from '../api'
import { askSends, type AskState } from '../ask'
import { textDir } from '../textDir'
import { ASK_MAX_QUESTION_CHARS, type AskTurn, type ProviderStatus } from '../../../shared/types'
import type { useRecordingNotes } from '../hooks/useRecordingNotes'
import AskAnswer from './AskAnswer'

interface Props {
  id: string
  title: string
  elapsed: number
  offline: boolean
  ai: (ProviderStatus & { name: string }) | null
  notes: ReturnType<typeof useRecordingNotes>
  ask?: AskState
  onAsk: (id: string, question: string, recording: { title: string; elapsed: number }) => void
  onCancel: (id: string) => void
  onDraft: (id: string, draft: string) => void
}

export default function RecordingAsk({ id, title, elapsed, offline, ai, notes, ask, onAsk, onCancel, onDraft }: Props) {
  const [turns, setTurns] = useState<AskTurn[]>([])
  const [historyError, setHistoryError] = useState(false)
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [status, setStatus] = useState<string | null>('Checking transcription…')
  useEffect(() => {
    let mounted = true
    const read = () => { void api.liveAskStatus(id).then((s) => { if (mounted) setStatus(s) }) }
    read()
    const timer = window.setInterval(read, 3000)
    return () => { mounted = false; window.clearInterval(timer) }
  }, [id, offline])
  useEffect(() => {
    let mounted = true
    setHistoryLoaded(false)
    api.askHistory(id).then((history) => { if (mounted) { setTurns(history); setHistoryError(false); setHistoryLoaded(true) } })
      .catch(() => { if (mounted) { setHistoryError(true); setHistoryLoaded(true) } })
    return () => { mounted = false }
  }, [id, ask?.answer, ask?.pending])
  useEffect(() => { if (offline && ask?.pending) onCancel(id) }, [offline, id, ask?.pending, onCancel])

  const question = ask?.draft ?? ''
  const busy = !!ask?.pending
  const reason = offline ? 'Offline mode is on, so nothing is sent.' : status ||
    (ai === null ? 'Checking for the AI tool…' : !ai.available ? `${ai.reason ?? 'The AI tool is unavailable'}. Choose or install an AI tool in Settings.` : '')
  const history = turns.filter((turn, i) => !(ask?.answer && i === turns.length - 1 && turn.question === ask.question && JSON.stringify(turn.answer) === JSON.stringify(ask.answer)))
  return <section className="ask" aria-labelledby="record-ask-h">
    <h2 className="ask-h" id="record-ask-h">Ask about the meeting so far</h2>
    <form className="ask-q" onSubmit={(event) => { event.preventDefault(); if (!reason && !busy && question.trim()) onAsk(id, question.trim(), { title, elapsed }) }}>
      <input aria-labelledby="record-ask-h" aria-describedby="record-ask-note" placeholder="What did we decide?"
        value={question} maxLength={ASK_MAX_QUESTION_CHARS} dir={question ? textDir(question) : undefined}
        disabled={!!reason || busy} onChange={(event) => onDraft(id, event.target.value)} />
      {busy ? <button type="button" onClick={() => onCancel(id)}>Cancel</button> :
        <button type="submit" disabled={!!reason || !question.trim()}><Sparkles size={12} aria-hidden="true" /> Ask</button>}
    </form>
    <p className="hint" id="record-ask-note">{reason || `Sends your question, ${askSends({ notes: notes.notes, markers: notes.markers })} so far${turns.length || !historyLoaded ? ', and earlier questions and answers' : ''} to ${ai?.name}.${notes.markers.filter((marker) => marker.still).length > 10 ? ' Only the first 10 marker stills are sent.' : ''} Speakers are Mic and Call audio until you stop.`}</p>
    {busy && <div className="ask-a"><p className="hint">Reading the meeting so far…</p><span className="bar indeterminate"><i /></span></div>}
    {ask?.error && !busy && <div className="warn-banner">{ask.error}</div>}
    {historyError && <div className="warn-banner">The saved conversation could not be read.</div>}
    {ask?.answer && !busy && <AskAnswer question={ask.question} answer={ask.answer} />}
    {history.slice().reverse().map((turn, i) => <AskAnswer key={i} question={turn.question} answer={turn.answer} />)}
  </section>
}
