/**
 * §15.26 speech: the job (`speakJobs/{id}`, Functions only). It keeps §15.25's rules for a paid make, in a collection of its own:
 *
 *   startSpeak   refuses in words, or writes the job WITH the month's reservation in one transaction. Nothing has been sent yet.
 *   runSpeak     the trigger on the new job claims the one start, asks the voice service, stores the file and ends the job. A service is never asked twice for one requestId.
 *   readSpeak    the job as a caller reads it, waiting up to `seconds` for it to end, with an hour's link to the file.
 *   speakPass    checkLongRuns' pass: ends the jobs whose start or trigger was lost, and takes expired links back.
 *
 * The money is the same monthly figure as the makes (`makeMonths`, MAKE_MONTH_USD). The text, the voice id and the style are dropped when the job ends, however it ends.
 */
import { createHash } from 'node:crypto'
import { Timestamp, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { logger } from 'firebase-functions'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'
import type { ApiCaller } from './apikeys.js'
import { SPEAK } from './frontdoor.js'
import { CLAIM_MS, FILE_KEEP_MS, JOB_KEEP_MS, LINK_MS, MAKE_OPEN, MakeRefused, fileLink, firestoreJobStore, iso, jobIdOf, makeDeps, monthDocId, monthLimit, takeLinkBack, type JobStore, type MakeDeps, type MakeError, type MakeFile, type MakeStatus } from './makejob.js'
import { Log, checkJob, download, notStarted, pcmToWav, submitMedia } from './mediawire.js'
import { sealSecretOpt, sealSecretValue, spendRow, type PaidKey } from './paidkey.js'
import { howToAllow, stopBeforeSend } from './paidlimits.js'
import { PAYMENTS_PROFILE } from './payg.js'
import { readProfile } from './sealed.js'
import { resolveSpeakKey, speakPayer } from './speakkey.js'
import { NO_SUB_SPEECH, NO_SUB_SPEECH_WHY, VOICE_MODELS, deepinfraAnswer, falFields, geminiAnswer, geminiCost, sniffAudio, speakPrice, speakRequest, usdPer1kChars, wavSeconds, type SpeakAnswer, type SpeakAsk, type SpeakProvider } from './speak.js'
import { safeText } from './video.js'

/** The longest one voice service is waited for, and the trigger's own time over it (reading the key, storing the file). */
export const SPEAK_CALL_MS = 240_000
export const SPEAK_TIMEOUT_S = 300
/** A claimed start still open this long after is lost: its trigger is over. */
export const SPEAK_LOST_MS = SPEAK_TIMEOUT_S * 1000 + 60_000
/** A job no trigger has claimed after this long is ended unsent. */
export const SPEAK_UNSENT_MS = 120_000
/** 4,000 characters of WAV are about 15 MB. */
export const SPEAK_FILE_MAX_BYTES = 40 * 1024 * 1024
const PASS_JOBS = 25

export interface SpeakJob {
  uid: string
  keyId: string
  label?: string
  requestId: string
  fp: string
  model: string
  /** What was asked, kept only while the job is open. */
  text?: string
  voiceId?: string
  style?: string
  voice?: string
  chars: number
  capUsd?: number
  estimateUsd: number
  basis: string
  /** What the month holds for this job now (makejob.ts `reservedUsd`). */
  reservedUsd: number
  status: MakeStatus
  createdAt: number
  updatedAt: number
  start?: { at: number }
  dueAt?: number
  claimUntil?: number
  file?: MakeFile
  fileGoneAt?: number
  link?: { until: number }
  costUsd?: number
  /** `usage`: the service's reported tokens at our dated rate; `estimate`: our rate times the text. */
  costFrom?: 'usage' | 'estimate'
  paidWith?: { via: 'stored' | 'sealed'; accountId?: string }
  error?: MakeError
  expireAt: Timestamp
}

type Patch = Partial<Record<keyof SpeakJob, unknown>>

export interface SpeakDeps {
  store: JobStore<SpeakJob>
  blobs: MakeDeps['blobs']
  revoke: MakeDeps['revoke']
  fetchImpl: typeof fetch
  keys: (uid: string, provider: SpeakProvider, budgetUsd: number) => Promise<PaidKey>
  /** For the list of voices: why no key would pay for this service now, or undefined. Opens no key. */
  noKey: (uid: string) => Promise<(provider: SpeakProvider) => string | undefined>
  /** §15.30 as MakeDeps: the month's limit, and why a job may no longer be sent. */
  limit?: MakeDeps['limit']
  stop?: (job: { uid: string; keyId: string }, monthDoc: string, free: boolean) => Promise<string | undefined>
  now: () => number
  warn: MakeDeps['warn']
  probe?: MakeDeps['probe']
  sleep: (ms: number) => Promise<void>
}

export function speakDeps(db: Firestore, o: Partial<SpeakDeps> = {}): SpeakDeps {
  const m = makeDeps(db)
  const readSecrets = async (uid: string) => (await db.doc(`users/${uid}/private/secrets`).get()).data()
  return {
    store: firestoreJobStore<SpeakJob>(db, 'speakJobs'),
    blobs: m.blobs,
    revoke: m.revoke,
    fetchImpl: m.fetchImpl,
    keys: (uid, provider, usd) => resolveSpeakKey({ db, readSecrets, secret: sealSecretValue, now: Date.now }, uid, provider, usd),
    noKey: async (uid) => {
      const [secrets, profile] = await Promise.all([readSecrets(uid), PAYMENTS_PROFILE ? readProfile(db, uid) : undefined])
      return (provider) => {
        const p = speakPayer(profile, secrets, provider)
        return 'why' in p ? p.why : undefined
      }
    },
    limit: m.limit,
    stop: (job, monthDoc, free) => stopBeforeSend(db, 'speak', job, monthDoc, free),
    now: Date.now,
    warn: m.warn,
    probe: m.probe,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    ...o,
  }
}

const notAllowed = () => `this API key may not use the voice services: ${howToAllow()}`

const fingerprint = (a: SpeakAsk) => createHash('sha256').update(JSON.stringify([a.model, a.name ?? null, a.id ?? null, a.style ?? null, a.text, a.capUsd ?? null]), 'utf8').digest('hex').slice(0, 24)
/** Apart from a make's: the same requestId on a video and on a text are two jobs. */
export const speakIdOf = (uid: string, requestId: string) => jobIdOf(uid, `speak|${requestId}`)

export async function startSpeak(d: SpeakDeps, caller: Pick<ApiCaller, 'uid' | 'id' | 'label' | 'speak'>, ask: SpeakAsk): Promise<{ id: string; job: SpeakJob; again: boolean }> {
  if (caller.speak !== true) throw new MakeRefused('permission-denied', notAllowed())
  const id = speakIdOf(caller.uid, ask.requestId)
  const fp = fingerprint(ask)
  const same = (job: SpeakJob) => {
    if (job.fp !== fp) throw new MakeRefused('already-exists', 'this requestId was used for a different text or voice; a new text needs a new requestId (nothing was sent)')
    return { id, job, again: true }
  }
  const seen = await d.store.get(id)
  if (seen) return same(seen)
  const now = d.now()
  const price = speakPrice(ask.model, ask.text, ask.style, now)
  if (!price.ok) throw new MakeRefused('failed-precondition', price.why)
  if (ask.capUsd !== undefined && price.budgetUsd > ask.capUsd) throw new MakeRefused('invalid-argument', `reading this text could cost up to $${price.budgetUsd}, over your spend.capUsd of $${ask.capUsd} (${price.basis}); nothing was sent`)
  const paid = price.budgetUsd > 0
  const limitUsd = await monthLimit(d, caller.uid)
  if (paid && limitUsd === undefined) throw new MakeRefused('resource-exhausted', "the account's monthly figure for paid makes is not set, so no paid voice can be used")
  const why = (await d.noKey(caller.uid))(VOICE_MODELS[ask.model]!.provider)
  if (why) throw new MakeRefused('failed-precondition', why)
  const job: SpeakJob = {
    uid: caller.uid,
    keyId: caller.id.slice(0, 12),
    ...(caller.label ? { label: caller.label.slice(0, 64) } : {}),
    requestId: ask.requestId,
    fp,
    model: ask.model,
    text: ask.text,
    ...(ask.name ? { voice: ask.name } : {}),
    ...(ask.id ? { voiceId: ask.id } : {}),
    ...(ask.style ? { style: ask.style } : {}),
    chars: ask.text.length,
    ...(ask.capUsd !== undefined ? { capUsd: ask.capUsd } : {}),
    estimateUsd: price.estimateUsd,
    basis: price.basis,
    reservedUsd: price.budgetUsd,
    status: 'queued',
    createdAt: now,
    updatedAt: now,
    dueAt: now + SPEAK_UNSENT_MS,
    expireAt: Timestamp.fromMillis(now + JOB_KEEP_MS),
  }
  // A voice that costs nothing is not held to the month's figure, even when the month is spent.
  const made = await d.store.create(id, job, { doc: monthDocId(caller.uid, now), limitUsd: paid ? limitUsd! : Number.POSITIVE_INFINITY })
  if (made.result === 'exists') return same(made.job)
  if (made.result === 'day_cap') throw new MakeRefused('resource-exhausted', `this account has started its ${made.max} texts for today; it can start more after 00:00 UTC (nothing was sent)`)
  if (made.result === 'month_cap') throw new MakeRefused('resource-exhausted', `this account's paid makes this month (UTC) come to $${made.spentUsd} counting what is reserved; this text's $${job.reservedUsd} would pass the monthly figure of $${made.limitUsd ?? limitUsd}; nothing was sent`)
  return { id, job, again: false }
}

const ended = (d: Pick<SpeakDeps, 'now'>, p: Patch): Patch => ({ ...p, text: undefined, voiceId: undefined, style: undefined, dueAt: undefined, claimUntil: undefined, updatedAt: d.now() })

/** An end nothing was billed for: the reservation goes back. */
const endUnbilled = (d: SpeakDeps, id: string, job: SpeakJob, code: string, message: string) =>
  d.store.settle(id, ended(d, { status: 'refused', error: { code, message, mayBeBilled: false }, costUsd: 0, costFrom: 'estimate', reservedUsd: 0 }), -job.reservedUsd, monthDocId(job.uid, job.createdAt))

/** An end the service may bill for: `costUsd` when its own count says it, else the whole reservation stays counted. */
async function endFailed(d: SpeakDeps, id: string, job: SpeakJob, code: string, message: string, costUsd?: number): Promise<void> {
  const cost = costUsd ?? job.reservedUsd
  const did = await d.store.settle(id, ended(d, { status: 'failed', error: { code, message, mayBeBilled: cost > 0 }, costUsd: cost, costFrom: costUsd !== undefined ? 'usage' : 'estimate', reservedUsd: cost, ...(job.paidWith ? { paidWith: job.paidWith } : {}) }), cost - job.reservedUsd, monthDocId(job.uid, job.createdAt))
  if (did) await spend(d, id, job, cost)
}

/** §16.3 a spend row where a key onebrowser shares paid (a stored key has no payments account to name). Never throws. */
async function spend(d: SpeakDeps, id: string, job: SpeakJob, costUsd: number, usage?: { prompt?: number; completion?: number }): Promise<void> {
  if (job.paidWith?.via !== 'sealed' || !job.paidWith.accountId || !(costUsd > 0)) return
  const { provider, model } = VOICE_MODELS[job.model]!
  try {
    await d.store.addSpend(job.uid, `speak-${id}`, spendRow({ at: d.now(), accountId: job.paidWith.accountId, provider: provider === 'fish' ? 'other:Fish Audio' : provider, model, ...(usage ? { usage } : {}), estimateUsd: costUsd, requestId: `speak-${id}`, step: 'speak' }))
  } catch (e) {
    d.warn('speech spend row write failed', { job: id.slice(0, 8), error: (e as Error).message })
  }
}

type Said = SpeakAnswer & { /** The service refused the request before doing it (a 4xx). */ refused?: string }

/** One question to the voice service, never repeated. */
async function say(d: SpeakDeps, job: SpeakJob, key: string): Promise<Said> {
  const m = VOICE_MODELS[job.model]!
  const ask = { text: job.text!, model: job.model, ...(job.voice ? { name: job.voice } : {}), ...(job.voiceId ? { id: job.voiceId } : {}), ...(job.style ? { style: job.style } : {}) }
  const signal = AbortSignal.timeout(SPEAK_CALL_MS)
  // What a service writes back could repeat what was sent: only its short message is kept, never the key or the text.
  const words = (s: string) => safeText(s.split(key).join('…'), 200)
  try {
    if (m.provider === 'fal') {
      const sub = await submitMedia({ provider: 'fal', model: m.model, prompt: ask.text, promptField: 'text', key, signal, fetchImpl: d.fetchImpl, fields: falFields(ask) })
      if (!sub.ok) return sub.refused ? { refused: words(sub.error) } : { why: words(sub.error) }
      const { statusUrl, resultUrl } = sub.job
      if (![statusUrl, resultUrl].every((u) => u && /^https:\/\/(queue\.)?fal\.run\//.test(u))) return { why: 'fal named an address bloomwinnow does not follow' }
      const log = new Log()
      for (let wait = 700; !signal.aborted; wait = Math.min(wait * 1.4, 4_000)) {
        await d.sleep(wait)
        const c = await checkJob(sub.job, key, { fetchImpl: d.fetchImpl, maxBytes: SPEAK_FILE_MAX_BYTES, signal, log })
        if (c.state === 'running') continue
        if (c.state === 'failed') return { why: words(c.error) }
        const f = c.files.find((x) => x.kind === 'audio')
        if (!f?.url) return { why: 'fal finished with no audio file' }
        const got = await download(d.fetchImpl, f.url, {}, { signal, maxBytes: SPEAK_FILE_MAX_BYTES } as Parameters<typeof download>[3], log)
        return got.bytes ? { bytes: got.bytes } : { why: `fal made the audio but its file could not be fetched (${words(got.error ?? 'no file')})` }
      }
      return { why: `no audio after ${SPEAK_CALL_MS / 60_000} minutes` }
    }
    const r = speakRequest(ask, key)
    const res = await d.fetchImpl(r.url, { method: 'POST', headers: r.headers, body: JSON.stringify(r.body), signal })
    if (!res.ok) {
      const said = words(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 400)}`)
      return notStarted(res.status) ? { refused: said } : { why: said }
    }
    if (m.provider === 'fish') return { bytes: Buffer.from(await res.arrayBuffer()) }
    const j: unknown = await res.json()
    return m.provider === 'google' ? geminiAnswer(j) : deepinfraAnswer(j)
  } catch (e) {
    return { why: signal.aborted ? `no audio after ${SPEAK_CALL_MS / 60_000} minutes` : words(`network: ${(e as Error).message}`) }
  }
}

/** The one run of a job: claimed once, asked once. */
export async function runSpeak(d: SpeakDeps, id: string): Promise<void> {
  if (!(await d.store.claimStart(id, d.now()))) return
  await d.store.patch(id, { dueAt: d.now() + SPEAK_LOST_MS })
  const job = await d.store.get(id)
  if (!job || job.text === undefined) return
  const m = VOICE_MODELS[job.model]
  if (!m) return void (await endUnbilled(d, id, job, 'voice_gone', 'this voice is no longer offered; nothing was sent'))
  const stop = await d.stop?.(job, monthDocId(job.uid, job.createdAt), m.tier === 'free')
  if (stop) return void (await endUnbilled(d, id, job, 'switched_off', stop))
  const key = await d.keys(job.uid, m.provider, job.reservedUsd)
  if (!key.ok) return void (await endUnbilled(d, id, job, 'key_unavailable', key.why))
  job.paidWith = key.from === 'sealed' ? { via: 'sealed', accountId: key.accountId } : { via: 'stored' }
  const got = await say(d, job, key.key)
  if (got.refused) return void (await endUnbilled(d, id, job, 'voice_refused', `${m.title} refused it (${got.refused}); nothing was made`))
  const cost = got.tokensOut !== undefined ? geminiCost(job.model, got.tokensIn ?? 0, got.tokensOut, job.createdAt) : undefined
  let bytes = got.bytes
  // Google answers with a WAV, or, as its older voices did, headerless PCM that says its rate.
  if (bytes?.length && got.mime && /^audio\/(l16|pcm)/i.test(got.mime)) bytes = pcmToWav(bytes, Number(/rate=(\d+)/.exec(got.mime)?.[1]) || 24_000)
  if (!bytes?.length) return endFailed(d, id, job, 'no_audio', `${m.title}: ${got.why ?? 'it returned no audio'}; it was not asked again`, cost)
  const kind = sniffAudio(bytes)
  if (!kind || bytes.length > SPEAK_FILE_MAX_BYTES) return endFailed(d, id, job, 'not_audio', `what ${m.title} returned is not a WAV or MP3 file bloomwinnow can keep (${bytes.length} bytes)`, cost)
  const path = `artifacts/${job.uid}/speak/${id}.${kind.ext}`
  try {
    await d.blobs.save(path, bytes, kind.mime)
  } catch (e) {
    d.warn('speech file not stored', { job: id.slice(0, 8), error: (e as Error).message })
    return endFailed(d, id, job, 'not_stored', 'the audio was made but could not be stored', cost)
  }
  const seconds = kind.ext === 'wav' ? wavSeconds(bytes) : (await d.probe?.(bytes, kind.ext).catch(() => undefined))?.durationS
  const costUsd = cost ?? job.estimateUsd
  const at = d.now()
  const file: MakeFile = { path, bytes: bytes.length, mime: kind.mime, sha256: createHash('sha256').update(bytes).digest('hex'), ...(seconds !== undefined ? { seconds: Math.round(seconds * 100) / 100 } : {}), storedAt: at, expiresAt: at + FILE_KEEP_MS }
  const did = await d.store.settle(id, ended(d, { status: 'done', file, costUsd, costFrom: cost !== undefined ? 'usage' : 'estimate', reservedUsd: costUsd, paidWith: job.paidWith }), costUsd - job.reservedUsd, monthDocId(job.uid, job.createdAt))
  if (did) await spend(d, id, job, costUsd, got.tokensOut !== undefined ? { prompt: got.tokensIn ?? 0, completion: got.tokensOut } : undefined)
}

/** Fires once for each new job; a second delivery finds the start claimed and sends nothing. */
export const runSpeakAsk = onDocumentCreated({ document: 'speakJobs/{id}', region: 'us-central1', timeoutSeconds: SPEAK_TIMEOUT_S, memory: '512MiB', retry: false, ...sealSecretOpt() }, async (event) => {
  if (!SPEAK) return
  await runSpeak(speakDeps(getFirestore()), event.params.id)
})

// ---------------------------------------------------------------- the pass

export async function speakPass(d: SpeakDeps): Promise<{ looked: number; lost: number; links: number }> {
  const out = { looked: 0, lost: 0, links: 0 }
  for (const { id } of await d.store.due(d.now(), PASS_JOBS)) {
    const job = await d.store.claim(id, d.now(), CLAIM_MS)
    if (!job) continue
    out.looked++
    try {
      if (job.status === 'queued') {
        await endUnbilled(d, id, job, 'not_started', 'bloomwinnow did not get to this text in time; nothing was sent, and a new requestId asks again')
        out.lost++
      } else if (job.status === 'running') {
        // The claim that made it running set `dueAt` past the trigger's own time, so nothing is still at work on it (a claim that died before that has the queued time, and waits here).
        if (job.start && d.now() - job.start.at < SPEAK_LOST_MS) await d.store.patch(id, { dueAt: job.start.at + SPEAK_LOST_MS, claimUntil: undefined })
        else {
          await endFailed(d, id, job, 'start_lost', 'the text was sent but the answer was never recorded; it may have been billed, and it was not sent again')
          out.lost++
        }
      } else {
        await takeLinkBack(d, id, job)
        out.links++
      }
    } catch (e) {
      logger.warn('speech pass failed', { job: id.slice(0, 8), error: (e as Error).message })
    }
  }
  return out
}

// ---------------------------------------------------------------- the read

const POLL_MS = 700

/** Another account's job, or none, is "no such speech". */
export async function readSpeak(d: SpeakDeps, uid: string, id: string, seconds = 0): Promise<Record<string, unknown>> {
  let job = /^[a-f0-9]{32}$/.test(id) ? await d.store.get(id) : undefined
  if (!job || job.uid !== uid) throw new MakeRefused('not-found', 'no such speech')
  const until = d.now() + seconds * 1000
  while (MAKE_OPEN.includes(job.status) && d.now() < until) {
    await d.sleep(Math.min(POLL_MS, Math.max(1, until - d.now())))
    job = (await d.store.get(id)) ?? job
  }
  return speakView(id, job, await fileLink(d, id, job))
}

export function speakView(id: string, job: SpeakJob, o: { url?: string; linkUntil?: number; goneAt?: number } = {}): Record<string, unknown> {
  const finished = !MAKE_OPEN.includes(job.status)
  const f = job.file
  return {
    speak_id: id,
    read: `/v1/ask/speech/${id}`,
    status: job.status,
    finished,
    requestId: job.requestId,
    answeredBy: job.model,
    ...(job.voice ? { voice: job.voice } : {}),
    chars: job.chars,
    ...(f && o.goneAt === undefined ? { audio: { ...(o.url ? { url: o.url, linkExpiresAt: iso(o.linkUntil!) } : {}), mime: f.mime, bytes: f.bytes, sha256: f.sha256, ...(f.seconds !== undefined ? { durationS: f.seconds } : {}), expiresAt: iso(f.expiresAt) } } : {}),
    ...(o.goneAt !== undefined ? { fileGone: { at: iso(o.goneAt), note: `the audio is no longer stored (it is kept ${FILE_KEEP_MS / 86_400_000} days)` } } : {}),
    ...(job.error ? { error: job.error } : {}),
    estimateUsd: job.estimateUsd,
    ...(job.capUsd !== undefined ? { capUsd: job.capUsd } : {}),
    basis: job.basis,
    ...(job.costUsd !== undefined ? { costUsd: job.costUsd, costFrom: job.costFrom } : {}),
    createdAt: iso(job.createdAt),
    updatedAt: iso(job.updatedAt),
  }
}

/** GET /v1/voices: every voice, what it costs, and whether this key could use it now. No key is opened and nothing is sent. */
export async function listVoices(d: SpeakDeps, caller: Pick<ApiCaller, 'uid' | 'speak'>): Promise<Record<string, unknown>> {
  const now = d.now()
  const noKey = await d.noKey(caller.uid)
  const spent = await d.store.monthUsd(monthDocId(caller.uid, now))
  const limitUsd = await monthLimit(d, caller.uid)
  return {
    onSubscriptions: { available: false, reason: NO_SUB_SPEECH, why: NO_SUB_SPEECH_WHY },
    voices: Object.entries(VOICE_MODELS).map(([id, m]) => {
      const usd = usdPer1kChars(id, now)
      const why = caller.speak !== true ? notAllowed() : usd === undefined ? `bloomwinnow's price for it was read on ${m.read} and must be read again` : m.tier === 'paid' && (limitUsd === undefined || spent >= limitUsd) ? "the account's monthly figure for paid makes is spent or not set" : noKey(m.provider)
      return { id, title: m.title, tier: m.tier, ...(usd !== undefined ? { usdPer1kChars: usd } : {}), voices: m.voices, ...(m.takesId ? { takesId: m.takesId } : {}), ...(m.takesStyle ? { takesStyle: true } : {}), ...(m.note ? { note: m.note } : {}), available: !why, ...(why ? { why } : {}) }
    }),
    month: { spentUsd: spent, ...(limitUsd !== undefined ? { limitUsd } : {}) },
    link: `a link to the audio lasts ${LINK_MS / 3_600_000} hour; reading the ask again gives a new one`,
  }
}
