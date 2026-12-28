import { Fragment, type ReactNode } from 'react'
import type { AskAnswer as Answer, AskCite } from '../../../shared/types'
import { fmtTs } from '../fmt'
import { textDir } from '../textDir'

interface Props {
  question: string
  answer: Answer
  onCite?: (cite: AskCite) => void
  citeLabel?: (cite: AskCite) => ReactNode
}

export default function AskAnswer({ question, answer, onCite, citeLabel }: Props) {
  const closing = (text = '') => /^[.,;:!?)\]…]+/.exec(text)?.[0] ?? ''
  return <div className="ask-a">
    <p className="ask-asked" dir={textDir(question)}>{question}</p>
    <p className="ask-text" dir={textDir(answer.parts.map((part) => part.text).join(' '))}>
      {answer.parts.map((part, i) => {
        const close = closing(answer.parts[i + 1]?.text)
        const text = answer.parts[i - 1]?.cites.length ? part.text.slice(closing(part.text).length) : part.text
        return <Fragment key={i}>{text}{part.cites.map((cite, j) => <Fragment key={j}> <span className="ask-link">
          {onCite ? <button type="button" className="ask-cite" dir="ltr" title="Show this moment in the transcript" onClick={() => onCite(cite)}>{citeLabel?.(cite) ?? fmtTs(cite.start)}</button> : <span dir="ltr">{fmtTs(cite.start)}</span>}
          {j === part.cites.length - 1 && close}
        </span></Fragment>)}</Fragment>
      })}
    </p>
    <p className="ask-meta">Answered by local {answer.provider} · {answer.model}</p>
    {answer.warning && <p className="warn-banner">{answer.warning}</p>}
  </div>
}
