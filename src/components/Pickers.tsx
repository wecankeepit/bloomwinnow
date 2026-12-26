import { useState } from 'react'
import { KeyRound } from 'lucide-react'
import { Combobox, type Option } from './Combobox'
import { Popover } from './Popover'
import { SECRET_LABEL, canonicalRootId, findRoot, findRoute, findSecret, freeSources, type SecretKind } from '../council/catalog'
import type { Connects } from './SecretsSettings'
import { loadProviderModels } from '../hooks/useProviderModels'
import { HARNESS_GROUPS, currentRow, harnessRows, secretaryRows, type HarnessEntry } from '../council/harnesses'
import { inEea } from '../hooks/useConversation'
import type { Grounding } from '../council/grounding'
import { answersOnlyModel, mediaOut, mediaSections } from '../council/artifacts'
import { AA_ATTRIBUTION, CATEGORY_LABEL, ROOT_HOST, chatWire, isMediaModel, isMediaRoot, mediaPicks, mediaRootOf, scoreText, unitPriceText } from '../council/media'
import { capacity, capacityText, expandedPath, liveFlag, rankFreeAnywhere, rankSecretary, rankTested, rankUntested, reliability, pickerPool, shownModel, searchBlocked, type Evaluation, type Peer, type Secrets, type Stop } from '../council/council'
import type { ModelEntry } from '../council/catalog'
import { kindsText, surrogateCandidates } from '../council/surrogate'
import { BRIDGE_TIME, NO_PICTURES, NOT_RANKED, RESEARCH_TOOL_HINT, isProgramMode, isProgramRoot, modeImages, modeOf, programToolHint, researchTools, toolChoices, toolShown, toolsInEffect, toolsToggled, type BridgeFields, type Thinking, type TurnShape } from '../council/bridge'

/** What both pickers need from the council and the account. */
export interface PickerDeps {
  catalog: ModelEntry[]
  /** The harness registry (system/harnesses); empty until published. */
  harnesses: HarnessEntry[]
  stop: Stop
  secrets: Secrets
  /** `model`: set this model too (a model-api registry entry). */
  setHarness: (id: string, rootId: string, routeId: string, model?: string) => void
  setModel: (id: string, model: string | undefined) => void
  /** A bridge seat's own effort, overriding the turn's thinking level (undefined clears it). */
  setEffort?: (id: string, effort: string | undefined) => void
  /** §14.7: set a bridge seat's tools (labels verbatim; [] for none). */
  setTools?: (id: string, tools: string[]) => void
  /** §14.11b set a program seat's permission level (undefined: the program's default, nothing sent). */
  setPermissions?: (id: string, permissions: string | undefined) => void
  /** §14.7d this turn as the seats' answer line reads it (a first prompt, an attachment); absent: a first prompt with none. */
  turn?: TurnShape
  /** The council's thinking level for the next turn (absent: each harness's own), for the full view's line. */
  thinking?: Thinking
  /** Resolves to an error message, or null on success. */
  addSecret: (kind: SecretKind, value: string) => Promise<string | null>
  /** Adding secrets needs a Google account; anonymous users are offered sign-in instead. */
  isAnonymous: boolean
  signIn: () => void
  /** Connect flows (OpenRouter PKCE, Perplexity MCP OAuth), offered for the key a pick needs. */
  connects?: Connects
  /** Subscription flags (users/{uid}.subscriptions), for the bridge approach. */
  subscriptions?: Partial<Record<string, true>>
  /** Why a provider's model list could not load, by provider id. */
  providerErrors?: Record<string, string>
  /** The prompt's web grounding (B panel): "always searches" models are grayed while it is off. */
  grounding?: Grounding
}

interface Base {
  anchor: HTMLElement
  peer: Peer
  deps: PickerDeps
  onClose: () => void
}

/**
 * Left caret: pick the harness line. Built-in chat roots first, then the registry
 * (docs/harness-registry.md §2). Stays open when the pick needs a key.
 */
export function HarnessPicker({ anchor, peer, evaluation, deps, onClose }: Base & { evaluation: Evaluation }) {
  const all = harnessRows(deps.harnesses, deps.secrets, deps.catalog, { eea: inEea(), subscriptions: deps.subscriptions })
  // startTurn refuses a bridge seat as secretary: its bridge rows are listed gray with that reason.
  const rows = peer.role === 'secretary' ? secretaryRows(all) : all
  const current = currentRow(rows, peer)
  const onSeat = (t?: { rootId: string; routeId: string }) => !!t && canonicalRootId(peer.root) === t.rootId && peer.route === t.routeId
  const options: Option[] = rows.map((r) => ({
    id: r.id,
    label: r.label,
    hint: r.hint,
    locked: r.locked,
    disabled: r.disabled,
    href: r.docs,
    group: HARNESS_GROUPS[r.group],
    ...(r.approaches
      ? { actions: r.approaches.map((a, i) => ({ id: String(i), label: a.label, lit: a.lit && !!a.target, title: a.why ?? a.label, active: onSeat(a.target) })) }
      : {}),
  }))
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <Combobox
        autoFocus
        options={options}
        value={current?.id}
        placeholder="harness \ host"
        onPick={(id) => {
          const r = rows.find((x) => x.id === id)
          if (!r?.target || r.disabled) return
          deps.setHarness(peer.id, r.target.rootId, r.target.routeId, r.target.model)
          if (!r.locked) onClose()
        }}
        onAction={(id, i) => {
          const a = rows.find((x) => x.id === id)?.approaches?.[Number(i)]
          if (!a?.target || !a.lit) return
          deps.setHarness(peer.id, a.target.rootId, a.target.routeId)
          onClose()
        }}
      />
      <div className="mt-2 break-all font-mono text-xs text-muted-foreground">{expandedPath(peer)}</div>
      {evaluation.missing.length > 0 &&
        (deps.isAnonymous ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <KeyRound size={14} className="text-muted-foreground" />
            <span className="text-muted-foreground">needs your {SECRET_LABEL[evaluation.missing[0]!]}</span>
            <button type="button" onClick={deps.signIn} className="rounded-md border border-border px-2 py-1 hover:bg-muted">
              sign in with Google to add it
            </button>
          </div>
        ) : (
          <>
            <ConnectOrPaste kind={evaluation.missing[0]!} deps={deps} />
          </>
        ))}
    </Popover>
  )
}

const fmtUsage = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${Math.round(n / 1e6)}M` : `${Math.round(n / 1e3)}K`)

/** One line of stats under a model id. */
export function modelHint(x: ModelEntry, needTools = false, strict = false): string {
  const bits: string[] = []
  if (needTools && x.tools) bits.push('tools')
  if (x.alive === false) bits.push('down')
  if (x.router) bits.push('router')
  if (x.coupling === 'search') bits.push('always searches')
  if (x.variant) bits.push(x.variant === 'batch' ? 'batch, hours' : x.variant)
  // §13: what the model outputs beyond text, whether it can grade, and what it can see as a judge.
  const media = mediaOut(x)
  if (media.length) bits.push(`${media.join('+')} out`)
  if (answersOnlyModel(x)) bits.push('answers only')
  if (x.in?.length) bits.push(`sees ${x.in.join('+')}`)
  if (x.iq != null) bits.push(`iq ${x.iq}`)
  // Media models are not untested text models: AA's media scores arrive with the media catalog (§13.6).
  else if (!x.router && !x.variant && !media.length) bits.push('untested')
  const tps = x.speed ?? x.measuredSpeed
  if (tps) bits.push(`${Math.round(tps)} tok/s`)
  bits.push(x.free ? 'free' : `$${x.price < 1 ? x.price.toFixed(2) : x.price.toFixed(x.price < 10 ? 1 : 0)}/M`)
  if (x.usage) bits.push(`${fmtUsage(x.usage)} tok/wk`)
  if (!x.tools) bits.push('no tools')
  const flag = liveFlag(x, strict)
  if (flag) bits.push(flag)
  if (x.live && x.live.refusals >= 2) bits.push('refuses')
  return bits.join(' · ')
}

/** @free hint (§10.2): AA index, admitted free sources, and whether any source trains on prompts. */
export function anywhereHint(x: ModelEntry, needTools: boolean): string {
  const srcs = freeSources(x)
  const bits: string[] = []
  if (x.alive === false) bits.push('down')
  bits.push(x.iq != null ? `iq ${x.iq}` : 'unscored')
  bits.push(`${srcs.length} ${srcs.length === 1 ? 'source' : 'sources'}`)
  if (srcs.some((s) => s.trains)) bits.push('trains')
  if (needTools && !x.tools && !srcs.some((s) => s.tools)) bits.push('no tools')
  return bits.join(' · ')
}

/** §14.7 (856af31): whether a picture made by this mode's image tool comes back (from either chat, §14.7c). */
const pictureHint = (images: ('temporary' | 'ordinary')[]) => (images.length ? 'its pictures come back with its answer as files' : NO_PICTURES)

/**
 * §14.7: a bridge seat's tools, as switches, off by default. Only search and the tools that make
 * something can be switched on; the rest are shown gray with why. §14.11b a program seat's are
 * all switchable, an `mcp:<name>` one shown as "MCP server <name>".
 */
export function ToolsPicker({ anchor, peer, deps, onClose }: Base) {
  const mode = modeOf(peer.root, peer.route)
  const choices = toolChoices(mode)
  const on = new Set(toolsInEffect(mode, peer.tools))
  const research = researchTools(mode)
  // §14.11b a program's tools: every one may be switched on; each says what it is.
  const program = isProgramMode(mode)
  // §14.10: the research tool alone; any other switched on drops it (useCouncil drops acting).
  const toggle = (label: string) => deps.setTools?.(peer.id, toolsToggled(mode, peer.tools, label))
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <div className="mb-1 text-xs text-muted-foreground">
        the {isProgramRoot(peer.root) ? 'program' : 'site'}'s tools for this seat's answer, and its synthesis if it wins; off unless switched on; grading never uses them
      </div>
      <ul className="flex flex-col gap-0.5 text-sm">
        {choices.map((c) => (
          <li key={c.label}>
            <label className={`flex items-start gap-2 rounded px-1 py-0.5 ${c.why ? 'text-muted-foreground' : 'cursor-pointer hover:bg-muted'}`} title={c.why}>
              <input type="checkbox" className="mt-1" disabled={!!c.why} checked={!c.why && on.has(c.label)} onChange={() => toggle(c.label)} />
              <span className="flex flex-col">
                <span title={toolShown(c.label) !== c.label ? c.label : undefined}>{toolShown(c.label)}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{[c.does ?? '', c.why ?? (program ? programToolHint(c) : research.includes(c.label) ? RESEARCH_TOOL_HINT : c.does === 'search' ? 'searches while this seat answers, whatever the turn\'s web search' : c.does === 'image' ? pictureHint(modeImages(mode)) : 'what it makes comes back with its answer as files (the site\'s images first; other files say so when they cannot be brought back yet)')].filter(Boolean).join(' · ')}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Popover>
  )
}

export function ModelPicker({ anchor, peer, deps, onClose }: Base) {
  const pool = pickerPool(peer, deps.catalog)
  const route = findRoute(findRoot(peer.root), peer.route)
  const anywhere = route?.filter === 'free-anywhere'
  const secretary = peer.role === 'secretary'
  const hint = (x: ModelEntry) => (anywhere ? anywhereHint(x, !!route.needTools) : modelHint(x, !!route?.needTools, secretary))
  const options: Option[] = route?.bridge
    ? // §14.2a: the mode's models, its labels verbatim; IQ shown when known.
      // A model the ranking cannot place is listed after the ranked ones, each group in the site's order, marked and selectable.
      [...(pool as (ModelEntry & BridgeFields)[]).filter((x) => !x.bridgeUnranked), ...(pool as (ModelEntry & BridgeFields)[]).filter((x) => x.bridgeUnranked)].map((x) => ({
        id: x.id,
        label: x.bridgeLabel,
        ...(x.bridgeUnranked ? { mark: NOT_RANKED, title: x.bridgeUnranked } : x.bridgeRankedAs ? { title: `ranked as ${x.bridgeRankedAs}` } : {}),
        // A locked row says why first: the site's own words when it gives them (§14.2 lockedWhy).
        hint: [x.bridgeLocked ? (x.bridgeLockedWhy ?? 'not on your plan') : '', x.bridgeNames ? `the site's ${x.bridgeNames}` : '', x.id.startsWith('label:') ? '' : x.id, x.iq != null ? `iq ${x.iq}` : '', isProgramRoot(peer.root) ? '' : BRIDGE_TIME]
          .filter(Boolean)
          .join(' · '),
        disabled: !!x.bridgeLocked,
      }))
    : route?.provider
    ? // The provider's own list on the user's key, catalog-matched first (providerModels, §12.2).
      pool.map((x) => ({ id: x.id, label: x.id, hint: [x.vendor, x.iq != null ? `iq ${x.iq}` : ''].filter(Boolean).join(' · ') }))
    : route?.models
    ? // An agent API's own agents or presets, in the order the root lists them.
      pool.map((x) => ({ id: x.id, label: x.id }))
    : secretary
      ? // The secretary is chosen for reliability: its order, with capacity first in the hint.
        rankSecretary(pool.filter((x) => !isMediaModel(x)), route?.host ?? '*').map((x) => {
          const cap = capacityText(capacity(x, route?.host ?? '*'))
          // modelHint already carries the live flag; the @free hint does not. Secretary bar: 25% errors.
          const flag = anywhere ? liveFlag(x, true) : ''
          return { id: x.id, label: x.id, hint: [cap, hint(x), flag].filter(Boolean).join(' · '), locked: x.alive === false }
        })
      : anywhere
        ? [
            ...rankFreeAnywhere(pool.filter((x) => !isMediaModel(x))).map((x) => ({ id: x.id, label: x.id, hint: hint(x), locked: x.alive === false })),
            // Media served free on the system key (a `free` route, §13.6); nothing shows until one exists.
            ...mediaCategoryOptions(peer, deps.catalog, deps.secrets),
          ]
        : rankedOptions(peer, pool, deps)
  // "always searches" models are grayed, with the reason, while web grounding is off.
  const byId = new Map(pool.map((x) => [x.id, x]))
  const gated = options.map((o) => {
    const x = byId.get(o.id)
    const why = x && searchBlocked(x, deps.grounding)
    return why ? { ...o, disabled: true, hint: [o.hint, why].filter(Boolean).join(' · ') } : o
  })
  return (
    <Popover anchor={anchor} onClose={onClose}>
      <Combobox
        autoFocus
        options={gated}
        value={peer.model}
        placeholder={route?.provider ? (pool.length ? 'model' : 'listing models on your key…') : deps.catalog.length ? 'model' : 'catalog loading…'}
        onPick={(id) => {
          deps.setModel(peer.id, id)
          onClose()
        }}
        // A media entry's route chip: move the seat to that root with that provider's id (§13.6).
        onAction={(_, action) => {
          const [rootId, model] = [action.slice(0, action.indexOf('|')), action.slice(action.indexOf('|') + 1)]
          const r = findRoot(rootId)
          if (r && model) deps.setHarness(peer.id, rootId, r.routes[0]!.id, model)
          onClose()
        }}
      />
      {route?.provider && deps.providerErrors?.[route.provider] && <div className="mt-2 text-xs text-red-500">{deps.providerErrors[route.provider]}</div>}
      {route?.provider && (
        <button type="button" onClick={() => void loadProviderModels(route.provider!, true)} className="mt-2 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          refresh this provider's list
        </button>
      )}
      <div className="mt-2 break-all font-mono text-xs text-muted-foreground">{expandedPath(peer)}</div>
      {/* AA requires credit wherever its rankings show (IQ, media scores). */}
      {pool.some((x) => x.iq != null || scoreText(x)) && (
        <a href={AA_ATTRIBUTION.href} target="_blank" rel="noreferrer" className="mt-1 block text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          {AA_ATTRIBUTION.text}
        </a>
      )}
    </Popover>
  )
}

/** Every other route: the slider's order, tool models first on agent routes, bad models last. */
function rankedOptions(peer: Peer, pool: ModelEntry[], deps: PickerDeps): Option[] {
  // §13.6: AA's media models go in category sections (below); text models are ranked as before.
  const categorized = mediaCategoryOptions(peer, deps.catalog, deps.secrets)
  pool = pool.filter((x) => !isMediaModel(x))
  // §13: models that output media are their own sections, by what they output, not an untested tail.
  const media = pool.filter((x) => mediaOut(x).length)
  const text = pool.filter((x) => !mediaOut(x).length)
  const ranked = [...rankTested(text, deps.stop), ...rankUntested(text)]
  // An agent harness lists tool-capable models first; the rest stay selectable, marked "no tools".
  const needTools = !!findRoute(findRoot(peer.root), peer.route)?.needTools
  const byTools = needTools ? [...ranked.filter((x) => x.tools), ...ranked.filter((x) => !x.tools)] : ranked
  // Models that fail or only refuse in live runs go last, still selectable.
  const ordered = [...byTools.filter((x) => reliability(x) !== 'bad'), ...byTools.filter((x) => reliability(x) === 'bad')]
  const textOptions = ordered.map((x) => ({ id: x.id, label: x.id, hint: modelHint(x, needTools), locked: x.alive === false, ...(media.length || categorized.length ? { group: 'text' } : {}) }))
  return [...textOptions, ...mediaOptions(media, needTools), ...categorized]
}

/**
 * §13.6: one line per media entry, by category, best AA score first, each section collapsed.
 * The line picks the entry's route on this seat's root; its chips pick a route on another
 * root (OpenRouter or fal.ai), which moves the seat there. Gray: no route yet, audio input
 * (not yet), or routed only on another root.
 */
function mediaCategoryOptions(peer: Peer, catalog: ModelEntry[], secrets: Secrets = {}): Option[] {
  const root = canonicalRootId(peer.root)
  if (!isMediaRoot(root)) return []
  // §13.8: a generator is judged by a surrogate when some model can judge its kind (once per kind).
  const judgeable = new Map<string, boolean>()
  const surrogateFor = (x: ModelEntry) => {
    const k = kindsText(x)
    if (!judgeable.has(k)) judgeable.set(k, surrogateCandidates(x, catalog, secrets).length > 0)
    return judgeable.get(k)!
  }
  return mediaPicks(catalog, root).map(({ category, x, here, routes, why }) => ({
    id: x.id,
    // The callable id where there is one; an unrouted entry has only its name (its id is AA's, never a seat's).
    label: routes.length ? x.id : x.name,
    hint: [
      x.vendor,
      // A chat model that also makes media (§13.6, wire 'chat') can still judge and synthesize.
      chatWire(x) ? `answers with ${mediaOut(x).join(' and ') || 'media'}, can judge` : surrogateFor(x) ? 'a surrogate judges it' : 'answers only',
      scoreText(x),
      x.iq != null && chatWire(x) ? `iq ${x.iq}` : '',
      unitPriceText(x),
      mediaRootOf(x) === 'free' ? 'free' : '',
      x.alive === false ? 'down' : '',
      why ?? (here ? '' : `runs on ${routes.map((r) => ROOT_HOST[r.root]).join(', ')}, not here`),
    ]
      .filter(Boolean)
      .join(' · '),
    disabled: !here,
    locked: x.alive === false,
    group: CATEGORY_LABEL[category],
    collapsed: true,
    // A chip per route when there is a choice of root, or the only route is elsewhere.
    ...(routes.length > 1 || (!here && routes.length && !why)
      ? { actions: routes.map((r) => ({ id: `${r.root}|${r.model}`, label: ROOT_HOST[r.root], lit: !why, active: r.root === peer.root && r.model === peer.model, title: `${ROOT_HOST[r.root]}: ${shownModel(r.model)}` })) }
      : {}),
  }))
}

/** Media-output models in their sections (artifacts.ts mediaSections). */
const mediaOptions = (media: ModelEntry[], needTools: boolean): Option[] =>
  mediaSections(media).map(({ section, x }) => ({ id: x.id, label: x.id, hint: modelHint(x, needTools), locked: x.alive === false, group: section }))

/** The key a pick needs: a Connect button where the kind has a flow, a paste field where it can be verified. */
function ConnectOrPaste({ kind, deps }: { kind: SecretKind; deps: PickerDeps }) {
  const def = findSecret(kind)
  const flow = def?.connect ? deps.connects?.[def.connect] : undefined
  return (
    <>
      {flow && (
        <div className="mt-2 flex items-center gap-2 text-sm">
          <KeyRound size={14} className="text-muted-foreground" />
          <button type="button" onClick={flow.connect} className="rounded-md border border-border px-2 py-1 hover:bg-muted">
            connect {def!.vendor}
          </button>
          {def!.verify && <span className="text-xs text-muted-foreground">or paste a key</span>}
          {flow.status.state === 'error' && <span className="basis-full text-xs text-red-500">{flow.status.message}</span>}
        </div>
      )}
      {(def?.verify || !flow) && <SecretEntry kind={kind} onAdd={deps.addSecret} />}
    </>
  )
}

export function SecretEntry({ kind, onAdd }: { kind: SecretKind; onAdd: (kind: SecretKind, value: string) => Promise<string | null> }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (busy || !value.trim()) return
    setBusy(true)
    const err = await onAdd(kind, value.trim())
    setBusy(false)
    setError(err)
    if (!err) setValue('')
  }
  if (!findSecret(kind)?.verify)
    return (
      <div className="mt-2 flex items-center gap-2 text-sm">
        <KeyRound size={14} className="text-muted-foreground" />
        <button type="button" disabled className="rounded-md border border-border px-2 py-1 text-muted-foreground">
          {SECRET_LABEL[kind]} (coming)
        </button>
      </div>
    )
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <KeyRound size={14} className="shrink-0 text-muted-foreground" />
      <input
        type="password"
        value={value}
        onChange={(e) => { setValue(e.target.value); setError(null) }}
        onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
        placeholder={`paste your ${SECRET_LABEL[kind]}`}
        className={`min-w-0 flex-1 rounded-md border bg-background px-2 py-1 outline-none focus:border-foreground ${error ? 'border-red-500' : 'border-border'}`}
      />
      <button type="button" onClick={() => void submit()} disabled={busy} className="rounded-md border border-border px-2 py-1 hover:bg-muted disabled:opacity-50">
        {busy ? 'verifying…' : 'verify'}
      </button>
      {error && <span className="basis-full text-xs text-red-500">{error}</span>}
    </div>
  )
}
