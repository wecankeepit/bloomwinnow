import { findModel, findRoot, pickable, providerRootIds, wireCarriesMedia, type ModelEntry, type SecretKind } from './catalog'
import { rankFreeAnywhere, rankTested, rankUntested, servable, vendorOf, type Peer, type Secrets, type Stop } from './council'
import { categoryOf, chatWire, isMediaModel } from './media'
import type { ArtifactKind } from './run-types'
import { bridgeJudgeLabel, isBridgeRoot, siteOf, siteProvider } from './bridge'

export type Judge = NonNullable<Peer['judge']>

/** The seat's model makes media and cannot take a grading prompt: it needs a surrogate. */
export const needsSurrogate = (x: ModelEntry | undefined) => isMediaModel(x) && !chatWire(x)

/** What a surrogate must perceive for this model's output: image, audio (speech, music) or video. */
export function kindsToJudge(x: ModelEntry | undefined): ArtifactKind[] {
  const out = new Set<ArtifactKind>()
  for (const o of x?.out ?? []) {
    if (o === 'image') out.add('image')
    else if (o === 'video') out.add('video')
    else if (o === 'audio' || o === 'speech') out.add('audio')
  }
  return [...out]
}

/** An input modality as the artifact kind it lets a model perceive ('file' reads PDFs). */
const KIND_OF_INPUT: Record<string, ArtifactKind> = { image: 'image', audio: 'audio', video: 'video', file: 'pdf' }
/** §13.3 perception on a known row: its `in` covers the kind and the root's wire carries it. */
const sees = (x: ModelEntry, kind: ArtifactKind, rootId: string) => wireCarriesMedia(rootId) && !!x.in?.some((m) => KIND_OF_INPUT[m] === kind)

/** A model that can judge: it takes a grading prompt (a chat model), on any root. */
const judges = (x: ModelEntry) => pickable(x) && (!isMediaModel(x) || chatWire(x)) && !(x.out?.length && !x.out.includes('text'))

/** The roots a surrogate may sit on: `free`, then the user's own key roots that carry media on a chat wire. */
export function surrogateRoots(secrets: Secrets): string[] {
  const own = ['openrouter@api', ...providerRootIds()].filter((id) => {
    const req = findRoot(id)?.requirement
    return !!req && !!secrets[req as SecretKind]
  })
  return ['free', ...own]
}

export interface Candidate extends Judge {
  route: string
  x: ModelEntry
}

/**
 * Every model that can judge this seat's output (§13.8): a chat model whose `in`, on that
 * root's wire, covers every kind the paired model outputs. Ranked per root as the text picker
 * ranks: free by AA index and sources, a key root by the prioritize slider.
 */
export function surrogateCandidates(seatModel: ModelEntry | undefined, catalog: ModelEntry[], secrets: Secrets, stop: Stop = 3): Candidate[] {
  const kinds = kindsToJudge(seatModel)
  if (!kinds.length) return []
  return surrogateRoots(secrets).flatMap((rootId) => {
    const route = findRoot(rootId)?.routes[0]
    if (!route) return []
    const pool = servable({ id: 'judge', role: 'council', color: '', root: rootId, route: route.id }, catalog).filter(
      (x) => judges(x) && kinds.every((k) => sees(x, k, rootId)),
    )
    const ranked = rootId === 'free' ? rankFreeAnywhere(pool) : [...rankTested(pool, stop), ...rankUntested(pool)]
    return ranked.map((x) => ({ root: rootId, model: x.id, route: route.id, x }))
  })
}

/** Gemini on the free AI Studio route: the backend's tests found it a dependable audio judge (§13.8). */
const geminiOnAiStudio = (c: Candidate) => c.root === 'free' && /gemini/i.test(c.x.id) && (c.x.sources ?? []).some((s) => s.free && s.host === 'aistudio.google.com')

export function judgeCandidates(seatModel: ModelEntry | undefined, catalog: ModelEntry[], secrets: Secrets, stop: Stop): Candidate[] {
  const all = surrogateCandidates(seatModel, catalog, secrets, stop).filter((c) => c.x.alive !== false)
  const audio = kindsToJudge(seatModel).includes('audio')
  const heard = audio ? all.filter(geminiOnAiStudio) : []
  const pool = heard.length ? heard : all
  // Rank the entries once each, then lay the candidates out in that order (free first for one model: the input order).
  const order = [...rankTested(pool.map((c) => c.x), stop), ...rankUntested(pool.map((c) => c.x))]
  const rank = new Map<string, number>()
  order.forEach((x, i) => { if (!rank.has(x.id)) rank.set(x.id, i) })
  return [...pool].sort((a, b) => (rank.get(a.x.id) ?? 0) - (rank.get(b.x.id) ?? 0))
}

/** The lab a seat that judges for itself brings to the judging panel: a subscription seat's site's provider, else its model's vendor. */
export function judgingLab(p: Pick<Peer, 'root' | 'model'>, catalog: ModelEntry[]): string | undefined {
  const lab = isBridgeRoot(p.root) ? siteProvider(siteOf(p.root)) : vendorOf(p.model, catalog)
  return lab?.toLowerCase()
}

/** A seat whose model writes no text, so another model judges for it (a subscription seat never: it grades itself). */
export const judgedFor = (p: Pick<Peer, 'role' | 'root' | 'model'>, catalog: ModelEntry[]) =>
  p.role === 'council' && !isBridgeRoot(p.root) && !!p.model && needsSurrogate(findModel(catalog, p.model))

export interface AutoJudge {
  /** Absent: no model here can see what the seat makes (it answers only). */
  judge?: Judge
  /** The judge's catalog row. */
  x?: ModelEntry
  /** Every candidate's lab was already judging: the top one was taken anyway. */
  shared?: true
}

export function autoJudges(peers: Peer[], catalog: ModelEntry[], secrets: Secrets, stop: Stop): Map<string, AutoJudge> {
  const out = new Map<string, AutoJudge>()
  const council = peers.filter((p) => p.role === 'council' && p.model)
  const labs = new Set(council.filter((p) => !judgedFor(p, catalog)).map((p) => judgingLab(p, catalog)).filter((l): l is string => !!l))
  for (const p of council) {
    if (!judgedFor(p, catalog)) continue
    const cands = judgeCandidates(findModel(catalog, p.model), catalog, secrets, stop)
    const fresh = cands.find((c) => !labs.has(c.x.vendor.toLowerCase()))
    const pick = fresh ?? cands[0]
    if (!pick) {
      out.set(p.id, {})
      continue
    }
    labs.add(pick.x.vendor.toLowerCase())
    out.set(p.id, { judge: { root: pick.root, model: pick.model }, x: pick.x, ...(fresh ? {} : { shared: true as const }) })
  }
  return out
}

/**
 * The council with each seat's judge as it should be: on a judged-for seat, its automatic judge
 * (autoJudges; a remembered or earlier one is replaced); on any other non-bridge seat, none (a
 * bridge seat's is reconcileBridgeSeat's). The same array when nothing changes; left alone while
 * the catalog is empty.
 */
export function reconcileJudges(peers: Peer[], catalog: ModelEntry[], secrets: Secrets, stop: Stop): Peer[] {
  if (!catalog.length) return peers
  const auto = autoJudges(peers, catalog, secrets, stop)
  let changed = false
  const next = peers.map((p) => {
    if (p.role !== 'council' || isBridgeRoot(p.root)) return p
    const want = auto.get(p.id)?.judge
    if (want ? p.judge?.root === want.root && p.judge?.model === want.model && !p.judge.route : !p.judge) return p
    changed = true
    if (want) return { ...p, judge: want }
    const { judge: _drop, ...rest } = p
    return rest
  })
  return changed ? next : peers
}

/** The read-only line in a judged-for seat's full view. */
export function autoJudgeLine(a: AutoJudge | undefined, seatModel: ModelEntry | undefined): string {
  const kinds = kindsText(seatModel)
  if (!a?.judge) return `no judge for ${kinds} · answers only: no model on the free root or your keys' roots can see ${kinds}`
  const harness = a.judge.root === 'free' ? 'free' : a.judge.root
  return `judged for by ${a.judge.model} (${harness}): this model cannot read the answers, so the top-ranked model that can see ${kinds} grades in its place${
    a.shared ? `; it shares a lab with another judge: no other lab can see ${kinds}` : ''
  }`
}

/** "image", "audio", "video": what nobody here can judge, for the plain line. */
export const kindsText = (x: ModelEntry | undefined) => kindsToJudge(x).join(' and ') || 'this output'

/** A judge's short name for a chip: the model's name part, with its root when not free. */
export function judgeLabel(j: Judge): string {
  const name = j.model.replace(/^label:/, '').split('/').pop() ?? j.model
  // §14.7: a same-site bridge judge: "Chat · GPT-5.6 Sol" from the catalog, else the model at the site.
  if (isBridgeRoot(j.root)) return bridgeJudgeLabel(j) ?? `${name} at ${siteOf(j.root)}`
  return j.root === 'free' ? name : `${name} · ${j.root.replace(/@api$/, '')} key`
}

/** The seat is a generator whose category is known (for the picker's "judged by a surrogate" hint). */
export const isGenerator = (x: ModelEntry | undefined) => needsSurrogate(x) && !!categoryOf(x)

/**
 * §13.8: the surrogate that made this call (its grades and the gate, extract and retry calls
 * that follow them, its brief), or undefined. The backend's `Event.surrogate` decides; events
 * written before it existed fall back to "addressed to the seat with the judge's model".
 */
export function surrogateOf(e: { step: string; to: { model: string; peerId?: string }; surrogate?: { root: string; model: string } }, peer: Peer | undefined): { root: string; model: string } | undefined {
  if (e.surrogate) return e.surrogate
  const j = peer?.judge
  // §14.7c: a bridge seat writes its own synthesis, often with the model its judge grades with
  // (the same label in another mode): only the recorded `surrogate` says a judge wrote one.
  if (e.step === 'synthesize' && isBridgeRoot(peer?.root)) return undefined
  return j && (e.step === 'grade' || e.step === 'synthesize') && e.to.model === j.model ? j : undefined
}

export const bySurrogate = (e: Parameters<typeof surrogateOf>[0], peer: Peer | undefined) => !!surrogateOf(e, peer)

/**
 * §14.7c: a bridge seat's judge only grades, and the seat writes its own synthesis. Before that
 * rule (§14.7) the judge of a seat with no temporary chat wrote it, as text: such a recorded
 * synthesize call carries `surrogate`, and it is the synthesis, by the judge, not a brief. Read
 * from the event only, so a turn from before the rule still says who wrote.
 */
export const judgeWrote = (e: Parameters<typeof surrogateOf>[0], peer: Pick<Peer, 'root'> | undefined) =>
  e.step === 'synthesize' && !!e.surrogate && !!peer && isBridgeRoot(peer.root)

/** A synthesize call that is a surrogate's brief for its generator (§13.8), not the synthesis itself. A bridge seat has none. */
export const isBrief = (e: Parameters<typeof surrogateOf>[0], peer: Peer | undefined) => bySurrogate(e, peer) && !isBridgeRoot(peer?.root)
