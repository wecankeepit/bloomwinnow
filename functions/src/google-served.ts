/**
 * §14.7 observed rule (contract §14.7): in a turn with a Gemini picture seat, no Google-served
 * model or source runs beside it. The test of "Google-served", pure so the seat pool
 * (pool.ts) can apply it too; bridgeseats.ts re-exports it where the rule is applied to turns.
 */

/** A Google-served model or source: AI Studio and Vertex hosts, and `google/…` models through any host. */
export function googleServed(entryId: string, src?: { host: string; id: string }): boolean {
  if (/^google\//i.test(entryId)) return true
  if (!src) return false
  return src.host === 'aistudio.google.com' || /(^|\.)googleapis\.com$|vertex/i.test(src.host) || /(^|\/)google\//i.test(src.id)
}
