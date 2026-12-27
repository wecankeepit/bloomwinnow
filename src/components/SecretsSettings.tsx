import { useState } from 'react'
import { Check, ExternalLink, KeyRound, X } from 'lucide-react'
import type { SecretDef, SecretKind } from '../council/catalog'
import type { HarnessEntry } from '../council/harnesses'
import { secretGroups, type SecretRowView } from '../council/secrets-view'
import type { ConnectStatus } from '../hooks/useOpenRouterConnect'
import type { Held, PasteLine, SubscriptionKind, Subscriptions } from '../hooks/useSecrets'
import type { BridgeControl } from '../hooks/useBridge'
import { BridgeSettings } from './BridgeSettings'
import { ApiKeysSettings } from './ApiKeysSettings'
import type { ApiKeysControl } from '../hooks/useApiKeys'
import type { Profile } from '../../functions/src/payg'
import { ONEBROWSER_LINE, paygRows } from '../council/payments-view'

export interface SecretsSettingsProps {
  held: Partial<Record<string, Held>>
  harnesses: HarnessEntry[]
  addSecret: (kind: SecretKind, value: string, label?: string) => Promise<string | null>
  /** Remove one key (id), or every key of the kind. */
  removeSecret: (kind: SecretKind, id?: string) => Promise<void>
  setDefaultSecret?: (kind: SecretKind, id: string) => Promise<void>
  pasteSecrets?: (text: string) => Promise<{ report: PasteLine[] } | { error: string }>
  subscriptions?: Subscriptions
  setSubscriptions?: (next: Subscriptions) => Promise<void>
  isAnonymous: boolean
  signIn: () => void
  /** Connect flows by SecretDef.connect (OpenRouter PKCE, Perplexity MCP OAuth); absent where unavailable. */
  connects?: Connects
  bridge?: BridgeControl
  /** bloomwinnow API keys (api/slice1): absent for anonymous users. */
  apiKeys?: ApiKeysControl
  /** §16 B2: the onebrowser payments profile, present only while PAYMENTS_PROFILE is on and one is read. */
  profile?: Profile
}

/** A Connect button's action and where its round trip stands, keyed by SecretDef.connect. */
export type Connects = Partial<Record<NonNullable<SecretDef['connect']>, { connect: () => void; status: ConnectStatus }>>

/** How many unlocks a row names before "+N more". */
const SHOWN = 3

const SUBSCRIPTIONS: { kind: SubscriptionKind; label: string }[] = [
  { kind: 'google', label: 'Google (Gemini)' },
  { kind: 'openai', label: 'OpenAI (ChatGPT)' },
  { kind: 'anthropic', label: 'Anthropic (Claude)' },
  { kind: 'nous', label: 'Nous' },
  { kind: 'opencode', label: 'OpenCode' },
]

/**
 * Keys settings: paste-all, then every secret by group (API keys, search, plan keys,
 * sign-ins) with what it costs, what it unlocks and the keys held, then subscription flags.
 * Everything here belongs to the signed-in account and serves only its own turns.
 */
export function SecretsSettings(props: SecretsSettingsProps) {
  const groups = secretGroups(props.held, props.harnesses)
  return (
    <div data-private data-keep className="flex w-full max-w-2xl flex-col gap-3 text-sm">
      {props.isAnonymous ? (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <KeyRound size={14} />
          <span>keys are kept per account:</span>
          <button type="button" onClick={props.signIn} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
            sign in with Google
          </button>
        </div>
      ) : (
        props.pasteSecrets && <PasteAll paste={props.pasteSecrets} />
      )}
      {props.profile && <PaygFromOnebrowser profile={props.profile} />}
      {groups.map((g) => (
        <section key={g.title} className="flex flex-col gap-1">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.title}</h3>
          {g.rows.length === 0 && <div className="text-xs text-muted-foreground">{g.empty}</div>}
          {g.rows.map((r) => (
            <SecretRow key={r.def.kind} row={r} {...props} />
          ))}
        </section>
      ))}
      {!props.isAnonymous && props.setSubscriptions && <SubscriptionFlags value={props.subscriptions ?? {}} set={props.setSubscriptions} />}
      <BridgeSettings bridge={props.bridge} signIn={props.signIn} />
      <ApiKeysSettings {...(props.apiKeys ? { apiKeys: props.apiKeys } : {})} signIn={props.signIn} />
    </div>
  )
}

/** Paste a whole block of labels and keys; the server parses, verifies and reports per key. */
function PasteAll({ paste }: { paste: NonNullable<SecretsSettingsProps['pasteSecrets']> }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<PasteLine[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (busy || !text.trim()) return
    setBusy(true)
    setError(null)
    const r = await paste(text)
    setBusy(false)
    if ('error' in r) return setError(r.error)
    setReport(r.report)
    // The keys are stored or rejected server-side; nothing stays in the box.
    setText('')
  }
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Paste all</h3>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={4}
        spellCheck={false}
        autoComplete="off"
        placeholder={'one or many: "OpenAI sk-…", "Google  Tier3 prepay AIza…  Tier1 prepay AIza…", a SUBSCRIPTIONS line…'}
        className="w-full rounded-md border border-border bg-background px-2 py-1 font-mono text-xs outline-none focus:border-foreground"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void submit()} disabled={busy || !text.trim()} className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50">
          {busy ? 'verifying…' : 'verify and store'}
        </button>
        <span className="text-xs text-muted-foreground">read and checked on the server; only labels and last-4 come back</span>
      </div>
      {error && <div className="text-xs text-red-500">{error}</div>}
      {report && (
        <ul className="flex flex-col gap-0.5 text-xs" aria-label="paste report">
          {report.length === 0 && <li className="text-muted-foreground">nothing found to store</li>}
          {report.map((r, i) => (
            <li key={i} className="flex flex-wrap gap-x-2">
              <span className="w-12 text-muted-foreground">line {r.line}</span>
              <span className={r.status === 'stored' ? 'text-emerald-600 dark:text-emerald-400' : r.status === 'failed' ? 'text-red-500' : 'text-muted-foreground'}>{r.status}</span>
              <span className="font-mono">{r.label}</span>
              {r.last4 && <span className="font-mono text-muted-foreground">{r.last4}</span>}
              {r.reason && <span className="text-muted-foreground">· {r.reason}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/**
 * §16 B2: the pay-per-use keys onebrowser lists for this account, read-only (label, provider,
 * shared, usable, cap, today's spend), and where to manage them. No key, no part of one, is here.
 */
function PaygFromOnebrowser({ profile }: { profile: Profile }) {
  const rows = paygRows(profile)
  return (
    <section className="flex flex-col gap-1" aria-label="pay-per-use keys from onebrowser">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Pay-per-use from onebrowser</h3>
      <div className="text-xs text-muted-foreground">{ONEBROWSER_LINE}</div>
      {rows.length === 0 && <div className="text-xs text-muted-foreground">onebrowser lists no pay-per-use keys</div>}
      <ul className="flex flex-col gap-0.5 text-xs">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap gap-x-2">
            <span className={r.used ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}>{r.used ? 'used' : 'not used'}</span>
            <span className="font-medium">{r.label}</span>
            <span className="font-mono text-muted-foreground">{r.provider}</span>
            <span className="text-muted-foreground">{r.shared ? 'shared' : 'not shared'}</span>
            <span className="text-muted-foreground">{r.usable ? 'usable' : 'not usable'}</span>
            <span className="text-muted-foreground">cap {r.cap}</span>
            {r.spentToday && <span className="text-muted-foreground">· {r.spentToday}</span>}
            {r.why && <span className="text-muted-foreground">· {r.why}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Consumer plans the account holds; recorded for the bridge, used by nothing yet. */
function SubscriptionFlags({ value, set }: { value: Subscriptions; set: (next: Subscriptions) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Subscriptions</h3>
      <div className="text-xs text-muted-foreground">used by your bloomwinnow bridge (coming)</div>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {SUBSCRIPTIONS.map((s) => (
          <label key={s.kind} className="flex items-center gap-1.5 text-xs">
            <input
              type="checkbox"
              checked={!!value[s.kind]}
              disabled={busy}
              onChange={(e) => {
                const next: Subscriptions = { ...value }
                if (e.target.checked) next[s.kind] = true
                else delete next[s.kind]
                setBusy(true)
                void set(next).finally(() => setBusy(false))
              }}
            />
            {s.label}
          </label>
        ))}
      </div>
    </section>
  )
}

function SecretRow({ row, addSecret, removeSecret, setDefaultSecret, isAnonymous, connects }: { row: SecretRowView } & SecretsSettingsProps) {
  const { def, held, unlocks } = row
  const flow = def.connect ? connects?.[def.connect] : undefined
  const connectStatus = flow?.status
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const named = unlocks.slice(0, SHOWN).map((u) => (u.live ? u.name : `${u.name} (soon)`))
  const more = unlocks.length - named.length
  // Docs written before multiple keys carry only the default's hint.
  const keys = held ? (held.keys ?? [{ id: '', label: '', hint: held.hint, isDefault: true }]) : []
  const act = (f: () => Promise<void>) => {
    setBusy(true)
    void f().finally(() => setBusy(false))
  }
  return (
    <div className="rounded-md border border-border px-2 py-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-medium">{def.label}</span>
        <a href={def.docs} target="_blank" rel="noreferrer" aria-label={`get a ${def.label}`} className="text-muted-foreground hover:text-foreground">
          <ExternalLink size={12} />
        </a>
        <span className="text-xs text-muted-foreground">{def.freeNote}</span>
        {!isAnonymous && (
          <span className="ml-auto flex items-center gap-1.5">
            {flow && (
              <button type="button" onClick={flow.connect} className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted">
                {held ? 'reconnect' : 'connect'}
              </button>
            )}
            {def.verify && (
              <button type="button" onClick={() => setAdding((a) => !a)} className="rounded-md border border-border px-2 py-0.5 text-xs hover:bg-muted">
                {adding ? 'cancel' : held ? 'add another' : 'paste key'}
              </button>
            )}
            {!def.verify && !flow && <span className="text-xs text-muted-foreground">coming</span>}
          </span>
        )}
      </div>
      {keys.length > 0 && (
        <ul className="mt-1 flex flex-col gap-0.5" aria-label={`${def.label} keys`}>
          {keys.map((k) => (
            <li key={k.id || 'only'} className="flex flex-wrap items-center gap-x-2 text-xs">
              <Check size={12} className="text-emerald-600 dark:text-emerald-400" />
              <span>{k.label || 'key'}</span>
              <span className="font-mono text-muted-foreground">{k.hint}</span>
              {keys.length > 1 &&
                (k.isDefault ? (
                  <span className="rounded bg-muted px-1 text-[10px] uppercase">default</span>
                ) : (
                  setDefaultSecret &&
                  k.id && (
                    <button type="button" disabled={busy} onClick={() => act(() => setDefaultSecret(def.kind, k.id))} className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50">
                      make default
                    </button>
                  )
                ))}
              <button
                type="button"
                disabled={busy}
                onClick={() => act(() => removeSecret(def.kind, k.id || undefined))}
                aria-label={`remove ${def.label}${k.label ? ` ${k.label}` : ''}`}
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {connectStatus && connectStatus.state !== 'idle' && (
        <div className={`mt-0.5 text-xs ${connectStatus.state === 'error' ? 'text-red-500' : 'text-muted-foreground'}`}>
          {connectStatus.state === 'connecting' ? `connecting ${def.vendor}…` : connectStatus.state === 'done' ? 'connected' : connectStatus.message}
        </div>
      )}
      {unlocks.length > 0 && (
        <div className="mt-0.5 text-xs text-muted-foreground" title={unlocks.map((u) => `${u.name}${u.live ? '' : ' (soon)'}`).join('\n')}>
          unlocks {named.join(', ')}
          {more > 0 && ` +${more} more`}
        </div>
      )}
      {adding && (
        <AddKey
          def={def}
          onAdd={async (value, label) => {
            const err = await addSecret(def.kind, value, label)
            if (!err) setAdding(false)
            return err
          }}
        />
      )}
    </div>
  )
}

/** One key with an optional label ("Tier3 prepay"), verified server-side before it is kept. */
function AddKey({ def, onAdd }: { def: SecretDef; onAdd: (value: string, label: string) => Promise<string | null> }) {
  const [value, setValue] = useState('')
  const [label, setLabel] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy || !value.trim()) return
    setBusy(true)
    const err = await onAdd(value.trim(), label.trim())
    setBusy(false)
    setError(err)
    if (!err) setValue('')
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <KeyRound size={14} className="shrink-0 text-muted-foreground" />
      <input
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="label (optional)"
        className="w-36 rounded-md border border-border bg-background px-2 py-1 outline-none focus:border-foreground"
      />
      <input
        type="password"
        value={value}
        onChange={(e) => { setValue(e.target.value); setError(null) }}
        onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
        placeholder={`paste your ${def.label}`}
        className={`min-w-0 flex-1 rounded-md border bg-background px-2 py-1 outline-none focus:border-foreground ${error ? 'border-red-500' : 'border-border'}`}
      />
      <button type="button" onClick={() => void submit()} disabled={busy} className="rounded-md border border-border px-2 py-1 hover:bg-muted disabled:opacity-50">
        {busy ? 'verifying…' : 'verify'}
      </button>
      {error && <span className="basis-full text-xs text-red-500">{error}</span>}
    </div>
  )
}
