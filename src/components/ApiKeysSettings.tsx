import { useState } from 'react'
import { Code2 } from 'lucide-react'
import {
  ACTING_KINDS,
  ACTING_KIND_LINE,
  ACTING_WARN,
  API_LINE,
  BROWSER_ALONE,
  CEILING_HINT,
  CEILING_LINE,
  KEY_ONCE,
  LABEL_MAX,
  MAX_KEYS,
  actingLimitField,
  actingText,
  ceilingText,
  limitField,
  type ActingKind,
  type HeldKey,
} from '../council/api-keys'
import { ago } from '../council/bridge-view'
import type { ApiKeysControl } from '../hooks/useApiKeys'
import { CopyButton } from './CopyButton'

/**
 * The API keys block: make a bloomwinnow API key (shown once), see the keys held (label, last
 * four characters, when made, daily ceiling, acting), change a key's ceiling or what it may
 * switch on when a seat acts (§15.15), revoke one. The new key lives only in this component's
 * state, so it is gone when the panel closes or the next key is made; it is never stored in the
 * browser.
 * Signed-in accounts only; anonymous ones see the advertised block, as the bridge's.
 */
export function ApiKeysSettings({ apiKeys, signIn }: { apiKeys?: ApiKeysControl; signIn: () => void }) {
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<{ key: string; hint: string; label: string } | null>(null)
  const [revoking, setRevoking] = useState<string | null>(null)
  const [note, setNote] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null)
  /** The key whose ceiling is being changed, the field's text, and the callable's line on a failure. */
  const [editing, setEditing] = useState<{ id: string; text: string; error?: string } | null>(null)
  const [saving, setSaving] = useState(false)
  /** The key whose acting is being changed. */
  const [actingFor, setActingFor] = useState<string | null>(null)
  const now = Date.now()

  const header = (
    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
      <Code2 size={12} /> bloomwinnow API keys
    </h3>
  )
  const blurb = <div className="text-xs text-muted-foreground">{API_LINE}</div>
  if (!apiKeys)
    return (
      <section className="flex flex-col gap-1">
        {header}
        {blurb}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>a key belongs to an account:</span>
          <button type="button" onClick={signIn} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
            sign in with Google
          </button>
        </div>
      </section>
    )

  const full = apiKeys.keys.length >= MAX_KEYS
  const create = async () => {
    if (busy || full) return
    setBusy(true)
    setNote(null)
    setMade(null)
    const r = await apiKeys.create(label)
    setBusy(false)
    if ('error' in r) return setNote({ tone: 'error', text: r.error })
    setMade(r)
    setLabel('')
  }
  const revoke = async (id: string) => {
    setBusy(true)
    setNote(null)
    const err = await apiKeys.revoke(id)
    setBusy(false)
    setRevoking(null)
    setNote(err ? { tone: 'error', text: err } : { tone: 'ok', text: 'revoked: a program that sends it is refused from now on' })
  }
  const field = editing ? limitField(editing.text) : null
  const saveLimit = async () => {
    if (!editing || saving || !field || 'error' in field) return
    setSaving(true)
    setNote(null)
    const err = await apiKeys.setLimit(editing.id, field.limit)
    setSaving(false)
    if (err) return setEditing((e) => (e ? { ...e, error: err } : e))
    setEditing(null)
    setNote({ tone: 'ok', text: `daily ceiling saved: ${ceilingText(field.limit)}` })
  }

  return (
    <section className="flex flex-col gap-1.5">
      {header}
      {blurb}
      <div className="text-xs text-muted-foreground">{CEILING_LINE}</div>
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void create()}
          maxLength={LABEL_MAX}
          placeholder="label (optional), e.g. notes app"
          aria-label="API key label"
          autoComplete="off"
          spellCheck={false}
          className="w-56 min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs outline-none focus:border-foreground"
        />
        <button
          type="button"
          disabled={busy || full}
          onClick={() => void create()}
          title={full ? `an account holds at most ${MAX_KEYS} API keys; revoke one first` : undefined}
          className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
        >
          {busy && !revoking ? 'making…' : 'create key'}
        </button>
      </div>
      {made && (
        <div className="flex flex-col gap-1 rounded-md border border-amber-500/50 px-2 py-1.5 text-xs" role="status">
          <span>
            new key{made.label ? ` · ${made.label}` : ''}: {KEY_ONCE}
          </span>
          <span className="flex min-w-0 items-center gap-1">
            <code className="min-w-0 flex-1 overflow-x-auto rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap select-all">{made.key}</code>
            <CopyButton text={made.key} label="API key" />
          </span>
          <button type="button" onClick={() => setMade(null)} className="self-start text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
            done, hide it
          </button>
        </div>
      )}
      {apiKeys.keys.length === 0 ? (
        <div className="text-xs text-muted-foreground">no API keys yet</div>
      ) : (
        <ul className="flex flex-col gap-1 text-xs">
          {apiKeys.keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 truncate">{k.label || <span className="text-muted-foreground">unlabelled</span>}</span>
              <span className="font-mono text-muted-foreground">{k.hint}</span>
              {k.createdAt != null && (
                <span className="text-muted-foreground" title={new Date(k.createdAt).toLocaleString()}>
                  made {ago(k.createdAt, now)}
                </span>
              )}
              {editing?.id !== k.id && (
                <span className="flex items-center gap-1.5">
                  <span>{ceilingText(k.dailyLimit)}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setRevoking(null)
                      setActingFor(null)
                      setEditing({ id: k.id, text: String(k.dailyLimit) })
                    }}
                    aria-label={`change the daily ceiling of ${k.label || 'the unlabelled key'} ${k.hint}`}
                    className="rounded-md border border-border px-2 py-0.5 text-muted-foreground hover:bg-muted"
                  >
                    change…
                  </button>
                </span>
              )}
              {revoking === k.id ? (
                <span className="flex flex-wrap items-center gap-1.5">
                  revoke: programs using it are refused at once.
                  <button type="button" disabled={busy} onClick={() => void revoke(k.id)} className="rounded-md border border-red-500/50 px-2 py-0.5 text-red-500 hover:bg-muted">
                    {busy ? 'revoking…' : 'revoke'}
                  </button>
                  <button type="button" disabled={busy} onClick={() => setRevoking(null)} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
                    keep
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setEditing(null)
                    setActingFor(null)
                    setRevoking(k.id)
                  }}
                  className="rounded-md border border-border px-2 py-0.5 text-muted-foreground hover:bg-muted">
                  revoke…
                </button>
              )}
              {editing?.id === k.id && (
                <span className="flex basis-full flex-col gap-1 rounded-md border border-border px-2 py-1.5">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <label className="flex items-center gap-1.5">
                      daily ceiling
                      <input
                        value={editing.text}
                        onChange={(e) => setEditing({ id: k.id, text: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveLimit()
                          if (e.key === 'Escape') setEditing(null)
                        }}
                        autoFocus
                        inputMode="numeric"
                        maxLength={6}
                        aria-invalid={!!field && 'error' in field}
                        autoComplete="off"
                        spellCheck={false}
                        className="w-20 rounded-md border border-border bg-background px-2 py-0.5 text-xs tabular-nums outline-none focus:border-foreground aria-[invalid=true]:border-red-500/60"
                      />
                      runs a day
                    </label>
                    <button
                      type="button"
                      disabled={saving || !field || 'error' in field}
                      onClick={() => void saveLimit()}
                      className="rounded-md border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40"
                    >
                      {saving ? 'saving…' : 'save'}
                    </button>
                    <button type="button" disabled={saving} onClick={() => setEditing(null)} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
                      cancel
                    </button>
                  </span>
                  {field && 'error' in field ? (
                    <span className="text-red-500">{field.error}</span>
                  ) : editing.error ? (
                    <span className="text-red-500" role="alert">
                      {editing.error}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{CEILING_HINT}</span>
                  )}
                </span>
              )}
              <ActingRow
                k={k}
                state={apiKeys.acting}
                open={actingFor === k.id}
                onOpen={() => {
                  setEditing(null)
                  setRevoking(null)
                  setActingFor(k.id)
                }}
                onClose={() => setActingFor(null)}
                save={(kinds, limit) => apiKeys.setActing(k.id, kinds, limit)}
                onSaved={(text) => {
                  setActingFor(null)
                  setNote({ tone: 'ok', text })
                }}
              />
            </li>
          ))}
        </ul>
      )}
      {full && <div className="text-xs text-muted-foreground">{`an account holds at most ${MAX_KEYS} API keys; revoke one to make another`}</div>}
      {note && <div className={`text-xs ${note.tone === 'error' ? 'text-red-500' : 'text-emerald-500'}`}>{note.text}</div>}
    </section>
  )
}

/**
 * A key's acting (§15.15): "acting: off" (or its kinds and turns a day) with "change…"; while
 * acting through the API is switched off or setApiKeyActing is missing, the row says so and the
 * editor does not open. The editor: a checkbox for each kind with its line, the acting turns a
 * day (1 to 100), the warning, save and cancel as the ceiling's.
 */
function ActingRow({
  k,
  state,
  open,
  onOpen,
  onClose,
  save,
  onSaved,
}: {
  k: HeldKey
  state: ApiKeysControl['acting']
  open: boolean
  onOpen: () => void
  onClose: () => void
  save: (kinds: ActingKind[], limit: number) => Promise<string | null>
  onSaved: (text: string) => void
}) {
  const [kinds, setKinds] = useState<ActingKind[]>(k.acting)
  const [text, setText] = useState(String(k.actingLimit))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const off = typeof state === 'object' ? state.off : null
  if (!open || off)
    return (
      <span className="flex basis-full flex-wrap items-center gap-1.5">
        <span>{actingText(k)}</span>
        {off ? (
          <span className="text-muted-foreground">· {off}</span>
        ) : (
          <button
            type="button"
            disabled={state === 'checking'}
            onClick={() => {
              setKinds(k.acting)
              setText(String(k.actingLimit))
              setError(null)
              onOpen()
            }}
            title={state === 'checking' ? 'checking whether acting through the API is switched on' : undefined}
            aria-label={`change what ${k.label || 'the unlabelled key'} ${k.hint} may switch on when a seat acts`}
            className="rounded-md border border-border px-2 py-0.5 text-muted-foreground hover:bg-muted disabled:opacity-40"
          >
            change…
          </button>
        )}
      </span>
    )
  const field = actingLimitField(text)
  const bad = 'error' in field
  const go = async () => {
    if (saving || bad) return
    setSaving(true)
    setError(null)
    const err = await save(kinds, field.limit)
    setSaving(false)
    if (err) return setError(err)
    onSaved(`saved: ${actingText({ acting: kinds, actingLimit: field.limit })}`)
  }
  const toggle = (kind: ActingKind, on: boolean) => setKinds((ks) => ACTING_KINDS.filter((x) => (x === kind ? on : ks.includes(x))))
  return (
    <span
      className="flex basis-full flex-col gap-1 rounded-md border border-border px-2 py-1.5"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose()
      }}
    >
      <span className="font-medium">acting: what a seat started with this key may switch on</span>
      {ACTING_KINDS.map((kind) => (
        <label key={kind} className="flex items-start gap-1.5">
          <input type="checkbox" checked={kinds.includes(kind)} onChange={(e) => toggle(kind, e.target.checked)} className="mt-0.5" />
          <span className="flex flex-col">
            <span>{kind}</span>
            <span className="text-muted-foreground">{ACTING_KIND_LINE[kind]}</span>
            {kind === 'browser' && kinds.length === 1 && kinds[0] === 'browser' && <span className="text-amber-600 dark:text-amber-400">{BROWSER_ALONE}</span>}
          </span>
        </label>
      ))}
      <span className="flex flex-wrap items-center gap-1.5">
        <label className="flex items-center gap-1.5">
          acting turns
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void go()
            }}
            inputMode="numeric"
            maxLength={4}
            aria-invalid={bad}
            autoComplete="off"
            spellCheck={false}
            className="w-16 rounded-md border border-border bg-background px-2 py-0.5 text-xs tabular-nums outline-none focus:border-foreground aria-[invalid=true]:border-red-500/60"
          />
          a day
        </label>
        <button type="button" disabled={saving || bad} onClick={() => void go()} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted disabled:opacity-40">
          {saving ? 'saving…' : 'save'}
        </button>
        <button type="button" disabled={saving} onClick={onClose} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
          cancel
        </button>
      </span>
      {kinds.length > 0 && <span className="text-amber-600 dark:text-amber-400">{ACTING_WARN}</span>}
      {bad ? (
        <span className="text-red-500">{field.error}</span>
      ) : error ? (
        <span className="text-red-500" role="alert">
          {error}
        </span>
      ) : null}
    </span>
  )
}
