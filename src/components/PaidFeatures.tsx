import { useState } from 'react'
import { CircleDollarSign } from 'lucide-react'
import type { HeldKey } from '../council/api-keys'
import { KIND_NAME, LIMIT_ROWS, PAID_LINE, accountText, limitText, mayTurnOn, usedText, type LimitRow } from '../council/paid-features'
import { PAID_KINDS, type PaidKind, type PaidSettings } from '../../functions/src/paidself'
import type { PaidControl } from '../hooks/usePaidSettings'

/** §15.30 the person's own limits and switches for paid voices, videos and decisions. Shown only while PAID_SELF is on, to a signed-in account. */
export function PaidFeatures({ paid, keys }: { paid: PaidControl; keys: HeldKey[] }) {
  const s = paid.settings
  return (
    <section className="flex flex-col gap-2 text-xs" aria-label="paid features">
      <h3 className="flex items-center gap-1.5 font-medium tracking-wide text-muted-foreground uppercase">
        <CircleDollarSign size={12} /> Paid features
      </h3>
      <div className="text-muted-foreground">{PAID_LINE}</div>
      {!s && paid.error && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <span className="text-red-500">{paid.error}</span>
          <button type="button" onClick={paid.reload} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
            try again
          </button>
        </div>
      )}
      {!s && !paid.error && <div className="text-muted-foreground">reading…</div>}
      {s && LIMIT_ROWS.map((r) => <Limit key={r.name} row={r} s={s} paid={paid} />)}
      {s && <Keys s={s} paid={paid} keys={keys} />}
    </section>
  )
}

function Limit({ row, s, paid }: { row: LimitRow; s: PaidSettings; paid: PaidControl }) {
  const now = s.limits[row.name]
  const [text, setText] = useState(now === null ? '' : String(now))
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null)
  const v = limitText(text, row.name)
  const same = 'usd' in v && v.usd === now
  const save = async () => {
    if (busy || !('usd' in v) || same) return
    setBusy(true)
    const err = await paid.change({ limit: { name: row.name, usd: v.usd } })
    setBusy(false)
    setNote(err ? { bad: true, text: err } : { bad: false, text: 'saved' })
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-border px-2.5 py-2">
      <div>
        <span className="font-medium">{row.title}.</span> <span className="text-muted-foreground">{row.what}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <label className="flex items-center gap-1.5">
          at most $
          <input
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setNote(null)
            }}
            onKeyDown={(e) => e.key === 'Enter' && void save()}
            inputMode="decimal"
            maxLength={7}
            aria-label={`monthly limit for ${row.title.toLowerCase()}, in dollars`}
            aria-invalid={text !== '' && 'error' in v}
            autoComplete="off"
            className="w-16 rounded-md border border-border bg-background px-2 py-1 tabular-nums outline-none focus:border-foreground aria-[invalid=true]:border-red-500/60"
          />
          a month
        </label>
        <button type="button" disabled={busy || !('usd' in v) || same} onClick={() => void save()} className="rounded-md border border-border px-2 py-1 hover:bg-muted disabled:opacity-40">
          {busy ? 'saving…' : 'save'}
        </button>
        {text !== '' && 'error' in v ? <span className="text-red-500">{v.error}</span> : note && <span role="status" className={note.bad ? 'text-red-500' : 'text-muted-foreground'}>{note.text}</span>}
      </div>
      <div>{usedText(s, row.name)}</div>
      <ul className="flex flex-col gap-0.5">
        {row.kinds.map((k) => {
          const a = accountText(s, k)
          return (
            <li key={k} className="text-muted-foreground">
              <span className="text-foreground">{KIND_NAME[k]}</span>: {a.text}
            </li>
          )
        })}
      </ul>
      <div className="text-muted-foreground">{row.caution}</div>
    </div>
  )
}

function Keys({ s, paid, keys }: { s: PaidSettings; paid: PaidControl; keys: HeldKey[] }) {
  const [busy, setBusy] = useState<{ id: string; kind: PaidKind; on: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!keys.length) return <div className="text-muted-foreground">Make an API key above first: these are switched on key by key.</div>
  const flip = async (id: string, kind: PaidKind, on: boolean) => {
    setBusy({ id, kind, on })
    setError(await paid.change({ key: { id, kind, on } }))
    setBusy(null)
  }
  const waiting = PAID_KINDS.filter((k) => !mayTurnOn(s, k))
  return (
    <div className="flex flex-col gap-1.5">
      <div className="font-medium">Which keys may use them</div>
      <ul className="flex flex-col gap-1.5">
        {keys.map((k) => {
          const name = `${k.label || 'unlabelled'} ${k.hint}`
          return (
            <li key={k.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 basis-full truncate sm:basis-40">
                {k.label || <span className="text-muted-foreground">unlabelled</span>} <span className="font-mono text-muted-foreground">{k.hint}</span>
              </span>
              {PAID_KINDS.map((kind) => {
                // While a change is being saved the box shows what was asked for; a refusal puts it back.
                const on = busy?.id === k.id && busy.kind === kind ? busy.on : s.keys[k.id]?.[kind] === true
                return (
                  <label key={kind} className="flex items-center gap-1.5 py-1 has-disabled:opacity-50">
                    <input type="checkbox" checked={on} disabled={busy !== null || (!on && !mayTurnOn(s, kind))} onChange={(e) => void flip(k.id, kind, e.target.checked)} aria-label={`${KIND_NAME[kind]} for ${name}`} />
                    {KIND_NAME[kind]}
                  </label>
                )
              })}
            </li>
          )
        })}
      </ul>
      {waiting.length > 0 && <div className="text-muted-foreground">Set a limit above to switch on {waiting.map((k) => KIND_NAME[k]).join(', ')}.</div>}
      {error && (
        <div className="text-red-500" role="alert">
          {error}
        </div>
      )}
    </div>
  )
}
