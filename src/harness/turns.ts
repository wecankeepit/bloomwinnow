export const START_MS = 15_000

/** `next(cut)` settles when it is this run's turn, or at once when `cut` aborts, and gives what to call at its first sign of life or its end. None waits longer than `most` for the one before. */
export function turns(most = START_MS): (cut?: AbortSignal) => Promise<() => void> {
  let last: Promise<unknown> = Promise.resolve()
  return async (cut) => {
    const before = last
    let started = () => {}
    const sign = new Promise<void>((go) => (started = go))
    last = before.then(() => {
      let timer: ReturnType<typeof setTimeout>
      return Promise.race([sign, new Promise<void>((go) => (timer = setTimeout(go, most)))]).finally(() => clearTimeout(timer))
    })
    await Promise.race([before, new Promise<void>((go) => (cut?.aborted ? go() : cut?.addEventListener('abort', () => go(), { once: true })))])
    return started
  }
}
