import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { collection, onSnapshot, orderBy, query } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { normalizeTurn } from '../council/run-view'
import { NOT_YOURS, cidHash, parseCidHash } from '../council/history'
import { attachRefusal } from '../council/prompt-files'
import type { AttachmentMeta, CouncilSnapshot, RunEvent, RunTurnRequest, RunTurnResult, Turn } from '../council/run-types'

export type EventView = RunEvent & { id: string }
export type TurnView = Turn & { id: string; events: EventView[] }

/**
 * Coarse region signal (§10.3): any Europe/* timezone counts as EEA, UK or Switzerland, so
 * the backend keeps Google AI Studio out of the cascade. Errs toward excluding on purpose.
 */
export function inEea(): boolean {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone.startsWith('Europe/')
  } catch {
    return false
  }
}

/** A prompt sent but whose turn document has not arrived yet. */
export interface PendingPrompt {
  prompt: string
  attachments: AttachmentMeta[]
}

const FIXTURE_PARAM = import.meta.env.DEV ? new URLSearchParams(location.search).get('fixture') : null
/** `?fixture=1` replays the full run, `?fixture=single` the one-gradable-answer turn, `?fixture=artifacts` three finished §13 turns. */
const FIXTURE_VARIANT = FIXTURE_PARAM === 'single' ? 'single' : FIXTURE_PARAM === '1' ? 'full' : null
const ARTIFACTS_FIXTURE = FIXTURE_PARAM === 'artifacts'
const FIXTURE = FIXTURE_VARIANT != null || ARTIFACTS_FIXTURE
// Folds to null in production builds, so the fixture module is not bundled there.
const loadFixture = import.meta.env.DEV ? () => import('../fixtures/turn') : null
type FixtureModule = typeof import('../fixtures/turn')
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
  const [mod, setMod] = useState<FixtureModule | null>(null)
  const [start, setStart] = useState(() => performance.now())
  const [wall, setWall] = useState(() => Date.now())
  const [now, setNow] = useState(start)
  useEffect(() => {
    if (!enabled || !loadFixture) return
    let live = true
    void loadFixture().then((m) => {
      if (!live) return
      setMod(m)
      setStart(performance.now())
      setWall(Date.now())
    })
    return () => {
      live = false
    }
  }, [enabled])
  useEffect(() => {
    if (!mod) return
    const id = setInterval(() => {
      const t = performance.now()
      setNow(t)
      if (t - start > mod.fixtureDuration(FIXTURE_VARIANT ?? 'full')) clearInterval(id)
    }, 100)
    return () => clearInterval(id)
  }, [mod, start])
  const turns = useMemo<TurnView[]>(() => {
    if (!mod) return []
    const { turn, events } = mod.fixtureAt(Math.max(0, now - start), wall, FIXTURE_VARIANT ?? 'full')
    return [{ ...normalizeTurn(turn), id: mod.FIXTURE_TID, events }]
  }, [mod, now, start, wall])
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
    if (pending && turns.some((t) => t.prompt === pending.prompt)) setPending(null)
  }, [turns, pending])

  const send = useCallback(
    /** Resolves to false when the turn could not start (the error is in `error`). */
    async (prompt: string, attachments: AttachmentMeta[], council: CouncilSnapshot): Promise<boolean> => {
      setError(null)
      setAttachRefused(null)
      setNotice(null)
      if (FIXTURE) {
        fixture.restart()
        return true
      }
      setPending({ prompt, attachments })
      try {
        const run = httpsCallable<RunTurnRequest, RunTurnResult>(functions, 'runTurn')
        const res = await run({ ...(cid ? { cid } : {}), prompt, attachments, council, ...(inEea() ? { region: 'eea' as const } : {}) })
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
    [cid, fixture],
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
    () => (ARTIFACTS_FIXTURE ? artifactsFixture : FIXTURE ? fixture.turns : turns.map((t) => ({ ...t, events: events[t.id] ?? [] }))),
    [artifactsFixture, fixture.turns, turns, events],
  )

  return { cid, turns: views, pending, error, attachRefused, notice, send, cancel, fail, reset, open, isFixture: FIXTURE }
}

export type Conversation = ReturnType<typeof useConversation>
