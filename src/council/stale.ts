/**
 * A page left open across a deploy: its old bundle asks for a chunk the new deploy removed,
 * and the lazy import fails. Each browser words it differently; Vite adds its own for CSS.
 * Where that happens the card says so in one line with a reload control, and never reloads by
 * itself (a turn may be running).
 */
export const STALE_APP = 'the app was updated; reload the page to see this'

const STALE = [
  /Failed to fetch dynamically imported module/i, // Chrome, Edge
  /error loading dynamically imported module/i, // Firefox
  /Importing a module script failed/i, // Safari
  /Unable to preload CSS for/i, // Vite's preload helper
]

/** The error (or the text a card kept of it) is a lazy import whose chunk is gone. */
export function isStaleChunk(e: unknown): boolean {
  const text = typeof e === 'string' ? e : e instanceof Error ? e.message : (e as { message?: unknown })?.message
  return typeof text === 'string' && STALE.some((r) => r.test(text))
}
