import { FINISH_AT_SITE, READ_ONLY_PROCEED, answeredLine, droppedLine, finishAddress, grantedLine, howText, ownerAnswersOf } from '../council/bridge-call'

const quoted = 'whitespace-pre-wrap break-words text-foreground'

export function OwnerAnswers({ event, className = '' }: { event: { response?: object }; className?: string }) {
  const o = ownerAnswersOf(event)
  if (!o) return null
  const aDrop = droppedLine('answered', o.answeredDropped, o.answered.length)
  const gDrop = droppedLine('granted', o.grantedDropped, o.granted.length)
  return (
    <div className={`flex flex-col gap-1 font-mono text-[11px] text-muted-foreground ${className}`}>
      {o.answered.length > 0 && (
        <details>
          <summary className="cursor-pointer text-violet-600 dark:text-violet-400">{answeredLine(o.answered.length)}</summary>
          <ol className="mt-1 flex flex-col gap-2 border-l border-violet-500/40 pl-3">
            {o.answered.map((q, i) => (
              <li key={i} className="flex flex-col gap-0.5">
                <div>
                  <span>question {q.n}, as the site asked it:</span>
                  <div className={quoted}>{q.question}</div>
                </div>
                {q.options && q.options.length > 0 && (
                  <div>
                    <span>its options:</span>
                    <ul className="pl-3">
                      {q.options.map((opt, j) => {
                        const chosen = q.how === 'choice' && opt === q.answer
                        return (
                          <li key={j} className={chosen ? 'text-foreground' : ''}>
                            <span aria-hidden>{chosen ? '● ' : '○ '}</span>
                            <span className="whitespace-pre-wrap break-words">{opt}</span>
                            {chosen && <span className="text-violet-600 dark:text-violet-400"> (chosen)</span>}
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )}
                <div>
                  <span>answered for you, {howText(q.how)}:</span>
                  <div className={quoted}>{q.answer}</div>
                </div>
              </li>
            ))}
          </ol>
        </details>
      )}
      {aDrop && <div>{aDrop}</div>}
      {o.granted.length > 0 && (
        <details>
          <summary className="cursor-pointer text-violet-600 dark:text-violet-400">{grantedLine(o.granted.length)}</summary>
          <div className="mt-1 border-l border-violet-500/40 pl-3">
            <div className="mb-1">{READ_ONLY_PROCEED}</div>
            <ol className="flex flex-col gap-2">
              {o.granted.map((g, i) => (
                <li key={i} className="flex flex-col gap-0.5">
                  <div>
                    <span>step {g.n}, the control pressed:</span>
                    <div className={quoted}>{g.label}</div>
                  </div>
                  <div>
                    <span>the site's card said:</span>
                    {g.text ? <div className={quoted}>{g.text}</div> : <div>(no words)</div>}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </details>
      )}
      {gDrop && <div>{gDrop}</div>}
    </div>
  )
}

export function FinishAtSite({ bridge }: { bridge?: { kind?: string; site?: string; address?: unknown } }) {
  const href = finishAddress(bridge)
  if (!href) return null
  return (
    <>
      {' · '}
      <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
        {FINISH_AT_SITE}
      </a>
    </>
  )
}
