import { useState } from 'react'
import { Check, ExternalLink, KeyRound, X } from 'lucide-react'
import type { SecretDef, SecretKind } from '../council/catalog'
import type { HarnessEntry } from '../council/harnesses'
import { secretGroups, type SecretRowView } from '../council/secrets-view'
import type { ConnectStatus } from '../hooks/useOpenRouterConnect'
import type { Held, SubscriptionKind, Subscriptions } from '../hooks/useSecrets'
import type { BridgeControl } from '../hooks/useBridge'
import { BridgeSettings } from './BridgeSettings'
import { ApiKeysSettings } from './ApiKeysSettings'
import { PaidFeatures } from './PaidFeatures'
import type { PaidControl } from '../hooks/usePaidSettings'
import type { ApiKeysControl } from '../hooks/useApiKeys'
import type { Profile } from '../../functions/src/payg'
import { ONEBROWSER_LINE, paygRows } from '../council/payments-view'

export interface SecretsSettingsProps {
  held: Partial<Record<string, Held>>
  harnesses: HarnessEntry[]
  /** Remove one key (id), or every key of the kind. */
  removeSecret: (kind: SecretKind, id?: string) => Promise<void>
  setDefaultSecret?: (kind: SecretKind, id: string) => Promise<void>
  subscriptions?: Subscriptions
  setSubscriptions?: (next: Subscriptions) => Promise<void>
  isAnonymous: boolean
  signIn: () => void
  /** Connect flows by SecretDef.connect (OpenRouter PKCE, Perplexity MCP OAuth); absent where unavailable. */
  connects?: Connects
  bridge?: BridgeControl
  /** bloomwinnow API keys (api/slice1): absent for anonymous users. */
  apiKeys?: ApiKeysControl
  /** §15.30 the account's own switches and limits for paid use; absent while PAID_SELF is off. */
  paid?: PaidControl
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
 * Keys settings: the keys onebrowser shares, then what can be connected here (OpenRouter, Perplexity) and any key stored
 * here before pasting was retired, with what each unlocks, then subscription flags.
 * Everything here belongs to the signed-in account and serves only its own turns.
 */
export function SecretsSettings(props: SecretsSettingsProps) {
  const groups = secretGroups(props.held, props.harnesses)
  return (
    <div data-private data-keep className="flex w-full max-w-2xl flex-col gap-3 text-sm">
      {props.isAnonymous && (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
          <KeyRound size={14} />
          <span>keys are kept per account:</span>
          <button type="button" onClick={props.signIn} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
            sign in with Google
          </button>
        </div>
      )}
      {props.profile ? <PaygFromOnebrowser profile={props.profile} /> : !props.isAnonymous && <KeysLiveInOnebrowser />}
      {groups.filter((g) => g.rows.length > 0).map((g) => (
        <section key={g.title} className="flex flex-col gap-1">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{g.title}</h3>
          {g.rows.map((r) => (
            <SecretRow key={r.def.kind} row={r} {...props} />
          ))}
        </section>
      ))}
      {!props.isAnonymous && props.setSubscriptions && <SubscriptionFlags value={props.subscriptions ?? {}} set={props.setSubscriptions} />}
      <BridgeSettings bridge={props.bridge} signIn={props.signIn} />
      <ApiKeysSettings {...(props.apiKeys ? { apiKeys: props.apiKeys } : {})} signIn={props.signIn} />
      {props.paid && props.apiKeys && <PaidFeatures paid={props.paid} keys={props.apiKeys.keys} />}
    </div>
  )
}

/** For an account with no onebrowser list to show: where a provider's key goes, now that none is pasted here. */
function KeysLiveInOnebrowser() {
  return (
    <div className="text-xs text-muted-foreground">
      Free models need no key, and connecting OpenRouter opens the paid ones. To use another provider's own key or your subscriptions, keep them in{' '}
      <a href="https://github.com/wecankeepit/onebrowser" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
        onebrowser
      </a>{' '}
      on your computer and share them from there.
    </div>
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

function SecretRow({ row, removeSecret, setDefaultSecret, isAnonymous, connects }: { row: SecretRowView } & SecretsSettingsProps) {
  const { def, held, unlocks } = row
  const flow = def.connect ? connects?.[def.connect] : undefined
  const connectStatus = flow?.status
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
            {!flow && held && <span className="text-xs text-muted-foreground">stored here earlier</span>}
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
    </div>
  )
}
