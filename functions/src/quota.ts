/**
 * Daily run quota per uid (run contract §3), counted in users/{uid}.quota.{yyyy-mm-dd} (UTC).
 *   anonymous: 5/day · signed in without an OpenRouter key: 40/day · own key: unlimited (still counted)
 * Runs wholly on the person's own keys or subscriptions (tier 'own-key') are counted apart, in users/{uid}.quotaOwn.{day}, so they use up none of the day's free runs.
 */
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'

export type Tier = 'anonymous' | 'signed-in' | 'own-key'

export const LIMITS: Record<Tier, number> = { anonymous: 5, 'signed-in': 40, 'own-key': Infinity }

export const today = (now = new Date()) => now.toISOString().slice(0, 10)

/**
 * The tier a turn is counted under. A council with any hermes@bloomwinnow peer (secretary
 * included) spends bloomwinnow's Hermes key and Cloud Run compute, so it counts as if the
 * user had no key of their own.
 */
export function tierFor(o: { anonymous: boolean; hasKey: boolean; hermes: boolean }): Tier {
  if (o.anonymous) return 'anonymous'
  return o.hasKey && !o.hermes ? 'own-key' : 'signed-in'
}

/** The plain over-quota message. */
export function overQuota(tier: Tier, hermes: boolean, limit: number = LIMITS[tier]): string {
  // A raised limit (clientsites.ts trial) is named as it is, and no sign-in is offered for what it already passes.
  if (limit > LIMITS[tier] && limit >= LIMITS['signed-in']) return `You've used today's ${limit} test runs for this site. Come back tomorrow (UTC).`
  if (hermes)
    return tier === 'anonymous'
      ? `Hosted agent runs (Hermes and the runner harnesses) are limited to ${limit} a day. Sign in with Google for ${LIMITS['signed-in']} a day.`
      : `Hosted agent runs (Hermes and the runner harnesses) are limited to ${limit} a day. Come back tomorrow (UTC).`
  return tier === 'anonymous'
    ? `You've used today's ${limit} free runs. Sign in with Google for ${LIMITS['signed-in']} a day, or connect OpenRouter for unlimited runs.`
    : `You've used today's ${limit} free runs. Connect OpenRouter for unlimited runs, or come back tomorrow (UTC).`
}

/** Count one run, or throw resource-exhausted with a plain message. */
export async function takeRun(db: Firestore, uid: string, tier: Tier, hermes = false, raised?: number): Promise<number> {
  // `raised`: a site's trial for this visitor (clientsites.ts): the day's runs are the larger of it and the tier's, never fewer.
  const limit = Math.max(LIMITS[tier], raised ?? 0)
  const day = today()
  const ref = db.doc(`users/${uid}`)
  const field = tier === 'own-key' ? 'quotaOwn' : 'quota'
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref)
    const used = Number((snap.get(field) as Record<string, number> | undefined)?.[day] ?? 0)
    if (used >= limit) throw new HttpsError('resource-exhausted', overQuota(tier, hermes, limit), { kind: 'visitor_runs' })
    // Merge keeps other days; old days are left in place (a few bytes each).
    tx.set(ref, { [field]: { [day]: FieldValue.increment(1) } }, { merge: true })
    return used + 1
  })
}
