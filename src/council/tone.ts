/**
 * A short, quiet tone when a final answer is in, for a reader in another tab or program (run contract §5).
 * Two notes made in the browser: no file is loaded. A browser lets a page sound only after the reader has
 * pressed something in it, so it is armed by sending a prompt, or by any press while one runs; without that it stays silent.
 */
/** The little of the browser's AudioContext this needs, in its own words so that it is tested without a browser. */
interface Param { setValueAtTime(v: number, t: number): unknown; linearRampToValueAtTime(v: number, t: number): unknown; exponentialRampToValueAtTime(v: number, t: number): unknown }
interface Gain { gain: Param; connect(to: never): unknown }
interface Note { frequency: { value: number }; connect(to: never): unknown; start(t: number): void; stop(t: number): void }
export interface ToneAudio { state: string; currentTime: number; destination: unknown; resume(): Promise<void>; createOscillator(): Note; createGain(): Gain }

let audio: ToneAudio | undefined

/** Call it from a press or a key. */
export function armTone(make: () => ToneAudio = () => new (globalThis as unknown as { AudioContext: new () => ToneAudio }).AudioContext()) {
  try {
    audio ??= make()
    if (audio.state !== 'running') void audio.resume().catch(() => {})
  } catch {
    // no sound on this device: the page says it in words anyway
  }
}

const NOTES = [{ hz: 659.25, at: 0 }, { hz: 880, at: 0.14 }]
const LOUD = 0.08
const LASTS = 0.45
/** A sound the browser held back this long comes too late to mean anything. */
const LATE_MS = 2_000

export async function playTone(now: () => number = Date.now): Promise<boolean> {
  const a = audio
  if (!a) return false
  const asked = now()
  try {
    if (a.state !== 'running') await a.resume()
    if (now() - asked > LATE_MS) return false
    for (const n of NOTES) {
      const from = a.currentTime + 0.02 + n.at
      const note = a.createOscillator()
      const gain = a.createGain()
      note.frequency.value = n.hz
      gain.gain.setValueAtTime(0, from)
      gain.gain.linearRampToValueAtTime(LOUD, from + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, from + LASTS)
      note.connect(gain as never)
      gain.connect(a.destination as never)
      note.start(from)
      note.stop(from + LASTS)
    }
    return true
  } catch {
    return false
  }
}
