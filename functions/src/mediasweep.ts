import { FieldValue, Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { ArtifactSink, LIMITS, storageBlobs, type Blobs } from './artifacts.js'
import { defaultValue, keyForTurn } from './keyring.js'
import { storeMedia } from './media-store.js'
import { checkJob, orCost, type MediaFile, type MediaJob } from './mediawire.js'
import type { ChatMedia } from './oaistream.js'
import type { Turn } from './run-types.js'
import { wakeDeadLegs, wakeDueTurns } from './run.js'
import { dispatch, ownerIdle } from './bridgeseats.js'
import { findSecret } from './secrets.js'
import { paidKeyForCall, recordSpend, sealSecretValue, sealSecrets, type PaidKey } from './paidkey.js'

const OPENROUTER_KEY = defineSecret('OPENROUTER_KEY')

export interface MediaJobRecord {
  kind: 'result' | 'cost'
  event: string
  uid: string
  cid: string
  tid: string
  eid: string
  peerId: string
  anonymous: boolean
  payer: 'user' | 'bloomwinnow'
  provider: 'openrouter' | 'fal'
  /** The job was started with the fal key onebrowser shares (its sealed copy), not one stored here: it is looked at with that key, and its cost goes in a spend row (§16.3). */
  sealed?: boolean
  model?: string
  step?: string
  job?: MediaJob
  generationId?: string
  createdAt: number
  giveUpAt: number
  lastCheckAt?: number
  lastStatus?: string
  /** §13.8: a generator seat's synthesis generation; when it lands it becomes Turn.synthesis (#1 stood meanwhile). */
  synthesis?: { writerPeerId: string; model: string; brief: { text: string; eventId: string; model: string } }
}

export interface SweepDeps {
  db: Firestore
  blobs: Blobs
  fetchImpl?: typeof fetch
  now?: () => number
  /** bloomwinnow's OpenRouter key (":free" seats). */
  systemKey: () => string
  /** The turn owner's own default key for a kind; undefined when they hold none (or are anonymous). */
  userKey: (uid: string, kind: 'openrouter' | 'fal', anonymous: boolean, sealed: boolean) => Promise<string | PaidKey | undefined>
}

export interface SweepCounts {
  checked: number
  stored: number
  failed: number
  expired: number
  waiting: number
  costs: number
}

const statusLine = (text: string) => ({ kind: 'status', at: Timestamp.now(), text })

async function settleTurn(db: Firestore, r: MediaJobRecord, outcome: 'stored' | 'failed' | 'expired') {
  const tref = db.doc(`conversations/${r.cid}/turns/${r.tid}`)
  await db.runTransaction(async (tx) => {
    const t = (await tx.get(tref)).data() as Turn | undefined
    if (!t?.generating?.length) return
    tx.update(tref, { generating: t.generating.map((g) => (g.eventId === r.eid ? { ...g, outcome } : g)) })
  })
}

/** One pass over mediaJobs. Never throws for one record; a failed record is retried next pass. */
export async function sweepOnce(d: SweepDeps, limit = 40): Promise<SweepCounts> {
  const now = d.now ?? Date.now
  const counts: SweepCounts = { checked: 0, stored: 0, failed: 0, expired: 0, waiting: 0, costs: 0 }
  const snap = await d.db.collection('mediaJobs').orderBy('createdAt').limit(limit).get()
  for (const doc of snap.docs) {
    const r = doc.data() as MediaJobRecord
    const eref = d.db.doc(r.event)
    counts.checked++
    try {
      // The conversation was deleted: nothing to deliver to, and nothing to keep paying attention to.
      if (!(await eref.get()).exists) {
        await doc.ref.delete()
        continue
      }
      const got = r.payer === 'bloomwinnow' ? d.systemKey() : await d.userKey(r.uid, r.provider, r.anonymous, r.sealed === true)
      const paid = typeof got === 'object' ? got : undefined
      const key = typeof got === 'object' ? (got.ok ? got.key : undefined) : got
      const expired = now() >= r.giveUpAt

      if (r.kind === 'cost') {
        const cost = key && r.generationId ? await orCost(d.fetchImpl ?? fetch, key, r.generationId, 1) : undefined
        if (cost !== undefined) {
          await eref.update({ 'response.usage': { prompt: 0, completion: 0, cost }, costLookup: FieldValue.delete(), trace: FieldValue.arrayUnion(statusLine(`cost $${cost} (looked up later)`)) })
          await doc.ref.delete()
          counts.costs++
        } else if (expired) {
          await eref.update({ costLookup: FieldValue.delete(), trace: FieldValue.arrayUnion(statusLine('the provider reported no cost within 30 minutes')) })
          await doc.ref.delete()
        }
        continue
      }

      const job = r.job!
      if (!key) {
        if (expired) {
          await eref.update({ status: 'error', error: 'the result could not be fetched: your key is no longer available', late: { outcome: 'expired', at: Timestamp.now(), note: 'no key to fetch the result with' } })
          await settleTurn(d.db, r, 'expired')
          await doc.ref.delete()
          counts.expired++
        }
        continue
      }
      const limits = LIMITS[r.anonymous ? 'anonymous' : 'user']
      const c = await checkJob(job, key, { ...(d.fetchImpl ? { fetchImpl: d.fetchImpl } : {}), maxBytes: limits.perArtifact })
      if (c.state === 'running') {
        if (!expired) {
          await doc.ref.update({ lastCheckAt: now(), lastStatus: c.status })
          counts.waiting++
          continue
        }
        let note = `no result ${Math.round((now() - job.submittedAt) / 60_000)} min after submit (${c.status})`
        if (job.provider === 'fal' && job.cancelUrl) {
          try {
            const x = await (d.fetchImpl ?? fetch)(job.cancelUrl, { method: 'PUT', headers: { Authorization: `Key ${key}` }, signal: AbortSignal.timeout(10_000) })
            note += `; cancel → ${x.status}`
          } catch {
            note += '; cancel failed'
          }
        } else if (job.provider === 'openrouter') note += '; OpenRouter has no cancel for video jobs, so it may still bill'
        await eref.update({ status: 'error', error: note, late: { outcome: 'expired', at: Timestamp.now(), note }, trace: FieldValue.arrayUnion(statusLine(note)) })
        await settleTurn(d.db, r, 'expired')
        await doc.ref.delete()
        counts.expired++
        continue
      }
      if (c.state === 'failed') {
        await eref.update({ status: 'error', error: c.error, late: { outcome: 'failed', at: Timestamp.now(), note: c.error }, trace: FieldValue.arrayUnion(statusLine(c.error)) })
        await settleTurn(d.db, r, 'failed')
        await doc.ref.delete()
        counts.failed++
        continue
      }
      // Finished: store what it made on its own event (a store failure is recorded per file, never regenerated).
      const sink = new ArtifactSink({ uid: r.uid, cid: r.cid, tid: r.tid, eid: r.eid, anonymous: r.anonymous, blobs: d.blobs })
      const media: ChatMedia[] = c.files.map((f: MediaFile) => ({
        kind: f.kind,
        ...(f.bytes ? { bytes: f.bytes } : {}),
        ...(f.url !== undefined ? { url: f.url } : {}),
        ...(f.mime ? { mime: f.mime } : {}),
        name: f.name,
        how: f.bytes && !f.url ? 'inline' : 'url',
        from: job.provider === 'fal' ? 'fal.media' : 'openrouter.ai',
      }))
      await storeMedia(sink, media)
      const artifacts = await sink.settle()
      const kept = artifacts.filter((a) => !a.lost).length
      const note = `${c.note}; ${kept} of ${artifacts.length} stored, ${Math.round((now() - job.submittedAt) / 1000)} s after submit`
      await eref.update({
        status: kept || c.text ? 'ok' : 'error',
        ...(kept || c.text ? {} : { error: 'the late result had no file that could be stored' }),
        'response.text': c.text,
        'response.artifacts': artifacts,
        ...(c.cost !== undefined ? { 'response.usage': { prompt: 0, completion: 0, cost: c.cost } } : {}),
        receivedAt: Timestamp.now(),
        late: { outcome: 'stored', at: Timestamp.now(), note },
        trace: FieldValue.arrayUnion(statusLine(`late result: ${note}`)),
      })
      await recordSpend(d.db, r.uid, paid, { id: `${r.eid}-late`, model: r.model ?? 'fal', step: r.step ?? 'respond', requestId: r.event, result: { ok: true, ...(c.cost !== undefined ? { usage: { cost: c.cost } } : {}) }, at: now() })
      await settleTurn(d.db, r, 'stored')
      if (r.synthesis && (kept || c.text)) {
        // The late synthesis replaces the standing rank-1 output.
        await d.db.doc(`conversations/${r.cid}/turns/${r.tid}`).update({
          synthesis: { text: c.text, writerPeerId: r.synthesis.writerPeerId, model: r.synthesis.model, eventId: r.eid, ...(artifacts.length ? { artifacts } : {}), brief: r.synthesis.brief },
          stands: FieldValue.delete(),
        })
      }
      await doc.ref.delete()
      counts.stored++
    } catch (e) {
      console.warn(`media sweep ${doc.id}: ${(e as Error).message}; retried next pass`)
    }
  }
  return counts
}

const readSecrets = async (uid: string) => (await getFirestore().doc(`users/${uid}/private/secrets`).get()).data()

/** Every five minutes: late media results and speech costs (the second scheduler job; three are free). */
export const sweepMedia = onSchedule({ schedule: 'every 5 minutes', timeZone: 'UTC', secrets: [OPENROUTER_KEY, ...sealSecrets()], timeoutSeconds: 300, memory: '1GiB', retryCount: 0 }, async () => {
  const db = getFirestore()
  const counts = await sweepOnce({
    db,
    blobs: storageBlobs(),
    systemKey: () => OPENROUTER_KEY.value(),
    userKey: async (uid, kind, anonymous, sealed) => {
      if (kind === 'openrouter') return anonymous ? undefined : defaultValue((await readSecrets(uid))?.openrouter)
      // Looking is not starting: no cap, or the cap this very job reached would keep us from what was paid for.
      if (sealed) return paidKeyForCall({ db, secret: sealSecretValue }, { uid, provider: 'fal', stored: undefined, label: findSecret('fal')?.label ?? 'fal.ai key', purpose: 'list' })
      const k = await keyForTurn(readSecrets, { uid, anonymous }, 'fal', findSecret('fal')?.label ?? 'fal.ai key')
      return k.ok ? k.key : undefined
    },
  })
  if (counts.checked) console.log('media sweep', counts)
  // §14.3: each owner with bridge requests: expire what is overdue, open the next queued one.
  for (const d of (await db.collection('bridgeOwners').limit(50).get()).docs) {
    const uid = d.id
    await dispatch(db, uid).catch(() => undefined)
    await ownerIdle(db, uid).catch(() => false)
  }
  // §14.4: parked turns whose wakeAt has passed get their next leg (it fails what is overdue);
  // one stuck in 'waking' is woken again.
  const woke = await wakeDueTurns(db)
  if (woke.again || woke.ended) console.log('turns woken again', woke)
  // §14.4: a leg killed outright (out of memory, a lost instance) leaves its turn running: woken once.
  const dead = await wakeDeadLegs(db)
  if (dead.woken || dead.ended) console.log('turns whose leg died', dead)
})
