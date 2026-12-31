/** §15.30 the paid settings of a signed-in account, through the one callable `paidSettings`; undefined while PAID_SELF is off, so the keys screen shows nothing of it. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { PAID_SELF, type LimitName, type PaidKind, type PaidSettings } from '../../functions/src/paidself'

type Change = { limit: { name: LimitName; usd: number } } | { key: { id: string; kind: PaidKind; on: boolean } }
export interface PaidControl {
  settings?: PaidSettings
  /** Why the settings could not be read. */
  error?: string
  /** null, or a plain line why not. */
  change: (c: Change) => Promise<string | null>
  reload: () => void
}

/** Dev only, no Firebase: `?paid=new` is a person who has set nothing, `?paid=used` one who uses all three, `?paid=error` a failed read. Use it with `?apikeys=fixture`. */
const FIXTURE = import.meta.env.DEV ? new URLSearchParams(location.search).get('paid') : null
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const none = { speak: false, make: false, decide: false }
let made: PaidSettings =
  FIXTURE === 'used'
    ? {
        limits: { makeUsd: 10, decideUsd: 5 },
        month: { makeUsd: 1.24, makeHeldUsd: 0.3, decideUsd: 0.62 },
        keys: { [A]: { speak: true, make: true, decide: true }, [B]: { speak: true, make: false, decide: false } },
        accounts: { speak: { ready: ['Google', 'fal'], add: '' }, make: { ready: ['OpenRouter', 'fal'], add: '' }, decide: { ready: ['OpenCode Go'], add: '' } },
      }
    : {
        limits: { makeUsd: null, decideUsd: null },
        month: { makeUsd: 0, makeHeldUsd: 0, decideUsd: 0 },
        keys: { [A]: none, [B]: none },
        accounts: {
          speak: { ready: [], add: 'share a key with bloomwinnow in onebrowser: Google, DeepInfra, fal or Fish Audio' },
          make: { ready: ['OpenRouter'], add: '' },
          decide: { ready: [], add: 'share your OpenCode Go key with bloomwinnow in onebrowser' },
        },
      }
async function call(c?: Change): Promise<PaidSettings> {
  if (!FIXTURE) return (await httpsCallable<Change | Record<string, never>, PaidSettings>(functions, 'paidSettings')(c ?? {})).data
  await new Promise((r) => setTimeout(r, 150))
  if (FIXTURE === 'error') throw new Error('internal')
  if (c && 'limit' in c) made = { ...made, limits: { ...made.limits, [c.limit.name]: c.limit.usd } }
  if (c && 'key' in c) made = { ...made, keys: { ...made.keys, [c.key.id]: { ...none, ...made.keys[c.key.id], [c.key.kind]: c.key.on } } }
  return made
}

const line = (e: unknown, failed: string): string => {
  const msg = ((e as { message?: string })?.message ?? '').replace(/ ?\[\d{1,3}\]$/, '').trim()
  return !msg || /^internal$/i.test(msg) ? `${failed}; try again` : msg
}

export function usePaidSettings(uid: string | undefined, anonymous: boolean, keyIds: string): PaidControl | undefined {
  const on = !!FIXTURE || (PAID_SELF && !!uid && !anonymous)
  const [settings, setSettings] = useState<PaidSettings>()
  const [error, setError] = useState<string>()
  const [again, setAgain] = useState(0)
  useEffect(() => {
    setSettings(undefined)
    setError(undefined)
  }, [uid])
  useEffect(() => {
    if (!on) return
    let live = true
    call().then(
      (s) => live && (setSettings(s), setError(undefined)),
      (e) => live && setError(line(e, 'your paid settings could not be read')),
    )
    return () => {
      live = false
    }
  }, [on, uid, keyIds, again])
  const change = useCallback(async (c: Change) => {
    try {
      setSettings(await call(c))
      return null
    } catch (e) {
      return line(e, 'this could not be changed')
    }
  }, [])
  const reload = useCallback(() => setAgain((n) => n + 1), [])
  return useMemo(() => (on ? { ...(settings ? { settings } : {}), ...(error ? { error } : {}), change, reload } : undefined), [on, settings, error, change, reload])
}
