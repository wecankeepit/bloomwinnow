/** One question at a time over the signed-in person's own subscriptions, for the site that opened the window (run contract §17). */
import { useCallback, useEffect, useRef, useState } from 'react'
import { collection, doc, onSnapshot, orderBy, query } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { inEea } from '../hooks/useConversation'
import { siteName } from '../council/bridge'
import type { RunTurnResult } from '../council/run-types'
import { askCouncil, failureOf, promptProblem, standing, type FailKind, type ToSite } from './protocol'

export interface Question {
  id: string
  prompt: string
  state: string
  done: boolean
}

interface Running {
  id: string
  turn?: RunTurnResult
  stopped?: boolean
  /** Ends the listening. */
  quiet: Array<() => void>
}

const cancelTurn = (t: RunTurnResult) => httpsCallable<RunTurnResult, unknown>(functions, 'cancelTurn')(t).catch(() => {})

export function useAsk(site: string, tell: (m: ToSite) => void) {
  const [asked, setAsked] = useState<Question[]>([])
  /** The question under way: its turn once it has one, and what ends the listening. */
  const now = useRef<Running | undefined>(undefined)

  const show = (id: string, state: string, done = false) => setAsked((q) => q.map((x) => (x.id === id ? { ...x, state, done } : x)))

  const finish = useCallback((id: string, m: ToSite, state: string) => {
    if (now.current?.id !== id) return
    now.current.quiet.forEach((f) => f())
    now.current = undefined
    show(id, state, true)
    tell(m)
  }, [tell])

  const fail = useCallback((id: string, f: { kind: FailKind; say: string }) => finish(id, { type: 'bw-failed', id, ...f }, f.say), [finish])

  const ask = useCallback(async (id: string, prompt: string) => {
    if (now.current) return tell({ type: 'bw-failed', id, kind: 'busy', say: 'Your subscriptions are still answering the question before this one.' })
    const problem = promptProblem(prompt)
    if (problem) return tell({ type: 'bw-failed', id, kind: 'failed', say: problem })
    const mine: Running = { id, quiet: [] }
    now.current = mine
    setAsked((q) => [...q.slice(-19), { id, prompt, state: 'starting', done: false }])
    let turn: RunTurnResult
    try {
      const run = httpsCallable<unknown, RunTurnResult>(functions, 'runTurn')
      turn = (await run({ prompt, forSite: site, council: askCouncil(), ...(inEea() ? { region: 'eea' } : {}) })).data
    } catch (err) {
      return fail(id, failureOf(err as { message?: string; details?: unknown }))
    }
    mine.turn = turn
    if (mine.stopped) return void cancelTurn(turn)
    const at = `conversations/${turn.cid}/turns/${turn.tid}`
    let doc_: { status?: string; error?: string } | undefined
    let events: Parameters<typeof standing>[1] | undefined
    let said = ''
    /** The turn can say "done" a moment before its last event is here: a failure is told only when it still stands then. */
    let doubt: ReturnType<typeof setTimeout> | undefined
    const look = (sure = false) => {
      if (!events) return
      const s = standing(doc_, events, siteName)
      if (s.at === 'failed') {
        if (sure) return fail(id, { kind: s.kind, say: s.say })
        doubt ??= setTimeout(() => look(true), 2500)
        return
      }
      if (s.at === 'answered') return finish(id, { type: 'bw-answer', id, text: s.text, by: s.by }, `answered by ${s.by}`)
      const line = `${s.plan}|${s.state}`
      if (line === said) return
      said = line
      show(id, s.plan ? `${s.plan} is working on it` : 'starting')
      tell({ type: 'bw-progress', id, plan: s.plan, state: s.state })
    }
    const lost = (e: Error) => fail(id, failureOf(e))
    mine.quiet.push(
      () => clearTimeout(doubt),
      onSnapshot(doc(db, at), (s) => { doc_ = s.data(); look() }, lost),
      onSnapshot(query(collection(db, `${at}/events`), orderBy('seq')), (s) => { events = s.docs.map((d) => d.data()); look() }, lost),
    )
  }, [site, tell, fail, finish])

  const stop = useCallback((id: string) => {
    const mine = now.current
    if (!mine || mine.id !== id) return
    mine.stopped = true
    if (mine.turn) void cancelTurn(mine.turn)
    fail(id, { kind: 'stopped', say: 'Stopped.' })
  }, [fail])

  // Closing the window stops listening; a question under way finishes in the person's own history.
  useEffect(() => () => now.current?.quiet.forEach((f) => f()), [])

  return { asked, ask, stop }
}
