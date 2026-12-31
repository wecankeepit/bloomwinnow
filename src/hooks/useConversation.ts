import { inEurope } from '../lib/region'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { normalizeTurn } from '../council/run-view'
import { NOT_YOURS, cidHash, parseCidHash } from '../council/history'
import { attachRefusal } from '../council/prompt-files'
import type { Peer } from '../council/council'
import type { AttachmentMeta, CouncilSnapshot, RunEvent, RunTurnRequest, RunTurnResult, Turn } from '../council/run-types'

export type EventView = RunEvent & { id: string }
/** `loading`: the turn is here and its calls are still on their way, so what became of its agents is not known yet. */
export type TurnView = Turn & { id: string; events: EventView[]; loading?: true }

/** A prompt sent but whose turn document has not arrived yet. */
export interface PendingPrompt {
  prompt: string
  attachments: AttachmentMeta[]
  /** The agents it was sent to, in the bar's order. */
  peers: Peer[]
  /** When it was sent, by this device's clock (ms). */
  at: number
  /** How many turns the conversation had then: the next one is this prompt's. */
  after: number
}

const FIXTURE_PARAM = import.meta.env.DEV ? new URLSearchParams(location.search).get('fixture') : null
/** `?fixture=1` replays the full run, `?fixture=single` the one-gradable-answer turn, `?fixture=artifacts` three finished §13 turns. */
const FIXTURE_VARIANT = FIXTURE_PARAM === 'single' ? 'single' : FIXTURE_PARAM === '1' ? 'full' : null
/** `?fixture=agents` replays a run of three agents after a finished one, `agents-late`, `agents-stopped` and `agents-next` its variants (src/fixtures/agents.ts). `&speed=20` plays faster, `&at=95000` stands still at that moment (ms after go), `&lag=600` brings the calls that much after their turns, as a slow line does. */
const AGENTS_FIXTURE = FIXTURE_PARAM === 'agents' || FIXTURE_PARAM === 'agents-late' || FIXTURE_PARAM === 'agents-stopped' || FIXTURE_PARAM === 'agents-next' ? FIXTURE_PARAM : null
const PARAMS = new URLSearchParams(import.meta.env.DEV ? location.search : '')
const SPEED = Number(PARAMS.get('speed')) || 1
const LAG = Number(PARAMS.get('lag')) || 0
const AT = PARAMS.has('at') ? Number(PARAMS.get('at')) : null
const ARTIFACTS_FIXTURE = FIXTURE_PARAM === 'artifacts'
const FIXTURE = FIXTURE_VARIANT != null || AGENTS_FIXTURE != null || ARTIFACTS_FIXTURE
// Folds to null in production builds, so the fixture module is not bundled there.
type Played = { duration: number; at: (ms: number, wall: number) => { id: string; turn: Turn; events: EventView[] }[] }
const loadFixture = import.meta.env.DEV
  ? async (): Promise<Played> => {
      if (AGENTS_FIXTURE) {
        const [m, store] = await Promise.all([import('../fixtures/agents'), import('./useArtifactUrl')])
        store.registerLocalArtifacts(m.AGENT_BLOBS)
        return { duration: m.agentsDuration(AGENTS_FIXTURE), at: (ms, wall) => m.agentsAt(ms, wall, AGENTS_FIXTURE!) }
      }
      const m = await import('../fixtures/turn')
      const v = FIXTURE_VARIANT ?? 'full'
      return { duration: m.fixtureDuration(v), at: (ms, wall) => [{ id: m.FIXTURE_TID, ...m.fixtureAt(ms, wall, v) }] }
    }
  : null
const loadArtifactsFixture = import.meta.env.DEV ? () => Promise.all([import('../fixtures/artifacts'), import('./useArtifactUrl')]) : null

/** Dev only: `?fixture=artifacts` shows three finished turns with artifacts (§13); their bytes are served from memory. */
function useArtifactsFixture(enabled: boolean) {
  const [turns, setTurns] = useState<TurnView[]>([])
  useEffect(() => {
    if (!enabled || !loadArtifactsFixture) return
    let live = true
    void loadArtifactsFixture().then(([m, store]) => {
      if (!live) return
      store.registerLocalArtifacts(m.ARTIFACT_BLOBS)
      setTurns(m.artifactTurns(Date.now()).map(({ id, turn, events }) => ({ ...normalizeTurn(turn), id, events })))
    })
    return () => {
      live = false
    }
  }, [enabled])
  return turns
}

/** Dev only: `?fixture=1|single` replays a fixture turn instead of reading Firestore. */
function useFixture(enabled: boolean) {
  const [mod, setMod] = useState<Played | null>(null)
  const [start, setStart] = useState(() => performance.now())
  const [wall, setWall] = useState(() => Date.now())
  const [now, setNow] = useState(start)
  const [lagging, setLagging] = useState(LAG > 0)
  useEffect(() => {
    if (!mod || !LAG) return
    const id = setTimeout(() => setLagging(false), LAG)
    return () => clearTimeout(id)
  }, [mod])
  useEffect(() => {
    if (!enabled || !loadFixture) return
    let live = true
    void loadFixture().then((m) => {
      if (!live) return
      setMod(m)
      setStart(performance.now())
      setWall(Date.now() - (AT ?? 0))
    })
    return () => {
      live = false
    }
  }, [enabled])
  useEffect(() => {
    if (!mod || AT != null) return
    const id = setInterval(() => {
      const t = performance.now()
      setNow(t)
      if ((t - start) * SPEED > mod.duration) clearInterval(id)
    }, 100)
    return () => clearInterval(id)
  }, [mod, start])
  const turns = useMemo<TurnView[]>(() => {
    if (!mod) return []
    return mod.at(AT ?? Math.max(0, now - start) * SPEED, wall).map(({ id, turn, events }) => ({ ...normalizeTurn(turn), id, ...(lagging ? { events: [], loading: true as const } : { events }) }))
  }, [mod, now, start, wall, lagging])
  const restart = useCallback(() => {
    const t = performance.now()
    setStart(t)
    setNow(t)
    setWall(Date.now())
  }, [])
  return { turns, restart }
}

/** Point the address at a conversation (#c=<cid>), or clear it, without a new history entry. */
function writeHash(cid: string | undefined) {
  const want = cid ? cidHash(cid) : ''
  if (location.hash === want || (!cid && !location.hash)) return
  history.replaceState(history.state, '', `${location.pathname}${location.search}${want}`)
}

/**
 * The current conversation: its turns ordered by seq, each with its events ordered by
 * seq, live from Firestore. `send` starts a turn through the `runTurn` callable.
 *
 * The address carries it as `#c=<cid>`: loading the page with one reopens that conversation
 * (running, parked or finished); starting or opening one sets it; `reset` clears it. One the
 * account cannot read leaves a `notice` and the opening screen.
 */
export function useConversation(uid: string | undefined) {
  const [cid, setCid] = useState<string | undefined>(() => (FIXTURE ? 'fixture' : parseCidHash(location.hash)))
  const [notice, setNotice] = useState<string | null>(null)
  const [turns, setTurns] = useState<(Turn & { id: string })[]>([])
  const [events, setEvents] = useState<Record<string, EventView[]>>({})
  const [pending, setPending] = useState<PendingPrompt | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** §13.9 "Anonymous attachments": the refusal of a turn whose attached bytes for the day are used, in the server's words; shown under the files, which stay in the draft. */
  const [attachRefused, setAttachRefused] = useState<string | null>(null)
  const fixture = useFixture(FIXTURE && !ARTIFACTS_FIXTURE)
  const artifactsFixture = useArtifactsFixture(ARTIFACTS_FIXTURE)

  // A different user cannot read the old conversation. The first sign-in after a load is not a
  // switch: the address's conversation waits for it.
  const lastUid = useRef(uid)
  useEffect(() => {
    if (FIXTURE || lastUid.current === uid) return
    const switched = lastUid.current !== undefined
    lastUid.current = uid
    if (switched) setCid(undefined)
  }, [uid])

  // The address follows the open conversation; editing the address (or back/forward) opens it.
  useEffect(() => {
    if (!FIXTURE) writeHash(cid)
  }, [cid])
  useEffect(() => {
    if (FIXTURE) return
    const onHash = () => {
      const next = parseCidHash(location.hash)
      setCid((c) => (c === next ? c : next))
      setNotice(null)
      setError(null)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    setTurns([])
    setEvents({})
    if (FIXTURE || !cid || !uid) return
    return onSnapshot(
      query(collection(db, 'conversations', cid, 'turns'), orderBy('seq')),
      (snap) => setTurns(snap.docs.map((d) => normalizeTurn({ ...(d.data() as Turn), id: d.id }))),
      (err) => {
        // The rules deny a conversation that is someone else's or does not exist: say so plainly.
        if ((err as { code?: string }).code === 'permission-denied') {
          setNotice(NOT_YOURS)
          setCid(undefined)
          setPending(null)
        } else setError(`turns: ${err.message}`)
      },
    )
  }, [cid, uid])

  // One events listener per turn; re-subscribe only when the set of turn ids changes.
  const tids = turns.map((t) => t.id).join(',')
  useEffect(() => {
    if (FIXTURE || !cid || !tids) return
    const unsubs = tids.split(',').map((tid) =>
      onSnapshot(
        query(collection(db, 'conversations', cid, 'turns', tid, 'events'), orderBy('seq')),
        (snap) => setEvents((m) => ({ ...m, [tid]: snap.docs.map((d) => ({ ...(d.data() as RunEvent), id: d.id })) })),
        (err) => setError(`events: ${err.message}`),
      ),
    )
    return () => unsubs.forEach((u) => u())
  }, [cid, tids])

  // The pending bubble goes away once a turn with that prompt shows up.
  useEffect(() => {
    if (pending && turns.length > pending.after) setPending(null)
  }, [turns, pending])

  const send = useCallback(
    /** Resolves to false when the turn could not start (the error is in `error`). */
    async (prompt: string, attachments: AttachmentMeta[], council: CouncilSnapshot): Promise<boolean> => {
      setError(null)
      setAttachRefused(null)
      setNotice(null)
      const sent = { prompt, attachments, peers: council.peers, at: Date.now(), after: turns.length }
      if (FIXTURE) {
        // As live: the prompt stands alone until its turn is written.
        setPending(sent)
        setTimeout(() => {
          setPending(null)
          fixture.restart()
        }, 800)
        return true
      }
      setPending(sent)
      try {
        const run = httpsCallable<RunTurnRequest, RunTurnResult>(functions, 'runTurn')
        const res = await run({ ...(cid ? { cid } : {}), prompt, attachments, council, ...(inEurope() ? { region: 'eea' as const } : {}) })
        setCid(res.data.cid)
        return true
      } catch (err) {
        setPending(null)
        const refused = attachRefusal(err)
        if (refused) setAttachRefused(refused)
        else setError((err as { message?: string }).message ?? 'could not start the turn')
        return false
      }
    },
    [cid, fixture, turns.length],
  )

  /** Stop a running turn, parked turns included (§14.4: the backend finishes a parked one itself). */
  const cancel = useCallback(
    async (tid: string) => {
      if (FIXTURE || !cid) return
      try {
        await httpsCallable<{ cid: string; tid: string }, unknown>(functions, 'cancelTurn')({ cid, tid })
      } catch (err) {
        setError((err as { message?: string }).message ?? 'could not cancel the turn')
        throw err
      }
    },
    [cid],
  )

  /** Show a problem found before sending (e.g. no ready peers). */
  const fail = useCallback((message: string) => setError(message), [])

  /** Start a fresh conversation (clears the address). */
  const reset = useCallback(() => {
    setCid(undefined)
    setPending(null)
    setError(null)
    setNotice(null)
  }, [])

  /** Open a conversation from the history (sets the address). */
  const open = useCallback((next: string) => {
    if (FIXTURE) return
    setCid(next)
    setPending(null)
    setError(null)
    setNotice(null)
  }, [])

  const views = useMemo<TurnView[]>(
    () => (ARTIFACTS_FIXTURE ? artifactsFixture : FIXTURE ? fixture.turns : turns.map((t) => ({ ...t, events: events[t.id] ?? [], ...(events[t.id] ? {} : { loading: true as const }) }))),
    [artifactsFixture, fixture.turns, turns, events],
  )

  return { cid, turns: views, pending, error, attachRefused, notice, send, cancel, fail, reset, open, isFixture: FIXTURE }
}

export type Conversation = ReturnType<typeof useConversation>
