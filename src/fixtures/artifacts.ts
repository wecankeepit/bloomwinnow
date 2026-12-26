/**
 * Outputs as text plus artifacts (run contract §13), three finished turns for `?fixture=artifacts`:
 *
 * A. "Chart how fast bread stales…": a runner seat writes an SVG, a CSV, a PNG, a PDF, a gzip
 *    (binary) and a video too large to keep (lost); an image model answers with text and an
 *    image whose bytes cannot be loaded (the Storage fallback); an audio-capable chat model
 *    answers with a WAV; an image generator answers only; a Hermes seat answers text only.
 *    Graders that cannot perceive a response's artifacts are skipped; the lost video makes
 *    one cell partial. The rank-1 runner seat cannot see the images, so the next seat that
 *    can (the Gemini image model) writes the synthesis, with an image of its own.
 * B. "#1 stands": an image generator and a music generator answer only; one judge perceives
 *    images, the other audio. No seat perceives every ranked output, so nobody synthesizes.
 * C. Enough judges: two image generators and one text-only seat; the turn stops after respond.
 * G. Bridge calls closed (§14.6): a ChatGPT seat answers (status items, selected, input and
 *    reply checksums), Gemini's ends in the site's error, Claude's expires untaken; a free seat
 *    answers too.
 * F. Parked (§14.4): a ChatGPT bridge seat is out; a free seat and a key seat have answered,
 *    one grade batch is in and the other is streaming. Status 'parked', 2 legs.
 * E. Judging surrogates (§13.8): three image generators judged by free surrogates; the winner's
 *    seat synthesizes by a brief (its surrogate) plus an image (its generator); a video seat
 *    no model here can judge stays answers only.
 * D. Late results (§13.6): a fal video still generating, a fal image stored after the turn,
 *    an OpenRouter video given up (it may still bill), and speech whose cost is pending.
 * H, I, J. The user's files as seat input (§13.9): read and lost; one sighted seat; no judge saw.
 * K. Tools on bridge seats (§14.7): ChatGPT's Work with web search, in an ordinary chat, graded
 *    for by Chat's GPT-5.6 Sol; Gemini's Chat with an image it made; ChatGPT's Chat whose images
 *    could not be brought back.
 * L. Cancelled while two bridge seats were out: neither says it is still waiting.
 * M. A 12-page PDF: a model that takes images but not files is sent pages 1–8 as images.
 *
 * Text artifacts' hashes are illustrative; the PNG, PDF and gzip carry their own (artifact-bytes.ts).
 * Prompt wording in grade and synthesize requests is illustrative, not the shipped template.
 */
import type { Peer } from '../council/council'
import { ZEBRA } from '../council/council'
import type { Artifact, AttachmentMeta, ChatMessage, MessagePart, ParsedGrade, RunEvent, Turn } from '../council/run-types'
import { GZ_B64, GZ_BYTES, GZ_SHA, PDF_B64, PDF_BYTES, PDF_SHA, PNG_B64, PNG_BYTES, PNG_SHA } from './artifact-bytes'

type Ev = RunEvent & { id: string }

const secretary: Peer = { id: 's', role: 'secretary', color: ZEBRA, root: 'free', route: '*', model: 'z-ai/glm-4.5-air:free' }
const OR = { root: 'openrouter@api', route: 'openrouter.com' }

// ---- bytes the dev server serves from memory (registerLocalArtifacts) ----

const b64 = (s: string, type: string) => () => new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type })

/** 0.8 s of a falling two-tone chime, 8 kHz 8-bit mono WAV. */
function wav(): Blob {
  const rate = 8000
  const n = Math.round(rate * 0.8)
  const buf = new DataView(new ArrayBuffer(44 + n))
  const str = (o: number, s: string) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF'); buf.setUint32(4, 36 + n, true); str(8, 'WAVEfmt '); buf.setUint32(16, 16, true)
  buf.setUint16(20, 1, true); buf.setUint16(22, 1, true); buf.setUint32(24, rate, true); buf.setUint32(28, rate, true)
  buf.setUint16(32, 1, true); buf.setUint16(34, 8, true); str(36, 'data'); buf.setUint32(40, n, true)
  for (let i = 0; i < n; i++) {
    const t = i / rate
    const f = t < 0.4 ? 660 : 440
    buf.setUint8(44 + i, 128 + Math.round(60 * Math.sin(2 * Math.PI * f * t) * Math.exp(-3 * (t % 0.4))))
  }
  return new Blob([buf.buffer], { type: 'audio/wav' })
}
const WAV_BYTES = 44 + 6400

const base = (tid: string, eid: string) => `artifacts/fixture-uid/fixture/${tid}/${eid}`

export const ARTIFACT_BLOBS: Record<string, () => Blob> = {
  [`${base('a', 'r-c1')}/a3.png`]: b64(PNG_B64, 'image/png'),
  [`${base('a', 'r-c1')}/a4.pdf`]: b64(PDF_B64, 'application/pdf'),
  [`${base('a', 'r-c1')}/a5.gz`]: b64(GZ_B64, 'application/gzip'),
  [`${base('a', 'r-c3')}/a1.wav`]: wav,
  [`${base('a', 'r-c4')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('a', 's-c2')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('b', 'r-d1')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('b', 'r-d2')}/a1.wav`]: wav,
  [`${base('c', 'r-e1')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('c', 'r-e2')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('a', 'r-c1')}/a7.png`]: b64('iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAAAIElEQVRub3QgemxpYiBkYXRhLCBub3QgcGl4ZWxzIGF0IGFsbD82VLsAAAAASUVORK5CYII=', 'image/png'),
  [`${base('d', 'r-v2')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('d', 'r-v4')}/a1.wav`]: wav,
  [`${base('e', 'r-g1')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('e', 'r-g2')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('e', 'r-g3')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('e', 's-g2')}/a1.png`]: b64(PNG_B64, 'image/png'),
  // r-c2/a1.png is left out on purpose: it goes to Storage and fails soft ("could not load").
  [`${base('h', 'prompt')}/p1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('h', 'prompt')}/p2.pdf`]: b64(PDF_B64, 'application/pdf'),
  [`${base('i', 'prompt')}/p1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('m', 'prompt')}/p1.pdf`]: b64(PDF_B64, 'application/pdf'),
  [`${base('k', 'r-w2')}/a1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('j', 'prompt')}/p1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('q', 'prompt')}/p1.png`]: b64(PNG_B64, 'image/png'),
  [`${base('q', 'prompt')}/p2.pdf`]: b64(PDF_B64, 'application/pdf'),
  [`${base('q', 'r-q3')}/a1.pdf`]: b64(PDF_B64, 'application/pdf'),
}

// ---- artifacts ----

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150" font-family="sans-serif" font-size="10">
  <rect width="240" height="150" fill="#fafafa"/>
  <line x1="15" y1="138" x2="225" y2="138" stroke="#282828"/>
  <rect x="30" y="86" width="36" height="52" fill="#e6194b"/><text x="34" y="150">-18 °C</text>
  <rect x="80" y="51" width="36" height="87" fill="#3cb44b"/><text x="88" y="150">21 °C</text>
  <rect x="130" y="24" width="36" height="114" fill="#0082c8"/><text x="140" y="150">4 °C</text>
  <script>alert('never runs: SVG is shown as source, or rendered through an img')</script>
</svg>`
const CSV = 'temperature_c,firmness_doubling_h,source\n21,24,cereal chemistry review\n4,4,cereal chemistry review\n-18,,no measurable staling\n'
const HTML = '<!doctype html><title>notes</title><h1>Storage notes</h1><p>Counter for two days, freezer after.</p><script>document.body.innerHTML = "scripts ran"</script>'

const art = (eid: string, tid: string, a: Omit<Artifact, 'path'> & { ext: string }): Artifact => {
  const { ext, ...rest } = a
  return { ...rest, path: `${base(tid, eid)}/${a.id}.${ext}` }
}

const C1_ARTS: Artifact[] = [
  art('r-c1', 'a', { id: 'a1', kind: 'text', mime: 'image/svg+xml', name: 'staling-chart.svg', bytes: SVG.length, sha256: '9f2c41d07a6e1b3c5d8e0f2a4b6c8d0e1f3a5b7c9d1e3f5a7b9c1d3e5f7a9b1c', source: { how: 'workspace', from: 'out/staling-chart.svg' }, text: SVG, ext: 'svg' }),
  art('r-c1', 'a', { id: 'a2', kind: 'text', mime: 'text/csv', name: 'staling.csv', bytes: CSV.length, sha256: '1a3c5e7f9b2d4f6a8c0e2b4d6f8a1c3e5b7d9f2a4c6e8b0d2f4a6c8e1b3d5f7a', source: { how: 'workspace', from: 'data/staling.csv' }, text: CSV, ext: 'csv' }),
  art('r-c1', 'a', { id: 'a3', kind: 'image', mime: 'image/png', name: 'staling-chart.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'workspace', from: 'out/staling-chart.png' }, meta: { width: 240, height: 150 }, ext: 'png' }),
  art('r-c1', 'a', { id: 'a4', kind: 'pdf', mime: 'application/pdf', name: 'staling-report.pdf', bytes: PDF_BYTES, sha256: PDF_SHA, source: { how: 'workspace', from: 'out/staling-report.pdf' }, meta: { pages: 1 }, ext: 'pdf' }),
  art('r-c1', 'a', { id: 'a5', kind: 'binary', mime: 'application/gzip', name: 'sources.tar.gz', bytes: GZ_BYTES, sha256: GZ_SHA, source: { how: 'workspace', from: 'sources.tar.gz' }, ext: 'gz' }),
  art('r-c1', 'a', { id: 'a6', kind: 'video', mime: 'video/mp4', name: 'staling-timelapse.mp4', bytes: 310 * 1024 * 1024, sha256: '5e7a9c1b3d5f7a9b1c3e5f7a9c1b3d5e7f9a1c3b5d7e9f1a3c5b7d9e1f3a5c7b', source: { how: 'workspace', from: 'out/staling-timelapse.mp4' }, meta: { seconds: 94 }, lost: 'too-large', ext: 'mp4' }),
  art('r-c1', 'a', { id: 'a8', kind: 'video', mime: 'video/mp4', name: 'chart-anim.mp4', bytes: 2_048, sha256: '0b1d3f5a7c9e2b4d6f8a1c3e5b7d9f0a2c4e6b8d1f3a5c7e9b0d2f4a6c8e1b3d', source: { how: 'workspace', from: 'out/chart-anim.mp4' }, invalid: 'is not a playable video (no moov box)', ext: 'mp4' }),
  art('r-c1', 'a', { id: 'a7', kind: 'image', mime: 'image/png', name: 'chart-retina.png', bytes: 89, sha256: 'ff5212d261e1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3', source: { how: 'workspace', from: 'out/chart-retina.png' }, meta: { width: 120, height: 80 }, ext: 'png' }),
]
const C2_ARTS: Artifact[] = [
  art('r-c2', 'a', { id: 'a1', kind: 'image', mime: 'image/png', name: 'image-0.png', bytes: 1_482_113, sha256: '7c9e1a3b5d7f9c1e3a5b7d9f1c3e5a7b9d1f3c5e7a9b1d3f5c7e9a1b3d5f7c9e', source: { how: 'inline' }, meta: { width: 1024, height: 1024 }, ext: 'png' }),
]
const C3_ARTS: Artifact[] = [
  art('r-c3', 'a', { id: 'a1', kind: 'audio', mime: 'audio/wav', name: 'audio-0.wav', bytes: WAV_BYTES, sha256: '3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d', source: { how: 'inline' }, meta: { seconds: 0.8 }, ext: 'wav' }),
]
const C4_ARTS: Artifact[] = [
  art('r-c4', 'a', { id: 'a1', kind: 'image', mime: 'image/png', name: 'flux-output.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'url', from: 'cdn.openrouter.ai' }, meta: { width: 240, height: 150 }, ext: 'png' }),
]
const SYNTH_ARTS: Artifact[] = [
  art('s-c2', 'a', { id: 'a1', kind: 'image', mime: 'image/png', name: 'image-0.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'inline' }, meta: { width: 240, height: 150 }, ext: 'png' }),
  art('s-c2', 'a', { id: 'a2', kind: 'text', mime: 'text/html', name: 'storage-notes.html', bytes: HTML.length, sha256: '2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b1d3f5a7c9e0b2d4f', source: { how: 'inline' }, text: HTML, ext: 'html' }),
]

// ---- event builders ----

let seq = 0
const T = (T0: number, s: number) => T0 + s
const usage = (prompt: number, completion: number) => ({ prompt, completion, cost: 0 })

function respond(T0: number, id: string, p: Peer, host: string, at: number, took: number, text: string, artifacts?: Artifact[]): Ev {
  return {
    id,
    seq: ++seq,
    step: 'respond',
    from: { role: 'user', label: 'you' },
    to: { path: `${p.root}/${p.model}`, model: p.model!, host, peerId: p.id },
    sentAt: T(T0, at),
    receivedAt: T(T0, at + took),
    status: 'ok',
    keyOwner: p.root === 'openrouter@api' ? 'user' : 'bloomwinnow',
    request: { messages: [{ role: 'user', content: PROMPT_A }], params: { temperature: 0.7, max_tokens: 16000 } },
    response: { text, ...(artifacts ? { artifacts } : {}), usage: usage(40, Math.max(1, Math.round(text.length / 4))), finish: 'stop' },
    attempt: 1,
  }
}

/** A response as a grader is sent it (§13.3): its text, then each artifact under its blind label, in order. */
function sent(label: string, eventId: string, text: string, arts: Artifact[], opts: { downscale?: boolean } = {}): MessagePart[] {
  const parts: MessagePart[] = [{ type: 'text', text: `<response ${label}>\n${text || '(no text)'}` }]
  arts.forEach((a, i) => {
    const blind = `response ${label} · artifact ${i + 1} (${a.mime})`
    if (a.lost) parts.push({ type: 'text', text: `[artifact ${a.id} (${a.mime}, ${Math.round(a.bytes / 1024 / 1024)} MB) was not kept: ${a.lost}]` })
    else if (a.kind === 'binary') parts.push({ type: 'text', text: `[artifact ${a.id} (${a.mime}, ${a.bytes} B): a binary, listed and not sent]` })
    else
      parts.push({
        type: 'artifact',
        eventId,
        id: a.id,
        sha256: a.sha256,
        label: blind,
        as: a.kind === 'text' ? 'text' : a.kind === 'pdf' ? 'file' : (a.kind as 'image' | 'audio' | 'video'),
        ...(opts.downscale && a.kind === 'image' && (a.meta?.width ?? 0) > 768 ? { altered: `downscaled to 768×768 for the provider's size limit` } : {}),
      })
  })
  parts.push({ type: 'text', text: `</response ${label}>` })
  return parts
}

const GRADE_SYSTEM = 'Grade each response A–F on whether it is empirically robust against falsification. Judge the text and every artifact together, as one output. Reply in JSON.'

function grade(
  T0: number,
  id: string,
  p: Peer,
  host: string,
  at: number,
  took: number,
  shown: { label: string; peerId: string; eventId: string; text: string; arts: Artifact[] }[],
  grades: [label: string, peerId: string, g: ParsedGrade['grade'], plus: string, minus: string, partial?: boolean][],
  downscale = false,
): Ev {
  const messages: ChatMessage[] = [
    { role: 'system', content: GRADE_SYSTEM },
    { role: 'user', content: [{ type: 'text', text: `The question: ${PROMPT_A}` }, ...shown.flatMap((r) => sent(r.label, r.eventId, r.text, r.arts, { downscale }))] },
  ]
  const parsed = grades.map(([label, peerId, g, favorable, unfavorable, partial]) => ({ label, peerId, grade: g, favorable, unfavorable, ...(peerId === p.id ? { selfGrade: true } : {}), ...(partial ? { partial: true } : {}) }))
  return {
    id,
    seq: ++seq,
    step: 'grade',
    from: { role: 'council', peerId: p.id, label: p.model! },
    to: { path: `${p.root}/${p.model}`, model: p.model!, host, peerId: p.id },
    sentAt: T(T0, at),
    receivedAt: T(T0, at + took),
    status: 'ok',
    request: { messages, params: { temperature: 0, max_tokens: 32000 }, blind: { labels: Object.fromEntries(shown.map((r) => [r.label, r.peerId])) } },
    response: { text: JSON.stringify({ grades: parsed.map(({ label, grade: g, favorable, unfavorable }) => ({ label, grade: g, favorable, unfavorable })) }), usage: usage(2400, 300) },
    parsed: { grades: parsed, graderPeerId: p.id },
    attempt: 1,
  }
}

// ---- turn A ----

const PROMPT_A = 'Chart how fast bread stales at room temperature, in the fridge and in the freezer, and give me the data.'

/** A runner agent (Codex CLI) that writes files in its workspace. */
const c1: Peer = { id: 'c1', role: 'council', color: '#ffe119', root: 'codex@bloomwinnow', route: 'openrouter.com', model: 'qwen/qwen3-coder:free' }
/** An image-output chat model that perceives images, audio and PDFs. */
const c2: Peer = { id: 'c2', role: 'council', color: '#3cb44b', ...OR, model: 'google/gemini-2.5-flash-image' }
/** An audio-output chat model that perceives images and audio. */
const c3: Peer = { id: 'c3', role: 'council', color: '#4363d8', ...OR, model: 'openai/gpt-4o-audio-preview' }
/** An image generator: answers only. */
const c4: Peer = { id: 'c4', role: 'council', color: '#f58231', ...OR, model: 'black-forest-labs/flux.2-pro' }
/** Hermes: text only until its adapter moves to the runner's stream (§13.2). */
const c5: Peer = { id: 'c5', role: 'council', color: '#fabed4', root: 'hermes@bloomwinnow', route: 'openrouter.com', model: 'qwen/qwen3-235b-a22b:free' }

const TEXT_A = {
  c1: "I wrote the chart and the data to the workspace. Firmness doubles in about 24 h at 21 °C, about 4 h at 4 °C, and staling effectively stops at −18 °C. The PNG is the same chart rendered for viewers without SVG; the PDF is a one-page summary. I also tried a 90 s time-lapse render, which came out large.",
  c2: 'Here is the chart as an image. The fridge is the worst place for bread: retrogradation peaks just above freezing.',
  c3: 'Listen to the summary: counter for two days, freezer after, never the fridge. Rates: 24 h, 4 h, none.',
  c4: '',
  c5: 'At 21 °C firmness doubles in roughly a day; at 4 °C in a few hours; at −18 °C staling halts. I cannot attach files from this harness yet, so here is the table in text:\n\n| °C | doubling |\n|---|---|\n| 21 | ~24 h |\n| 4 | ~4 h |\n| −18 | — |',
}

function turnA(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const R = {
    c1: respond(T0, 'r-c1', c1, 'bloomwinnow.com', 0, 41_000, TEXT_A.c1, C1_ARTS),
    c2: respond(T0, 'r-c2', c2, 'openrouter.com', 10, 9_000, TEXT_A.c2, C2_ARTS),
    c3: respond(T0, 'r-c3', c3, 'openrouter.com', 20, 7_400, TEXT_A.c3, C3_ARTS),
    c4: respond(T0, 'r-c4', c4, 'openrouter.com', 30, 12_200, TEXT_A.c4, C4_ARTS),
    c5: respond(T0, 'r-c5', c5, 'bloomwinnow.com', 40, 18_500, TEXT_A.c5),
  }
  R.c1.loops = 6
  R.c1.toolCalls = 9
  const row = (label: string, p: Peer) => ({ label, peerId: p.id, eventId: `r-${p.id}`, text: TEXT_A[p.id as keyof typeof TEXT_A], arts: R[p.id as keyof typeof R].response.artifacts ?? [] })
  const G = [
    // The runner's wire carries only text artifacts: it grades the text-only response.
    grade(T0, 'g-c1', c1, 'bloomwinnow.com', 42_000, 30_000, [row('1', c5)], [['1', 'c5', 'B', 'Correct rates, clear table.', 'No chart, though one was asked for.']]),
    grade(T0, 'g-c2', c2, 'openrouter.com', 42_000, 11_000, [row('1', c1), row('2', c3), row('3', c4), row('4', c2), row('5', c5)], [
      ['1', 'c1', 'A', 'Chart, data and summary agree; the SVG and PNG match the CSV.', 'The time-lapse it mentions was not kept, so it is unjudged.', true],
      ['2', 'c3', 'B', 'The spoken summary is accurate.', 'No chart.'],
      ['3', 'c4', 'B', 'A clean bar chart.', 'No labels or data.'],
      ['4', 'c2', 'B', 'Correct claim.', 'Thin.'],
      ['5', 'c5', 'C', 'Correct rates.', 'No chart.'],
    ], true),
    grade(T0, 'g-c3', c3, 'openrouter.com', 42_000, 9_000, [row('1', c2), row('2', c4), row('3', c3), row('4', c5)], [
      ['1', 'c2', 'A', 'Readable chart, correct claim.', 'Little data.'],
      ['2', 'c4', 'C', 'A chart.', 'Nothing says what it shows.'],
      ['3', 'c3', 'A', 'Concise.', '—'],
      ['4', 'c5', 'B', 'Right numbers.', 'No chart.'],
    ]),
    grade(T0, 'g-c5', c5, 'bloomwinnow.com', 42_000, 20_000, [row('1', c5)], [['1', 'c5', 'A', 'Complete.', '—']]),
  ]
  const rejected: Ev = { ...G[1]!, id: 'g-c2x', seq: G[1]!.seq, status: 'error', receivedAt: T(T0, 42_900), response: { text: '' }, error: '400 invalid_request_error: image could not be processed (response 1 · artifact 3)' }
  delete (rejected as Partial<Ev>).parsed
  const strippedLabel = 'response 1 · artifact 3 (image/png)'
  G[1] = {
    ...G[1]!,
    seq: ++seq,
    sentAt: T(T0, 43_000),
    request: {
      ...G[1]!.request,
      stripped: { after: 'g-c2x', labels: [strippedLabel] },
      messages: G[1]!.request.messages.map((m) =>
        typeof m.content === 'string' ? m : { ...m, content: m.content.map((p) => (p.type === 'artifact' && p.label === strippedLabel ? { type: 'text' as const, text: `[${strippedLabel}: removed after the provider rejected it]` } : p)) },
      ),
    },
  }
  G.splice(1, 0, rejected)
  const synthMsgs: ChatMessage[] = [
    { role: 'system', content: 'Write the final answer from the ranked responses. Keep what the best ones got right; make a chart if a chart was asked for.' },
    { role: 'user', content: [{ type: 'text', text: `The question: ${PROMPT_A}` }, ...[row('#1', c1), row('#2', c2), row('#3', c4)].flatMap((r) => sent(r.label, r.eventId, r.text, r.arts, { downscale: true }))] },
  ]
  const S: Ev = {
    id: 's-c2',
    seq: ++seq,
    step: 'synthesize',
    from: { role: 'council', peerId: 'c2', label: c2.model! },
    to: { path: `${c2.root}/${c2.model}`, model: c2.model!, host: 'openrouter.com', peerId: 'c2' },
    sentAt: T(T0, 73_000),
    receivedAt: T(T0, 84_000),
    status: 'ok',
    keyOwner: 'user',
    request: { messages: synthMsgs, params: { temperature: 0.7, max_tokens: 16000 } },
    response: { text: SYNTH_A, artifacts: SYNTH_ARTS, usage: usage(3100, 420) },
    attempt: 1,
  }
  const peers = [c1, c2, c3, c4, c5]
  const turn: Turn = {
    seq: 1,
    prompt: PROMPT_A,
    attachments: [],
    council: { secretary, peers, stop: 1, grounding: 'off', level: 2 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 84_000),
    ranking: [
      { peerId: 'c1', model: c1.model!, rank: 1, majorityGrade: 'A', grades: { c2: 'A' }, partial: ['c2'] },
      { peerId: 'c2', model: c2.model!, rank: 2, majorityGrade: 'A', grades: { c3: 'A' } },
      { peerId: 'c3', model: c3.model!, rank: 3, majorityGrade: 'B', grades: { c2: 'B' } },
      { peerId: 'c5', model: c5.model!, rank: 4, majorityGrade: 'B', grades: { c1: 'B', c2: 'C', c3: 'B' } },
      { peerId: 'c4', model: c4.model!, rank: 5, majorityGrade: 'C', grades: { c2: 'B', c3: 'C' } },
    ],
    synthesis: { text: SYNTH_A, writerPeerId: 'c2', model: c2.model!, eventId: 's-c2', artifacts: SYNTH_ARTS },
    answersOnly: ['c4'],
    skipped: [
      { graderPeerId: 'c1', peerId: 'c1', reason: 'cannot perceive image' },
      { graderPeerId: 'c1', peerId: 'c2', reason: 'cannot perceive image' },
      { graderPeerId: 'c1', peerId: 'c3', reason: 'cannot perceive audio' },
      { graderPeerId: 'c1', peerId: 'c4', reason: 'cannot perceive image' },
      { graderPeerId: 'c3', peerId: 'c1', reason: 'cannot perceive pdf' },
      { graderPeerId: 'c5', peerId: 'c1', reason: 'cannot perceive image' },
      { graderPeerId: 'c5', peerId: 'c2', reason: 'cannot perceive image' },
      { graderPeerId: 'c5', peerId: 'c3', reason: 'cannot perceive audio' },
      { graderPeerId: 'c5', peerId: 'c4', reason: 'cannot perceive image' },
    ],
  }
  return { turn, events: [...Object.values(R), ...G, S] }
}

const SYNTH_A =
  'Staling is fastest in the fridge. Firmness doubles in about **24 h at 21 °C**, about **4 h at 4 °C**, and essentially never at **−18 °C**, because starch retrogradation peaks just above freezing.\n\n' +
  'The chart below combines the runner\'s data with a cleaner rendering; the notes file is the storage advice in one page.'

// ---- turn B: #1 stands ----

const PROMPT_B = 'Make a cover image and a ten-second jingle for a bakery called Stale Not.'
const d1: Peer = { id: 'd1', role: 'council', color: '#f032e6', ...OR, model: 'black-forest-labs/flux.2-pro' }
const d2: Peer = { id: 'd2', role: 'council', color: '#469990', ...OR, model: 'google/lyria-2' }
/** Perceives images, not audio. */
const d3: Peer = { id: 'd3', role: 'council', color: '#9a6324', ...OR, model: 'openai/gpt-4o-mini' }
/** Perceives audio, not images. */
const d4: Peer = { id: 'd4', role: 'council', color: '#800000', ...OR, model: 'mistralai/voxtral-small-24b-2507' }

function turnB(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const D1 = [art('r-d1', 'b', { id: 'a1', kind: 'image', mime: 'image/png', name: 'cover.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'url', from: 'cdn.openrouter.ai' }, meta: { width: 240, height: 150 }, ext: 'png' })]
  const D2 = [art('r-d2', 'b', { id: 'a1', kind: 'audio', mime: 'audio/wav', name: 'jingle.wav', bytes: WAV_BYTES, sha256: '8a0c2e4b6d8f1a3c5e7b9d0f2a4c6e8b1d3f5a7c9e2b4d6f8a0c3e5b7d9f1a2c', source: { how: 'inline' }, meta: { seconds: 0.8 }, ext: 'wav' })]
  const TB = { d3: 'I cannot make images or audio, but here is a brief: warm crust tones, a loaf with a halo, a two-note bell.', d4: 'A jingle idea: two falling bell tones, then "Stale Not" sung once.' }
  const R = [
    respond(T0, 'r-d1', d1, 'openrouter.com', 0, 11_000, '', D1),
    respond(T0, 'r-d2', d2, 'openrouter.com', 10, 14_000, '', D2),
    respond(T0, 'r-d3', d3, 'openrouter.com', 20, 3_000, TB.d3),
    respond(T0, 'r-d4', d4, 'openrouter.com', 30, 4_000, TB.d4),
  ]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_B }]
  const G = [
    grade(T0, 'g-d3', d3, 'openrouter.com', 15_000, 6_000, [
      { label: '1', peerId: 'd1', eventId: 'r-d1', text: '', arts: D1 },
      { label: '2', peerId: 'd4', eventId: 'r-d4', text: TB.d4, arts: [] },
    ], [['1', 'd1', 'A', 'A clear, on-brand image.', 'Generic.'], ['2', 'd4', 'C', 'An idea.', 'Not a jingle.']]),
    grade(T0, 'g-d4', d4, 'openrouter.com', 15_000, 7_000, [
      { label: '1', peerId: 'd2', eventId: 'r-d2', text: '', arts: D2 },
      { label: '2', peerId: 'd3', eventId: 'r-d3', text: TB.d3, arts: [] },
    ], [['1', 'd2', 'B', 'A pleasant chime.', 'Too short.'], ['2', 'd3', 'C', 'A useful brief.', 'Not an image.']]),
  ]
  const turn: Turn = {
    seq: 2,
    prompt: PROMPT_B,
    attachments: [],
    council: { secretary, peers: [d1, d2, d3, d4], stop: 1, grounding: 'off', level: 2 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 22_000),
    ranking: [
      { peerId: 'd1', model: d1.model!, rank: 1, majorityGrade: 'A', grades: { d3: 'A' } },
      { peerId: 'd2', model: d2.model!, rank: 2, majorityGrade: 'B', grades: { d4: 'B' } },
      { peerId: 'd3', model: d3.model!, rank: 3, majorityGrade: 'C', grades: { d4: 'C' } },
      { peerId: 'd4', model: d4.model!, rank: 3, majorityGrade: 'C', grades: { d3: 'C' } },
    ],
    answersOnly: ['d1', 'd2'],
    stands: { peerId: 'd1', eventId: 'r-d1', reason: 'no ranked seat perceives both image and audio, so none can write the synthesis' },
    skipped: [
      { graderPeerId: 'd3', peerId: 'd2', reason: 'cannot perceive audio' },
      { graderPeerId: 'd4', peerId: 'd1', reason: 'cannot perceive image' },
    ],
  }
  return { turn, events: [...R, ...G] }
}

// ---- turn C: not enough judges ----

const PROMPT_C = 'Draw a loaf of sourdough on a cooling rack.'
const e1: Peer = { id: 'e1', role: 'council', color: '#e6194b', ...OR, model: 'black-forest-labs/flux.2-pro' }
const e2: Peer = { id: 'e2', role: 'council', color: '#3cb44b', ...OR, model: 'openai/gpt-image-1' }
const e3: Peer = { id: 'e3', role: 'council', color: '#ffe119', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }

function turnC(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const img = (eid: string, name: string) => [art(eid, 'c', { id: 'a1', kind: 'image', mime: 'image/png', name, bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'url', from: 'cdn.openrouter.ai' }, meta: { width: 240, height: 150 }, ext: 'png' })]
  const R = [
    respond(T0, 'r-e1', e1, 'openrouter.com', 0, 9_000, '', img('r-e1', 'sourdough.png')),
    respond(T0, 'r-e2', e2, 'openrouter.com', 10, 15_000, '', img('r-e2', 'image-0.png')),
    respond(T0, 'r-e3', e3, 'groq.com', 20, 2_500, 'I can only describe it: a scored, deep-brown boule resting on a wire rack, steam rising, flour dusting on the ears.'),
  ]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_C }]
  const turn: Turn = {
    seq: 3,
    prompt: PROMPT_C,
    attachments: [],
    council: { secretary, peers: [e1, e2, e3], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 15_100),
    answersOnly: ['e1', 'e2'],
    unjudged: 'no seat here can judge images: add seats whose models accept images',
  }
  return { turn, events: R }
}

// ---- turn D: late results (§13.6) ----

const PROMPT_D = 'Make a ten-second clip of a loaf going stale, and read the storage advice aloud.'
/** A fal video job still running: fal cancels cleanly, so it does not bill past the turn. */
const v1: Peer = { id: 'v1', role: 'council', color: '#e6194b', root: 'fal@api', route: 'fal.ai', model: 'fal-ai/kling-video/v3/pro/text-to-video' }
/** A fal image job that finished after the turn: the sweep stored its file. */
const v2: Peer = { id: 'v2', role: 'council', color: '#3cb44b', root: 'fal@api', route: 'fal.ai', model: 'fal-ai/flux-pro/v2/ultra' }
/** An OpenRouter video job with no result by its give-up time. */
const v3: Peer = { id: 'v3', role: 'council', color: '#4363d8', root: 'openrouter@api', route: 'openrouter.com', model: 'google/veo-4' }
/** Speech that answered in time, its cost not reported yet. */
const v4: Peer = { id: 'v4', role: 'council', color: '#f58231', root: 'openrouter@api', route: 'openrouter.com', model: 'elevenlabs/eleven-v4' }

function turnD(T0: number, now: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const end = 95_000
  const R = [
    respond(T0, 'r-v1', v1, 'fal.ai', 0, 0, ''),
    respond(T0, 'r-v2', v2, 'fal.ai', 10, 0, '', [
      art('r-v2', 'd', { id: 'a1', kind: 'image', mime: 'image/png', name: 'stale-loaf.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'url', from: 'v3.fal.media' }, meta: { width: 240, height: 150 }, ext: 'png' }),
    ]),
    respond(T0, 'r-v3', v3, 'openrouter.com', 20, 0, ''),
    respond(T0, 'r-v4', v4, 'openrouter.com', 30, 6_000, '', [
      art('r-v4', 'd', { id: 'a1', kind: 'audio', mime: 'audio/wav', name: 'speech.wav', bytes: WAV_BYTES, sha256: '6c8e0a2b4d6f8a1c3e5b7d9f0a2c4e6b8d1f3a5c7e9b0d2f4a6c8e1b3d5f7a9c', source: { how: 'inline' }, meta: { seconds: 0.8 }, ext: 'wav' }),
    ]),
  ]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_D }]
  const [r1, r2, r3, r4] = R as [Ev, Ev, Ev, Ev]
  // Still generating: no receivedAt, no output, the job's record.
  Object.assign(r1, { status: 'awaiting', receivedAt: undefined, response: { text: '' }, awaiting: { provider: 'fal', jobId: '019a7c2e-kling-4f1d', since: T(T0, 0), giveUpAt: now + 38 * 60_000, mayBill: false, note: 'fal is still rendering this video; bloomwinnow checks every 5 minutes and stops waiting at the time below.' } })
  // Arrived late: the sweep stored the file and set the outcome.
  Object.assign(r2, { receivedAt: T(T0, end + 7 * 60_000), response: { ...r2.response, usage: { prompt: 0, completion: 0, cost: 0.06 } }, awaiting: { provider: 'fal', jobId: '019a7c2f-flux-77ab', since: T(T0, 10), giveUpAt: T(T0, 45 * 60_000), mayBill: false, note: 'fal is still rendering this image.' }, late: { outcome: 'stored', at: T(T0, end + 7 * 60_000), note: 'the image arrived after the turn and was stored' } })
  // Expired: no result by giveUpAt; OpenRouter may still bill a job it could not cancel.
  Object.assign(r3, { status: 'error', receivedAt: T(T0, 15 * 60_000), response: { text: '' }, error: 'no result by the give-up time', awaiting: { provider: 'openrouter', jobId: 'vid_8f2c91', since: T(T0, 20), giveUpAt: T(T0, 15 * 60_000), mayBill: true, note: "OpenRouter cannot cancel a video job once it starts: it may bill your key even if it finishes after we stop waiting." }, late: { outcome: 'expired', at: T(T0, 15 * 60_000), note: 'no video arrived within 15 minutes; OpenRouter may still bill this job to your key.' } })
  // Answered in time, cost not yet reported.
  Object.assign(r4, { response: { ...r4.response, usage: undefined }, costLookup: { generationId: 'gen-1762790000-tts' } })
  const turn: Turn = {
    seq: 4,
    prompt: PROMPT_D,
    attachments: [],
    council: { secretary, peers: [v1, v2, v3, v4], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, end),
    answersOnly: ['v1', 'v2', 'v3', 'v4'],
    generating: [
      { peerId: 'v1', eventId: 'r-v1' },
      { peerId: 'v2', eventId: 'r-v2', outcome: 'stored' },
      { peerId: 'v3', eventId: 'r-v3', outcome: 'expired' },
    ],
    unjudged: 'three seats were still generating when the turn ended; the one answer that arrived cannot be judged on its own',
  }
  return { turn, events: R }
}

// ---- turn E: judging surrogates (§13.8) ----

const PROMPT_E = 'Design a label for a sourdough bakery called Stale Not.'
const SURROGATE = { root: 'free', model: 'google/gemini-3-flash' }
/** Three image generators, each judged by a free surrogate that sees images. */
const g1: Peer = { id: 'g1', role: 'council', color: '#ffe119', root: 'fal@api', route: 'fal.ai', model: 'fal-ai/flux-pro/v2/ultra', judge: SURROGATE }
const g2: Peer = { id: 'g2', role: 'council', color: '#3cb44b', ...OR, model: 'black-forest-labs/flux.2-pro', judge: { root: 'free', model: 'qwen/qwen3-vl-235b' } }
const g3: Peer = { id: 'g3', role: 'council', color: '#4363d8', root: 'fal@api', route: 'fal.ai', model: 'fal-ai/recraft/v4', judge: SURROGATE }
/** A video generator no model here can judge: answers only, no judge. */
const g4: Peer = { id: 'g4', role: 'council', color: '#f58231', root: 'fal@api', route: 'fal.ai', model: 'fal-ai/kling-video/v3/pro/text-to-video' }

/** A surrogate's grade batch: addressed to its seat (from/to peerId) with the surrogate's model (§13.8). */
function surrogateGrade(T0: number, id: string, seat: Peer, at: number, shown: Parameters<typeof grade>[6], grades: Parameters<typeof grade>[7]): Ev {
  const e = grade(T0, id, seat, 'openrouter.com', at, 7_000, shown, grades)
  return {
    ...e,
    from: { role: 'council', peerId: seat.id, label: seat.judge!.model },
    to: { path: `*/@free/${seat.judge!.model}`, model: seat.judge!.model, host: 'aistudio.google.com', peerId: seat.id },
    surrogate: seat.judge!,
    request: { ...e.request, messages: e.request.messages.map((m) => (m.role === 'user' && Array.isArray(m.content) ? { ...m, content: [{ type: 'text' as const, text: `The question: ${PROMPT_E}` }, ...m.content.slice(1)] } : m)) },
  }
}

function turnE(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const img = (eid: string, name: string, from: string) => [art(eid, 'e', { id: 'a1', kind: 'image', mime: 'image/png', name, bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: from === 'inline' ? 'inline' : 'url', ...(from === 'inline' ? {} : { from }) }, meta: { width: 240, height: 150 }, ext: 'png' })]
  const A1 = img('r-g1', 'label-1.png', 'v3.fal.media')
  const A2 = img('r-g2', 'image-0.png', 'inline')
  const A3 = img('r-g3', 'label.png', 'v3.fal.media')
  const A4 = [art('r-g4', 'e', { id: 'a1', kind: 'video', mime: 'video/mp4', name: 'label-reveal.mp4', bytes: 96 * 1024 * 1024, sha256: '9e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b0d1f3a5c7e9b2d4f6a8c0e1b', source: { how: 'url', from: 'v3.fal.media' }, meta: { seconds: 6 }, lost: 'too-large', ext: 'mp4' })]
  const R = [
    respond(T0, 'r-g1', g1, 'fal.ai', 0, 14_000, '', A1),
    respond(T0, 'r-g2', g2, 'openrouter.com', 10, 9_000, '', A2),
    respond(T0, 'r-g3', g3, 'fal.ai', 20, 11_000, '', A3),
    respond(T0, 'r-g4', g4, 'fal.ai', 30, 52_000, '', A4),
  ]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_E }]
  const row = (label: string, p: Peer, arts: Artifact[]) => ({ label, peerId: p.id, eventId: `r-${p.id}`, text: '', arts })
  const G = [
    surrogateGrade(T0, 'g-g1', g1, 53_000, [row('1', g2, A2), row('2', g3, A3), row('3', g1, A1)], [
      ['1', 'g2', 'A', 'Legible name, warm palette, reads at shelf distance.', 'The loaf icon is generic.'],
      ['2', 'g3', 'B', 'Clean vector look.', 'The name is small.'],
      ['3', 'g1', 'A', 'Strong type.', '—'],
    ]),
    surrogateGrade(T0, 'g-g2', g2, 53_000, [row('1', g1, A1), row('2', g3, A3), row('3', g2, A2)], [
      ['1', 'g1', 'B', 'Bold lettering.', 'Busy background.'],
      ['2', 'g3', 'B', 'Tidy layout.', 'Low contrast.'],
      ['3', 'g2', 'A', 'Clear.', '—'],
    ]),
    surrogateGrade(T0, 'g-g3', g3, 53_000, [row('1', g1, A1), row('2', g2, A2), row('3', g3, A3)], [
      ['1', 'g1', 'B', 'Good type.', 'Crowded.'],
      ['2', 'g2', 'A', 'The most legible label of the three.', 'Slightly plain.'],
      ['3', 'g3', 'B', 'Neat.', '—'],
    ]),
  ]
  // The winner's seat synthesizes in two audited calls: its surrogate writes the brief, its generator runs it.
  const BRIEF =
    'A round sourdough-bakery label, warm cream background, deep brown hand-lettered "STALE NOT" across the top, a scored boule with a small halo in the centre, "SOURDOUGH · BAKED DAILY" in small caps beneath. Keep the legibility of the first-ranked design and the clean vector edges of the second.'
  const brief: Ev = {
    ...surrogateGrade(T0, 's-g2-brief', g2, 61_000, [row('#1', g2, A2), row('#2', g1, A1), row('#3', g3, A3)], []),
    step: 'synthesize',
    status: 'ok',
    parsed: undefined,
    response: { text: BRIEF, usage: { prompt: 1800, completion: 90, cost: 0 } },
  }
  brief.request = { ...brief.request, messages: [{ role: 'system', content: 'Write one prompt for your image generator that keeps what the ranked responses got right.' }, brief.request.messages[1]!] }
  const SA = [art('s-g2', 'e', { id: 'a1', kind: 'image', mime: 'image/png', name: 'image-0.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'inline' }, meta: { width: 240, height: 150 }, ext: 'png' })]
  const synth: Ev = {
    id: 's-g2',
    seq: ++seq,
    step: 'synthesize',
    from: { role: 'council', peerId: 'g2', label: g2.model! },
    to: { path: `openrouter.com/openrouter@api/${g2.model}`, model: g2.model!, host: 'openrouter.com', peerId: 'g2' },
    sentAt: T(T0, 66_000),
    receivedAt: T(T0, 75_000),
    status: 'ok',
    keyOwner: 'user',
    request: { messages: [{ role: 'user', content: BRIEF }], params: {} },
    response: { text: '', artifacts: SA, usage: { prompt: 0, completion: 0, cost: 0.04 } },
    attempt: 1,
  }
  const turn: Turn = {
    seq: 5,
    prompt: PROMPT_E,
    attachments: [],
    council: { secretary, peers: [g1, g2, g3, g4], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 75_000),
    ranking: [
      { peerId: 'g2', model: g2.model!, rank: 1, majorityGrade: 'A', grades: { g1: 'A', g3: 'A' } },
      { peerId: 'g1', model: g1.model!, rank: 2, majorityGrade: 'B', grades: { g2: 'B', g3: 'B' } },
      { peerId: 'g3', model: g3.model!, rank: 3, majorityGrade: 'B', grades: { g1: 'B', g2: 'B' } },
    ],
    answersOnly: ['g4'],
    skipped: [
      { graderPeerId: 'g1', peerId: 'g4', reason: 'cannot perceive video' },
      { graderPeerId: 'g2', peerId: 'g4', reason: 'cannot perceive video' },
      { graderPeerId: 'g3', peerId: 'g4', reason: 'cannot perceive video' },
    ],
    synthesis: { text: '', writerPeerId: 'g2', model: g2.model!, eventId: 's-g2', artifacts: SA, brief: { text: BRIEF, eventId: 's-g2-brief', model: g2.judge!.model } },
  }
  return { turn, events: [...R, ...G, brief, synth] }
}

// ---- turn F: parked on the bridge (§14.4) ----

const PROMPT_F = 'Is sourdough easier to digest than yeasted bread? Give the evidence.'
const b1: Peer = { id: 'b1', role: 'council', color: '#ffe119', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' }
const f1: Peer = { id: 'f1', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }
const f2: Peer = { id: 'f2', role: 'council', color: '#4363d8', ...OR, model: 'anthropic/claude-sonnet-5.5' }

function turnF(T0: number, now: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A1 = 'Modestly, for some people. Long sourdough fermentation breaks down part of the fructans (FODMAPs) that trouble people with IBS, and lowers the glycaemic response a little. It does not make wheat safe for coeliac disease: gluten is reduced, not removed.'
  const A2 = 'The evidence is small but consistent: in trials with IBS patients, long-fermented sourdough caused fewer symptoms than quick yeasted bread, mostly because fructans fall during fermentation. Effects on healthy people are minor. Coeliacs must still avoid it.'
  const R = [
    respond(T0, 'r-f1', f1, 'groq.com', 10, 6_000, A1),
    respond(T0, 'r-f2', f2, 'openrouter.com', 20, 9_000, A2),
    respond(T0, 'r-b1', b1, 'chatgpt.com', 0, 0, ''),
  ]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_F }]
  const [rf1, rf2, rb1] = R as [Ev, Ev, Ev]
  Object.assign(rb1, { status: 'awaiting', receivedAt: undefined, response: { text: '' }, keyOwner: 'user', to: { ...rb1.to, path: 'chatgpt.com/bridge@chat/openai/gpt-5.6-sol', host: 'chatgpt.com' }, request: { ...rb1.request, endpoint: 'bridge:chatgpt.com' }, callKey: 'k-respond-b1-0' })
  rb1.request.params = {}
  rb1.request.raw = bridgeBody('chatgpt.com', 'chat', { model: 'openai/gpt-5.6-sol' }, PROMPT_F, T(T0, 400))
  // As the backend writes it while the request is out: ids only; times, status items and evidence land when it closes.
  rb1.bridge = { requestId: 'req-7f3a2c', site: 'chatgpt.com', mode: 'chat' }
  rf1.callKey = 'k-respond-f1-0'
  rf1.done = true
  rf1.callOk = true
  rf2.callKey = 'k-respond-f2-0'
  rf2.done = true
  rf2.callOk = true
  // Graded while the bridge seat is out: f1's batch is in, f2's is still streaming.
  const shown = (label: string, p: Peer, text: string) => ({ label, peerId: p.id, eventId: `r-${p.id}`, text, arts: [] as Artifact[] })
  const g1 = grade(T0, 'g-f1', f1, 'groq.com', 16_000, 5_000, [shown('1', f2, A2), shown('2', f1, A1)], [
    ['1', 'f2', 'A', 'Cites trials and the mechanism.', '—'],
    ['2', 'f1', 'B', 'Right, brief.', 'No sources.'],
  ])
  const g2 = grade(T0, 'g-f2', f2, 'openrouter.com', 30_000, 999_999, [shown('1', f1, A1), shown('2', f2, A2)], [])
  Object.assign(g2, { status: 'streaming', receivedAt: undefined, response: { text: '{"grades": [{"label": "1", "grade": "B", "favorable": "Correct on coeliac' }, parsed: undefined })
  const turn: Turn = {
    seq: 7,
    prompt: PROMPT_F,
    attachments: [],
    council: { secretary, peers: [b1, f1, f2], stop: 1, grounding: 'off', level: 1 },
    status: 'parked',
    startedAt: T0,
    legs: 2,
    arrivals: ['f1', 'f2'],
    parked: {
      since: T(T0, 31_000),
      wakeAt: now + 8 * 60_000,
      waitingOn: [{ kind: 'bridge', peerId: 'b1', step: 'respond', eventId: 'r-b1', requestId: 'req-7f3a2c', site: 'chatgpt.com' }],
    },
  }
  return { turn, events: [rb1, rf1, rf2, g1, g2] }
}

// ---- turn G: three bridge calls closed (§14.6): done, the site's error, expired ----

const PROMPT_G = 'Which keeps sourdough fresh longer: a linen bag, a bread box, or the freezer?'
const h1: Peer = { id: 'h1', role: 'council', color: '#ffe119', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' }
const h2: Peer = { id: 'h2', role: 'council', color: '#42d4f4', root: 'gemini.google.com@bridge', route: 'chat', model: 'label:All-around help' }
const h3: Peer = { id: 'h3', role: 'council', color: '#f58231', root: 'claude.ai@bridge', route: 'chat', model: 'anthropic/claude-haiku-5.5', effort: 'High' }
const h4: Peer = { id: 'h4', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }

function turnG(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A1 = 'The freezer, by far, for anything beyond two days: sliced and frozen the day it is baked, it toasts back close to fresh. For one or two days a bread box beats linen: it keeps the crumb moist while letting the crust breathe a little. Never the fridge, which stales bread fastest.'
  const A4 = 'Freezer for long keeping; bread box for a day or two; linen dries the crust out fastest of the three.'
  const R = [
    respond(T0, 'r-h1', h1, 'chatgpt.com', 0, 99_500, A1),
    respond(T0, 'r-h2', h2, 'gemini.google.com', 100, 131_900, ''),
    respond(T0, 'r-h3', h3, 'claude.ai', 200, 732_300, ''),
    respond(T0, 'r-h4', h4, 'groq.com', 300, 3_100, A4),
  ]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_G }]
  const [r1, r2, r3] = R as [Ev, Ev, Ev]
  const out = (e: Ev, site: string, mode: string, sel: { model?: string; modelLabel?: string; effort?: string }, opened: number) => {
    e.keyOwner = 'user'
    e.to = { ...e.to, host: site, path: `${site}/bridge@${mode}/${e.to.model}` }
    e.request.endpoint = `bridge:${site}`
    e.request.raw = bridgeBody(site, mode, sel, PROMPT_G, T(T0, opened))
    e.request.params = {}
    e.callKey = `k-respond-${e.to.peerId}-0`
    e.done = true
  }
  out(r1, 'chatgpt.com', 'chat', { model: 'openai/gpt-5.6-sol' }, 300)
  r1.callOk = true
  r1.response = { text: A1, finish: 'stop' }
  r1.bridge = {
    requestId: 'brq_g_3c1e9a0b7d2f4e61', site: 'chatgpt.com', mode: 'chat',
    // The page showed the site's search on, though the turn's web search is off (§14.3 by.tools).
    by: { site: 'chatgpt.com', mode: 'chat', modelLabel: 'GPT-5.6 Sol', names: 'GPT-5.6 Sol', effort: null, tools: ['search'] },
    input: { chars: PROMPT_G.length, fnv: fnv1a(PROMPT_G) },
    // The page's own rendering beside the copy (onebrowser ef96662), a few characters short of it.
    reply: { chars: A1.length, fnv: fnv1a(A1), from: 'copy', rendered: { chars: A1.length - 3, fnv: fnv1a(A1.slice(0, -3)) } },
    finish: 'stop', status: 'done',
    openedAt: T(T0, 300), startedAt: T(T0, 12_400), finishedAt: T(T0, 99_100),
  }
  // `retried`: the page script failed before anything was typed, and the turn ran once more in the same request.
  r1.trace = statusItems(T0, [['opened', 12_600], ['retried', 14_100], ['selected', 16_800], ['sent', 19_900], ['generating', 21_400], ['finished', 98_700]])
  out(r2, 'gemini.google.com', 'chat', { modelLabel: 'All-around help' }, 99_200)
  Object.assign(r2, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: site_error: the site showed "Something went wrong (13)" in place of an answer' })
  r2.bridge = {
    requestId: 'brq_g_8e44b1c09a7f3d25', site: 'gemini.google.com', mode: 'chat',
    by: { site: 'gemini.google.com', mode: 'chat', modelLabel: 'All-around help', names: '3.8 Flash', effort: null, tools: [] },
    input: { chars: PROMPT_G.length, fnv: fnv1a(PROMPT_G), rawDiffers: true },
    status: 'error', code: 'site_error', kind: 'page',
    openedAt: T(T0, 99_200), startedAt: T(T0, 104_700), finishedAt: T(T0, 131_800),
  }
  r2.trace = statusItems(T0, [['opened', 105_000], ['selected', 108_300], ['sent', 110_900], ['generating', 112_000]])
  out(r3, 'claude.ai', 'chat', { model: 'anthropic/claude-haiku-5.5', effort: 'High' }, 131_900)
  Object.assign(r3, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: expired: the bridge did not answer by the deadline' })
  r3.bridge = { requestId: 'brq_g_51f0d7e3b28c9a46', site: 'claude.ai', mode: 'chat', status: 'expired', code: 'expired', openedAt: T(T0, 131_900), finishedAt: T(T0, 731_900) }
  const turn: Turn = {
    seq: 6,
    prompt: PROMPT_G,
    attachments: [],
    council: { secretary, peers: [h1, h2, h3, h4], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 732_600),
    legs: 4,
    arrivals: ['h4', 'h1'],
  }
  return { turn, events: R }
}

function fnv1a(text: string): string {
  let h = 0x811c9dc5
  for (const b of new TextEncoder().encode(text.replace(/\r\n?/g, '\n'))) {
    h ^= b
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** A seat request's body as queued (§14.3). */
function bridgeBody(site: string, mode: string, sel: { model?: string; modelLabel?: string; effort?: string }, prompt: string, opened: number): string {
  return JSON.stringify({ site, mode, tools: [], ...sel, input: [{ role: 'user', content: prompt }], step: 'respond', deadline_ms: opened + 600_000 }, null, 2)
}

const statusItems = (T0: number, items: Array<[string, number]>) => items.map(([text, at]) => ({ kind: 'status' as const, at: T(T0, at), text }))

// ---- turn H: the user's files as seat input (§13.9) ----

const PROMPT_H = 'Why is my loaf this dense? The crumb photo, the recipe and my notes are attached.'
const NOTES_H = 'Day 1: fed starter 1:1:1 at 9 am, used it at 1 pm (not doubled).\nBulk 3 h at 19 °C.\nOven 230 °C, 40 min.'
const i1: Peer = { id: 'i1', role: 'council', color: '#ffe119', ...OR, model: 'google/gemini-3.8-flash' }
const i2: Peer = { id: 'i2', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }
const i3: Peer = { id: 'i3', role: 'council', color: '#f58231', root: 'claude.ai@bridge', route: 'chat', model: 'anthropic/claude-haiku-5.5' }

function turnH(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const up = (id: string, a: Omit<Artifact, 'path' | 'source'> & { ext: string }): Artifact => ({ ...art('prompt', 'h', { ...a, id, source: { how: 'upload' } }) })
  const files: AttachmentMeta[] = [
    { name: 'crumb.png', type: 'image/png', size: PNG_BYTES, upload: 'Qm7xK2pR9vT4wL8nZ3cY5bHd', artifact: up('p1', { id: 'p1', kind: 'image', mime: 'image/png', name: 'crumb.png', bytes: PNG_BYTES, sha256: PNG_SHA, meta: { width: 240, height: 150 }, ext: 'png' }) },
    { name: 'recipe.pdf', type: 'application/pdf', size: PDF_BYTES, upload: 'Hs3dF8kL1qW6eR0tY4uI7oPa', artifact: up('p2', { id: 'p2', kind: 'pdf', mime: 'application/pdf', name: 'recipe.pdf', bytes: PDF_BYTES, sha256: PDF_SHA, meta: { pages: 1 }, ext: 'pdf' }) },
    { name: 'notes.txt', type: 'text/plain', size: NOTES_H.length, upload: 'Zx9cV2bN5mA8sD1fG4hJ7kL0', artifact: up('p3', { id: 'p3', kind: 'text', mime: 'text/plain', name: 'notes.txt', bytes: NOTES_H.length, sha256: '2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7a9b1d3f5a7c9e2b4d6f8a0c1e3b', text: NOTES_H, ext: 'txt' }) },
    // Not a format the store keeps (§13.1 sniffing): recorded lost, and the turn went on without it.
    { name: 'starter.heic', type: 'image/heic', size: 2_400_000, upload: 'Pp4oO9iI2uU7yY0tT5rR8eE3', artifact: up('p4', { id: 'p4', kind: 'binary', mime: 'image/heic', name: 'starter.heic', bytes: 2_400_000, sha256: '0f1a3c5e7a9b1d3f5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7a9b1d', lost: 'type-refused', ext: 'heic' }) },
  ]
  const part = (a: Artifact, n: number, as: 'image' | 'file' | 'text'): MessagePart => ({ type: 'artifact', eventId: 'prompt-h', id: a.id, sha256: a.sha256, label: `attachment ${n} (${a.mime})`, as })
  const manifest = (n: number, a: Artifact) => `[attachment ${n} (${a.mime}, ${a.name}): this model cannot take it; it is listed, not sent]`
  const lostLine = `[attachment 4 (image/heic, starter.heic) was not kept: type-refused]`
  const [p1, p2, p3] = files.map((f) => f.artifact!) as [Artifact, Artifact, Artifact]
  const R = [
    respond(T0, 'r-i1', i1, 'openrouter.com', 0, 12_000, 'The crumb is tight and gummy near the base: under-fermented. Your notes say the starter was used before it doubled and bulk ran only 3 h at 19 °C; the recipe assumes 5 h at 24 °C. Let the starter peak, and extend bulk until the dough has grown by half.'),
    respond(T0, 'r-i2', i2, 'groq.com', 10, 4_000, 'From your notes alone: an unripe starter and a short, cool bulk both point to under-fermentation. I could not see the photo or the recipe.'),
    respond(T0, 'r-i3', i3, 'claude.ai', 20, 95_000, 'I only have the file names, not the files. A dense loaf usually means under-fermentation: a starter used before it peaks, or a bulk too short for the room temperature.'),
  ]
  R[0]!.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_H }, part(p1, 1, 'image'), part(p2, 2, 'file'), part(p3, 3, 'text'), { type: 'text', text: lostLine }] }]
  R[1]!.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_H }, { type: 'text', text: manifest(1, p1) }, { type: 'text', text: manifest(2, p2) }, part(p3, 3, 'text'), { type: 'text', text: lostLine }] }]
  // A bridge seat gets manifest lines until files to the bridge exist (§13.9, §14).
  R[2]!.request.messages = [{ role: 'user', content: [PROMPT_H, manifest(1, p1), manifest(2, p2), manifest(3, p3), lostLine].join('\n\n') }]
  R[2]!.keyOwner = 'user'
  const turn: Turn = {
    seq: 8,
    prompt: PROMPT_H,
    attachments: files,
    council: { secretary, peers: [i1, i2, i3], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 96_000),
  }
  return { turn, events: R }
}

// ---- turns I and J: who judges and who writes when some seats cannot see the prompt's files (§13.9) ----

const PROMPT_I = 'What went wrong with this crumb?'
/** One image, kept: the only file that can be unseen (text is seen by all; lost and binary by none). */
const crumbFile = (tid: string): AttachmentMeta => ({
  name: 'crumb.png', type: 'image/png', size: PNG_BYTES, upload: `Up${tid}x7Kq2Lm9Nb4Vc8Xz1Wa3Sd`,
  artifact: { ...art('prompt', tid, { id: 'p1', kind: 'image', mime: 'image/png', name: 'crumb.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'upload' }, meta: { width: 240, height: 150 }, ext: 'png' }) },
})
const crumbPart = (tid: string): MessagePart => ({ type: 'artifact', eventId: `prompt-${tid}`, id: 'p1', sha256: PNG_SHA, label: 'attachment 1 (image/png)', as: 'image' })
const crumbLine = '[attachment 1 (image/png, crumb.png): this model cannot take it; it is listed, not sent]'
const k1: Peer = { id: 'k1', role: 'council', color: '#ffe119', ...OR, model: 'google/gemini-3.8-flash' }
const k2: Peer = { id: 'k2', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }
const k3: Peer = { id: 'k3', role: 'council', color: '#f58231', root: 'claude.ai@bridge', route: 'chat', model: 'anthropic/claude-haiku-5.5' }

/** Turn I: one seat sees the image; the two that cannot step aside from grading, its own answer goes unjudged (ranked last), and it writes in the blind winner's place. */
function turnI(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A = [
    'Under-proofed: the tight, glossy band along the base and the few large holes up top mean the dough went into the oven before it had risen enough. Give the bulk another hour, or proof it somewhere warmer.',
    'Without seeing the photo: dense crumb usually means under-fermentation, so extend the bulk and use a starter at its peak.',
    'I only have the file name. If the crumb is tight, the dough was likely under-proofed; if it is gummy, underbaked.',
  ]
  const R = [respond(T0, 'r-k1', k1, 'openrouter.com', 0, 9_000, A[0]!), respond(T0, 'r-k2', k2, 'groq.com', 10, 3_000, A[1]!), respond(T0, 'r-k3', k3, 'claude.ai', 20, 80_000, A[2]!)]
  R[0]!.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_I }, crumbPart('i')] }]
  R[1]!.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_I }, { type: 'text', text: crumbLine }] }]
  R[2]!.request.messages = [{ role: 'user', content: `${PROMPT_I}\n\n${crumbLine}` }]
  R[2]!.keyOwner = 'user'
  // Only k1 sees the image, so only k1 grades (§13.9); k2's and k3's cells are skipped with reason 'prompt', no call made.
  const g = grade(T0, 'g-k1', k1, 'openrouter.com', 81_000, 8_000, [
    { label: '1', peerId: 'k2', eventId: 'r-k2', text: A[1]!, arts: [] },
    { label: '2', peerId: 'k3', eventId: 'r-k3', text: A[2]!, arts: [] },
    { label: '3', peerId: 'k1', eventId: 'r-k1', text: A[0]!, arts: [] },
  ], [['1', 'k2', 'A', 'Right diagnosis and the right fix.', 'Says it could not see the photo.'], ['2', 'k3', 'B', 'Covers both likely causes.', 'Hedged; no fix chosen.'], ['3', 'k1', 'A', 'Reads the photo.', '—']])
  const u = g.request.messages[1]!
  u.content = [{ type: 'text', text: `<current prompt>\n${PROMPT_I}` }, crumbPart('i'), ...(u.content as MessagePart[]).slice(1)]
  // The winner (k2) cannot see the image: the highest-ranked seat that can (k1) writes instead.
  const syn: Ev = { ...respond(T0, 's-k1', k1, 'openrouter.com', 90_000, 7_000, 'Under-proofed. The dense band at the base shows the dough was baked before it had risen enough; extend the bulk by an hour or proof warmer, and bake when the dough has grown by half.'), step: 'synthesize', from: { role: 'council', peerId: 'k1', label: k1.model! } }
  syn.request.messages = [{ role: 'user', content: [{ type: 'text', text: `<current prompt>\n${PROMPT_I}` }, crumbPart('i'), { type: 'text', text: 'Write the answer from the ranked responses.' }] }]
  const cells = (grader: string) => ['k1', 'k2', 'k3'].filter((x) => x !== grader).map((peerId) => ({ graderPeerId: grader, peerId, reason: 'prompt' }))
  const turn: Turn = {
    seq: 9,
    prompt: PROMPT_I,
    attachments: [crumbFile('i')],
    council: { secretary, peers: [k1, k2, k3], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 97_000),
    skipped: [...cells('k2'), ...cells('k3')],
    ranking: [
      { peerId: 'k2', model: k2.model!, rank: 1, majorityGrade: 'A', grades: { k1: 'A' } },
      { peerId: 'k3', model: k3.model!, rank: 2, majorityGrade: 'B', grades: { k1: 'B' } },
      { peerId: 'k1', model: k1.model!, rank: 3, grades: {} },
    ],
    substitutions: [{ seat: 'k1', from: 'k2', to: 'k1', reason: 'prompt' }],
    // §13.9 exactly one sighted seat: written by the backend, shown as written.
    // The backend names the seat by its model id.
    partial: ['only google/gemini-3.8-flash could see attachment 1 (image); its answer was not judged'],
    synthesis: { text: syn.response.text, writerPeerId: 'k1', model: k1.model!, eventId: 's-k1' },
  }
  return { turn, events: [...R, g, syn] }
}

const m1: Peer = { id: 'm1', role: 'council', color: '#42d4f4', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }
const m2: Peer = { id: 'm2', role: 'council', color: '#f032e6', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' }

/** Turn J: no seat sees the image, so every judge grades from the line naming it and the winner writes: partial. */
function turnJ(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A = ['A dense crumb is usually under-fermentation: extend the bulk, and use the starter at its peak.', 'I cannot see the image; going by the usual causes, under-proofing or too little water.']
  const R = [respond(T0, 'r-m1', m1, 'groq.com', 0, 3_000, A[0]!), respond(T0, 'r-m2', m2, 'chatgpt.com', 10, 70_000, A[1]!)]
  for (const e of R) e.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_I }, { type: 'text', text: crumbLine }] }]
  R[1]!.keyOwner = 'user'
  const G = [
    grade(T0, 'g-m1', m1, 'groq.com', 71_000, 3_000, [{ label: '1', peerId: 'm2', eventId: 'r-m2', text: A[1]!, arts: [] }, { label: '2', peerId: 'm1', eventId: 'r-m1', text: A[0]!, arts: [] }], [['1', 'm2', 'B', 'Two plausible causes.', 'Vague.'], ['2', 'm1', 'A', '—', '—']]),
    grade(T0, 'g-m2', m2, 'chatgpt.com', 75_000, 60_000, [{ label: '1', peerId: 'm1', eventId: 'r-m1', text: A[0]!, arts: [] }, { label: '2', peerId: 'm2', eventId: 'r-m2', text: A[1]!, arts: [] }], [['1', 'm1', 'A', 'Clear cause and fix.', 'Generic.'], ['2', 'm2', 'B', '—', '—']]),
  ]
  for (const g of G) {
    const u = g.request.messages[1]!
    u.content = [{ type: 'text', text: `<current prompt>\n${PROMPT_I}\n\n${crumbLine}` }, ...(u.content as MessagePart[]).slice(1)]
  }
  const syn: Ev = { ...respond(T0, 's-m1', m1, 'groq.com', 136_000, 3_000, 'Most likely under-fermentation: let the starter peak and give the bulk more time.'), step: 'synthesize', from: { role: 'council', peerId: 'm1', label: m1.model! } }
  syn.request.messages = [{ role: 'user', content: `<current prompt>\n${PROMPT_I}\n\n${crumbLine}\n\nWrite the answer from the ranked responses.` }]
  const turn: Turn = {
    seq: 10,
    prompt: PROMPT_I,
    attachments: [crumbFile('j')],
    council: { secretary, peers: [m1, m2], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 139_000),
    ranking: [
      { peerId: 'm1', model: m1.model!, rank: 1, majorityGrade: 'A', grades: { m2: 'A' } },
      { peerId: 'm2', model: m2.model!, rank: 2, majorityGrade: 'B', grades: { m1: 'B' } },
    ],
    synthesis: { text: syn.response.text, writerPeerId: 'm1', model: m1.model!, eventId: 's-m1' },
  }
  return { turn, events: [...R, ...G, syn] }
}

// ---- turn K: tools on bridge seats, and a seat that answers in an ordinary chat (§14.7) ----

const PROMPT_K = 'What does a sourdough crumb look like when the dough is under-fermented?'
/** ChatGPT's Work has no temporary chat: it answers in an ordinary one, and Chat's GPT-5.6 Sol grades for it. */
const w1: Peer = { id: 'w1', role: 'council', color: '#ffe119', root: 'chatgpt.com@bridge', route: 'work', model: 'openai/gpt-6.1-sol', tools: ['Web search'], judge: { root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' } }
const w2: Peer = { id: 'w2', role: 'council', color: '#42d4f4', root: 'gemini.google.com@bridge', route: 'chat', model: 'google/gemini-3.8-flash', tools: ['Create image'] }
/** ChatGPT's Chat, which makes images when asked (`makes`): the site made two the bridge could not bring back yet (§14.7 media). */
const w4: Peer = { id: 'w4', role: 'council', color: '#f032e6', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' }
const w3: Peer = { id: 'w3', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }

function turnK(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A = [
    'Tight, uneven crumb with a dense, gummy band near the base and a few large tunnels under the crust; the loaf is flat and pale. Sources agree the fix is a longer bulk at a warmer temperature.',
    'Dense and gummy, with small closed cells and a few big holes near the top. Here is a cross-section: a tight base, a flying crust.',
    'A tight, gummy crumb with irregular large holes up top: the classic under-proofed loaf.',
  ]
  const R = [respond(T0, 'r-w1', w1, 'chatgpt.com', 0, 140_000, A[0]!), respond(T0, 'r-w2', w2, 'gemini.google.com', 10, 95_000, A[1]!), respond(T0, 'r-w3', w3, 'groq.com', 20, 3_000, A[2]!)]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_K }]
  const seat = (e: Ev, site: string, mode: string, body: Record<string, unknown>, by: Record<string, unknown>, opened: number, took: number) => {
    e.keyOwner = 'user'
    e.to = { ...e.to, host: site, path: `${site}/bridge@${mode}/${e.to.model}` }
    e.request.endpoint = `bridge:${site}`
    e.request.params = {}
    // As the backend queues it: { route, body }, the tools by catalog label and, for a mode with no temporary chat, chat 'ordinary'.
    e.request.raw = JSON.stringify({ route: 'seat', body: { site, mode, ...body, input: [{ role: 'user', content: PROMPT_K }], step: 'respond', deadline_ms: T(T0, opened) + 600_000 } }, null, 2)
    e.bridge = {
      requestId: `brq_k_${e.id}`, site, mode, by: { site, mode, ...by },
      input: { chars: PROMPT_K.length, fnv: fnv1a(PROMPT_K) },
      reply: { chars: e.response.text.length, fnv: fnv1a(e.response.text), from: 'copy' },
      finish: 'stop', status: 'done', openedAt: T(T0, opened), startedAt: T(T0, opened + 9_000), finishedAt: T(T0, opened + took),
    }
  }
  // §14.7a: asked the middle effort; the page showed another (the audit card says so in amber).
  seat(R[0]!, 'chatgpt.com', 'work', { tools: ['Web search'], model: 'openai/gpt-6.1-sol', effort: 'GPT-6 Sol Medium', chat: 'ordinary' }, { modelLabel: 'GPT-6.1 Sol', names: null, effort: 'GPT-6 Luna High', tools: ['search'], chat: 'ordinary' }, 0, 140_000)
  seat(R[1]!, 'gemini.google.com', 'chat', { tools: ['Create image'], model: 'google/gemini-3.8-flash', effort: 'Medium', acceptSiteSearch: true }, { modelLabel: 'All-around help', names: '3.8 Flash', effort: 'Medium', tools: ['search', 'image'], chat: 'temporary' }, 140_000, 95_000)
  // §14.7: the image the site made, brought back through the bridge inbox and stored with the answer.
  R[1]!.response.artifacts = [art('r-w2', 'k', { id: 'a1', kind: 'image', mime: 'image/png', name: 'image-1.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'bridge', site: 'gemini.google.com' }, meta: { width: 240, height: 150 }, ext: 'png' })]
  R[1]!.bridge!.artifacts = 1
  // It made two; one travelled, the other is recorded lost `not-carried` (§14.7).
  R[1]!.bridge!.media = { images: 2 }
  R[1]!.response.artifacts.push({ ...art('r-w2', 'k', { id: 'a2', kind: 'image', mime: 'image/png', name: 'image-2.png', bytes: 0, sha256: '', source: { how: 'bridge', site: 'gemini.google.com' }, ext: 'png' }), lost: 'not-carried' })
  // The site made two images it could not bring back yet: the seat fails with the backend's line.
  const r4 = respond(T0, 'r-w4', w4, 'chatgpt.com', 30, 330_000, '')
  r4.request.messages = [{ role: 'user', content: PROMPT_K }]
  seat(r4, 'chatgpt.com', 'chat', { tools: [], model: 'openai/gpt-5.6-sol' }, { modelLabel: 'GPT-5.6 Sol', names: 'GPT-5.6 Sol', effort: null, tools: ['image'], chat: 'temporary' }, 235_000, 60_000)
  Object.assign(r4, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: the site made 2 images; bringing them back is not built yet' })
  r4.bridge!.media = { images: 2 }
  R.push(r4)
  const row = (label: string, p: Peer, text: string) => ({ label, peerId: p.id, eventId: `r-${p.id}`, text, arts: [] })
  // w1's grading runs through its same-site judge (ChatGPT's Chat, a temporary chat).
  const g1: Ev = {
    ...grade(T0, 'g-w1', w1, 'chatgpt.com', 236_000, 80_000, [row('1', w2, A[1]!), row('2', w3, A[2]!), row('3', w1, A[0]!)], [['1', 'w2', 'B', 'Concrete picture.', 'The canvas is not here.'], ['2', 'w3', 'B', 'Right.', 'Thin.'], ['3', 'w1', 'A', '—', '—']]),
    from: { role: 'council', peerId: 'w1', label: w1.judge!.model },
    surrogate: w1.judge!,
  }
  g1.to = { ...g1.to, model: w1.judge!.model, path: `chatgpt.com/bridge@${w1.judge!.route}/${w1.judge!.model}` }
  const g3 = grade(T0, 'g-w3', w3, 'groq.com', 236_100, 3_000, [row('1', w1, A[0]!), row('2', w2, A[1]!), row('3', w3, A[2]!)], [['1', 'w1', 'A', 'Thorough, with the fix.', '—'], ['2', 'w2', 'B', 'Vivid.', 'Mentions a drawing it does not show.'], ['3', 'w3', 'B', '—', '—']])
  // The winner's writer (w1's same-site judge) failed; the backend records reason 'error' and the next writer wrote.
  const s1: Ev = { ...respond(T0, 's-w1', w1, 'chatgpt.com', 320_000, 4_000, ''), step: 'synthesize', from: { role: 'council', peerId: 'w1', label: w1.judge!.model }, surrogate: w1.judge! }
  Object.assign(s1, { status: 'error', callOk: false, error: 'bridge: the page did not answer (send_failed)' })
  s1.to = { ...s1.to, model: w1.judge!.model, path: `chatgpt.com/bridge@${w1.judge!.route}/${w1.judge!.model}` }
  const s3: Ev = { ...respond(T0, 's-w3', w3, 'groq.com', 324_000, 5_000, 'Under-proofed: a dense, gummy base and big holes up top. Give the bulk an hour more, somewhere warmer, and bake when the dough has grown by half.'), step: 'synthesize', from: { role: 'council', peerId: 'w3', label: w3.model! } }
  const turn: Turn = {
    seq: 11,
    prompt: PROMPT_K,
    attachments: [],
    council: { secretary, peers: [w1, w2, w3, w4], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 330_000),
    ranking: [
      { peerId: 'w1', model: w1.model!, rank: 1, majorityGrade: 'A', grades: { w3: 'A' } },
      { peerId: 'w2', model: w2.model!, rank: 2, majorityGrade: 'B', grades: { w1: 'B', w3: 'B' } },
      { peerId: 'w3', model: w3.model!, rank: 3, majorityGrade: 'B', grades: { w1: 'B' } },
    ],
    substitutions: [{ seat: 'w1', from: w1.judge!.model, to: w3.model!, reason: 'error' }],
    synthesis: { text: s3.response.text, writerPeerId: 'w3', model: w3.model!, eventId: 's-w3' },
  }
  return { turn, events: [...R, g1, g3, s1, s3] }
}

// ---- turn N: before §14.7c, the Work seat won and its same-site judge wrote the synthesis itself (§14.7) ----

/**
 * Turn N: turn K's council, but w1 (ChatGPT · Work) wins and its judge (Chat, model `label:GPT-6`:
 * a site label with no OpenRouter row) writes the synthesis as text: the synthesize event carries
 * `surrogate`, the turn's synthesis has no brief. Shown once, "written by ChatGPT · Work's judge (Chat · GPT-6)".
 */
function turnN(T0: number): { turn: Turn; events: Ev[] } {
  const k = turnK(T0)
  const judge = { root: 'chatgpt.com@bridge', route: 'chat', model: 'label:GPT-6' }
  const n1: Peer = { ...w1, judge }
  const text = 'Under-proofed: the dense, gummy base and the big holes up top say the dough went in before it had risen enough. Give the bulk an hour more somewhere warmer, and bake when it has grown by half.'
  const syn: Ev = { ...respond(T0, 's-w1', n1, 'chatgpt.com', 320_000, 70_000, text), step: 'synthesize', from: { role: 'council', peerId: 'w1', label: judge.model }, surrogate: judge }
  syn.to = { ...syn.to, model: judge.model, path: `chatgpt.com/bridge@chat/${judge.model}` }
  const events = k.events.filter((e) => e.step !== 'synthesize')
  // Seen live: Gemini's Chat with Create image on answered with its stock sentence and no picture.
  const w2r = events.find((e) => e.id === 'r-w2')!
  w2r.response = { text: "I can't create images of that yet. Is there anything else I can help with?" }
  w2r.bridge = { ...w2r.bridge!, media: { images: 0 }, artifacts: 0 }
  const { substitutions: _s, ...rest } = k.turn
  const turn: Turn = {
    ...rest,
    seq: 12,
    council: { ...k.turn.council, peers: k.turn.council.peers.map((p) => (p.id === 'w1' ? n1 : p)) },
    finishedAt: T(T0, 390_000),
    synthesis: { text, writerPeerId: 'w1', model: judge.model, eventId: 's-w1' },
  }
  return { turn, events: [...events, syn] }
}

// ---- turn O: the picture won, and the rank-1 seat could not write (§13.4 reason 'outputs') ----

/**
 * Turn O: turn K's council; w2 (Gemini · Chat, Create image) ranks first with its picture. A
 * bridge seat reads text only, so it cannot see every ranked answer (its own picture among them):
 * the backend passes it over, records `{ seat: 'w2', reason: 'outputs', detail: 'image' }`, and w3
 * (the next seat that can) writes. The card says "… ranked first but cannot see every answer (image), so … wrote".
 */
function turnO(T0: number): { turn: Turn; events: Ev[] } {
  const k = turnK(T0)
  const events = k.events.filter((e) => e.step !== 'synthesize')
  const r1 = events.find((e) => e.id === 'r-w1')!
  r1.bridge = { ...r1.bridge!, input: { ...r1.bridge!.input!, reformatted: true } }
  const text = 'Under-proofed, as the cross-section shows: a gummy base and big holes up top. Bulk an hour longer somewhere warmer.'
  const s3: Ev = { ...respond(T0, 's-w3', w3, 'groq.com', 324_000, 5_000, text), step: 'synthesize', from: { role: 'council', peerId: 'w3', label: w3.model! } }
  const turn: Turn = {
    ...k.turn,
    seq: 14,
    ranking: [
      { peerId: 'w2', model: w2.model!, rank: 1, majorityGrade: 'A', grades: { w1: 'A', w3: 'A' } },
      { peerId: 'w3', model: w3.model!, rank: 2, majorityGrade: 'B', grades: { w1: 'B' } },
      { peerId: 'w1', model: w1.model!, rank: 3, majorityGrade: 'B', grades: { w3: 'B' } },
    ],
    substitutions: [{ seat: 'w2', from: w2.model!, to: w3.model!, reason: 'outputs', detail: 'image' }],
    synthesis: { text, writerPeerId: 'w3', model: w3.model!, eventId: 's-w3' },
  }
  return { turn, events: [...events, s3] }
}

// ---- turn P: §14.7c, the Work seat won and wrote its own synthesis; its judge only graded ----

/**
 * Turn P: turn K's council; w1 (ChatGPT · Work, Web search on) ranks first and writes its own
 * synthesis in its own mode, in an ordinary chat, with its tools (§14.7c): the call has no
 * `surrogate`, so the card says "written by ChatGPT · Work", nothing about a judge. Its answer's
 * chat is where the page showed the site saving to memory (`by.memorySaved`): one line on that card.
 */
function turnP(T0: number): { turn: Turn; events: Ev[] } {
  const k = turnK(T0)
  const events = k.events.filter((e) => e.step !== 'synthesize')
  const r1 = events.find((e) => e.id === 'r-w1')!
  r1.bridge = { ...r1.bridge!, by: { ...(r1.bridge!.by as object), memorySaved: true } }
  const text = 'Under-fermented: a dense, gummy base, small closed cells and a few big tunnels under the crust. Give the bulk an hour more somewhere warmer, and shape when the dough has grown by half.'
  const s1: Ev = { ...respond(T0, 's-w1', w1, 'chatgpt.com', 320_000, 150_000, text), step: 'synthesize' }
  s1.keyOwner = 'user'
  s1.to = { ...s1.to, host: 'chatgpt.com', path: `chatgpt.com/bridge@work/${w1.model}` }
  s1.request.endpoint = 'bridge:chatgpt.com'
  s1.request.raw = JSON.stringify({ route: 'seat', body: { site: 'chatgpt.com', mode: 'work', model: w1.model, effort: 'GPT-6 Sol Medium', tools: ['Web search'], chat: 'ordinary', step: 'synthesize' } }, null, 2)
  s1.bridge = {
    requestId: 'brq_p_s-w1', site: 'chatgpt.com', mode: 'work',
    by: { site: 'chatgpt.com', mode: 'work', modelLabel: 'GPT-6.1 Sol', names: null, effort: 'GPT-6 Sol Medium', tools: ['search'], chat: 'ordinary' },
    input: { chars: 1800, fnv: 'a1b2c3d4' },
    reply: { chars: text.length, fnv: fnv1a(text), from: 'copy' },
    finish: 'stop', status: 'done', openedAt: T(T0, 320_000), startedAt: T(T0, 329_000), finishedAt: T(T0, 470_000),
  }
  const { substitutions: _s, ...rest } = k.turn
  const turn: Turn = { ...rest, seq: 15, finishedAt: T(T0, 470_000), synthesis: { text, writerPeerId: 'w1', model: w1.model!, eventId: 's-w1' } }
  return { turn, events: [...events, s1] }
}

// ---- turn Q: the prompt's image sent to bridge seats on respond (§14.9 step 1) ----

const PROMPT_Q = 'What went wrong with this crumb? The recipe is attached.'
const q1: Peer = { id: 'q1', role: 'council', color: '#42d4f4', root: 'gemini.google.com@bridge', route: 'chat', model: 'google/gemini-3.8-flash' }
const q2: Peer = { id: 'q2', role: 'council', color: '#f032e6', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' }
const q3: Peer = { id: 'q3', role: 'council', color: '#f58231', root: 'claude.ai@bridge', route: 'chat', model: 'anthropic/claude-haiku-5.5' }

function turnQ(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const files: AttachmentMeta[] = [
    { name: 'crumb.png', type: 'image/png', size: PNG_BYTES, upload: 'Qq1xK2pR9vT4wL8nZ3cY5bHd', artifact: art('prompt', 'q', { id: 'p1', kind: 'image', mime: 'image/png', name: 'crumb.png', bytes: PNG_BYTES, sha256: PNG_SHA, source: { how: 'upload' }, meta: { width: 240, height: 150 }, ext: 'png' }) },
    { name: 'recipe.pdf', type: 'application/pdf', size: PDF_BYTES, upload: 'Qq2dF8kL1qW6eR0tY4uI7oPa', artifact: art('prompt', 'q', { id: 'p2', kind: 'pdf', mime: 'application/pdf', name: 'recipe.pdf', bytes: PDF_BYTES, sha256: PDF_SHA, source: { how: 'upload' }, meta: { pages: 1 }, ext: 'pdf' }) },
  ]
  const [p1, p2] = files.map((f) => f.artifact!) as [Artifact, Artifact]
  const imagePart: MessagePart = { type: 'artifact', eventId: 'prompt-q', id: p1.id, sha256: p1.sha256, label: 'attachment 1 (image/png)', as: 'image' }
  const line = (n: number, a: Artifact) => `[attachment ${n} (${a.mime}, ${a.name}): this model cannot take it; it is listed, not sent]`
  const A1 = 'Under-proofed: the glossy, tight band along the base and the big holes up top. The recipe\'s 5 h bulk at 24 °C is fine; the dough went in early.'
  const A3 = 'I only have the file names. A dense loaf usually means the bulk was too short for the room.'
  const R = [respond(T0, 'r-q1', q1, 'gemini.google.com', 0, 90_000, A1), respond(T0, 'r-q2', q2, 'chatgpt.com', 10, 40_000, ''), respond(T0, 'r-q3', q3, 'claude.ai', 20, 80_000, A3)]
  // The turn's thinking level as each call recorded it (the backend's shape): mapped, and not applicable.
  Object.assign(R[0]!, { thinking: { asked: 4, sent: 'High' } })
  Object.assign(R[2]!, { thinking: { asked: 4, sent: 'Extra' } })
  Object.assign(R[1]!, { thinking: { asked: 4, why: 'this model has no thinking control at the site' } })
  const file1 = { n: 1, kind: 'image', mime: p1.mime, bytes: p1.bytes, sha256: p1.sha256, name: p1.name, path: '' }
  const bridgeSeat = (e: Ev, site: string, sendsImage: boolean, at: number, took: number) => {
    e.keyOwner = 'user'
    e.to = { ...e.to, host: site, path: `${site}/bridge@chat/${e.to.model}` }
    e.request.endpoint = `bridge:${site}`
    e.request.params = {}
    // As run.ts records it: the parts the seat perceives (the image), its files in the queued body.
    e.request.messages = [{ role: 'user', content: sendsImage ? [{ type: 'text', text: PROMPT_Q }, imagePart, { type: 'text', text: line(2, p2) }] : [PROMPT_Q, line(1, p1), line(2, p2)].join('\n\n') }]
    const requestId = `brq_q_${e.id}`
    e.request.raw = JSON.stringify({ route: 'seat', body: { site, mode: 'chat', input: [{ role: 'user', content: [PROMPT_Q, sendsImage ? '[attached to this message as file 1]' : line(1, p1), line(2, p2)].join('\n\n') }], step: 'respond', ...(sendsImage ? { files: [{ ...file1, path: `bridge-outbox/OWNER/${requestId}/1` }] } : {}) } }, null, 2)
    e.bridge = { requestId, site, mode: 'chat', status: 'done', openedAt: T(T0, at), startedAt: T(T0, at + 8_000), finishedAt: T(T0, at + took) }
  }
  bridgeSeat(R[0]!, 'gemini.google.com', true, 0, 90_000)
  R[0]!.bridge = { ...R[0]!.bridge!, by: { site: 'gemini.google.com', mode: 'chat', modelLabel: 'All-around help', names: '3.8 Flash', tools: [], files: 1, chat: 'temporary' }, input: { chars: 140, fnv: fnv1a(PROMPT_Q), files: [{ n: 1, sha256: PNG_SHA }] }, reply: { chars: A1.length, fnv: fnv1a(A1), from: 'copy' }, finish: 'stop' }
  bridgeSeat(R[1]!, 'chatgpt.com', true, 10, 40_000)
  Object.assign(R[1]!, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: file_refused: the site said the file is too large (file 1)' })
  R[1]!.bridge = { ...R[1]!.bridge!, status: 'error', code: 'file_refused', kind: 'size' }
  bridgeSeat(R[2]!, 'claude.ai', false, 20, 80_000)
  R[2]!.bridge = { ...R[2]!.bridge!, input: { chars: 210, fnv: fnv1a(A3) }, reply: { chars: A3.length, fnv: fnv1a(A3), from: 'copy' }, finish: 'stop', artifacts: 3 }
  // §14.9a out of a site: any kind, stored as any seat's (a PDF, a CSV); one the page held and we could not carry.
  const CSV_Q = 'step,hours,temp_c\nbulk,5,24\nproof,1,24\n'
  R[2]!.response.artifacts = [
    art('r-q3', 'q', { id: 'a1', kind: 'pdf', mime: 'application/pdf', name: 'crumb-guide.pdf', bytes: PDF_BYTES, sha256: PDF_SHA, source: { how: 'bridge', site: 'claude.ai' }, meta: { pages: 1 }, ext: 'pdf' }),
    art('r-q3', 'q', { id: 'a2', kind: 'text', mime: 'text/csv', name: 'schedule.csv', bytes: CSV_Q.length, sha256: '3c5e7a9b1d3f5a7c9e2b4d6f8a0c1e3b5d7f9a2c4e6b8d0f1a3c5e7a9b1d3f5a', source: { how: 'bridge', site: 'claude.ai' }, text: CSV_Q, ext: 'csv' }),
    { ...art('r-q3', 'q', { id: 'a3', kind: 'binary', mime: 'application/zip', name: 'photos.zip', bytes: 0, sha256: '', source: { how: 'bridge', site: 'claude.ai' }, ext: 'zip' }), lost: 'not-carried' },
  ]
  const turn: Turn = {
    seq: 16,
    prompt: PROMPT_Q,
    attachments: files,
    council: { secretary, peers: [q1, q2, q3], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 100_000),
  }
  return { turn, events: R }
}

// ---- turn R: a first answer with acting tools allowed (§14.7d) ----

const PROMPT_R = 'Find my notes on the rye starter in Drive and tell me what went wrong.'
const a1: Peer = { id: 'a1', role: 'council', color: '#ffe119', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol', acting: true }
const a2: Peer = { id: 'a2', role: 'council', color: '#f032e6', root: 'chatgpt.com@bridge', route: 'chat', model: 'label:GPT-6', acting: true }
const a3: Peer = { id: 'a3', role: 'council', color: '#3cb44b', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol', acting: true }
const a4: Peer = { id: 'a4', role: 'council', color: '#f58231', root: 'chatgpt.com@bridge', route: 'chat', model: 'label:GPT-6', acting: true }
const a6: Peer = { id: 'a6', role: 'council', color: '#46f0f0', root: 'chatgpt.com@bridge', route: 'chat', model: 'label:GPT-6' }
const a5: Peer = { id: 'a5', role: 'council', color: '#911eb4', root: 'claude.ai@bridge', route: 'chat', model: 'anthropic/claude-haiku-5.5', acting: true }

function turnR(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A1 = 'Your Drive notes say the starter was fed 1:1:1 and used at 4 hours, before it peaked; the bulk ran 3 hours at 19 °C.'
  const A2 = 'From the notes in your Drive: the starter was young and the room cool; give both more time.'
  const A4 = 'Without your notes: a young starter and a cool room are the usual causes.'
  const R = [respond(T0, 'r-a1', a1, 'chatgpt.com', 0, 120_000, A1), respond(T0, 'r-a2', a2, 'chatgpt.com', 10, 110_000, A2), respond(T0, 'r-a3', a3, 'chatgpt.com', 20, 60_000, ''), respond(T0, 'r-a4', a4, 'chatgpt.com', 30, 70_000, A4)]
  for (const e of R) {
    e.keyOwner = 'user'
    e.to = { ...e.to, host: 'chatgpt.com', path: `chatgpt.com/bridge@chat/${e.to.model}` }
    e.request.endpoint = 'bridge:chatgpt.com'
    e.request.params = {}
    e.request.messages = [{ role: 'user', content: PROMPT_R }]
    e.request.raw = JSON.stringify({ route: 'seat', body: { site: 'chatgpt.com', mode: 'chat', tools: [], chat: 'ordinary', acting: true, input: [{ role: 'user', content: PROMPT_R }], step: 'respond' } }, null, 2)
    e.bridge = { requestId: `brq_r_${e.id}`, site: 'chatgpt.com', mode: 'chat', status: 'done', acting: true, input: { chars: PROMPT_R.length, fnv: fnv1a(PROMPT_R) }, openedAt: T(T0, 0), startedAt: T(T0, 8_000), finishedAt: T(T0, 120_000) }
  }
  // a4: the switch is on, but this respond went without acting (as a re-call would): no `acting`, the reason in its trace.
  R[3]!.request.raw = R[3]!.request.raw!.replace('"acting": true,\n', '')
  const { acting: _sent, ...a4Bridge } = R[3]!.bridge!
  R[3]!.bridge = { ...a4Bridge, by: { site: 'chatgpt.com', mode: 'chat', modelLabel: 'GPT-6', tools: [], chat: 'ordinary' }, reply: { chars: A4.length, fnv: fnv1a(A4), from: 'copy' }, finish: 'stop' }
  const r5 = respond(T0, 'r-a5', a5, 'claude.ai', 40, 50_000, '')
  r5.keyOwner = 'user'
  r5.to = { ...r5.to, host: 'claude.ai', path: `claude.ai/bridge@chat/${r5.to.model}` }
  r5.request.endpoint = 'bridge:claude.ai'
  r5.request.params = {}
  r5.request.messages = [{ role: 'user', content: PROMPT_R }]
  Object.assign(r5, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: site_error: the page showed a question from the tool and nothing answered it' })
  r5.bridge = { requestId: 'brq_r_r-a5', site: 'claude.ai', mode: 'chat', status: 'error', code: 'site_error', kind: 'needs_input', sent: true, acting: true, input: { chars: PROMPT_R.length, fnv: fnv1a(PROMPT_R) }, openedAt: T(T0, 40), startedAt: T(T0, 8_000), finishedAt: T(T0, 50_000) }
  R.push(r5)
  // a6 (chatgpt.com): refused before the send because the bridge's driver was down (§14.8, kind `driver`).
  const r6 = respond(T0, 'r-a6', a6, 'chatgpt.com', 50, 2_000, '')
  r6.keyOwner = 'user'
  r6.to = { ...r6.to, host: 'chatgpt.com', path: `chatgpt.com/bridge@chat/${r6.to.model}` }
  r6.request.endpoint = 'bridge:chatgpt.com'
  r6.request.params = {}
  r6.request.messages = [{ role: 'user', content: PROMPT_R }]
  Object.assign(r6, { id: 'r-a6', status: 'error', callOk: false, response: { text: '' }, error: 'bridge: unavailable: the driver cannot run' })
  r6.bridge = { requestId: 'brq_r_r-a6', site: 'chatgpt.com', mode: 'chat', status: 'error', code: 'unavailable', kind: 'driver', sent: false, openedAt: T(T0, 50), finishedAt: T(T0, 2_050) }
  R.push(r6)
  R[3]!.trace = [
    { kind: 'status', at: T(T0, 30), text: "bloomwinnow: not sent with acting: a re-call's input holds the secretary's reply" },
    { kind: 'status', at: T(T0, 9_000), text: 'taken' },
  ]
  R[0]!.bridge = { ...R[0]!.bridge!, by: { site: 'chatgpt.com', mode: 'chat', modelLabel: 'GPT-5.6 Sol', tools: ['connector'], chat: 'ordinary', acting: true }, reply: { chars: A1.length, fnv: fnv1a(A1), from: 'copy' }, finish: 'stop' }
  R[0]!.response = { ...R[0]!.response, actions: [{ text: 'Searched Google Drive for "rye starter"' }, { text: 'Opened "Rye starter log.docx"' }, { text: 'Read 2 pages' }], actionsCut: true }
  R[0]!.response = {
    ...R[0]!.response,
    answered: [
      { n: 1, question: 'I found two documents about your starter. Which should I use?', options: ['Rye starter log.docx', 'Bread notes 2025.gdoc', 'Both'], answer: 'Rye starter log.docx', how: 'choice' },
      { n: 2, question: 'Do you remember roughly what temperature your kitchen was at? <b>Any guess helps.</b>', answer: 'The prompt does not say; use what the notes record.', how: 'text' },
    ],
    granted: [{ n: 1, label: 'Allow once', class: 'read', text: 'ChatGPT wants to read "Rye starter log.docx" from Google Drive.\nIt will not change the file.' }],
  }
  R[0]!.trace = [...(R[0]!.trace ?? []), { kind: 'status', at: T(T0, 60_000), text: 'bloomwinnow: 2 questions answered for you at the site' }, { kind: 'status', at: T(T0, 60_000), text: 'bloomwinnow: 1 step allowed to proceed' }]
  R[0]!.request.raw = R[0]!.request.raw!.replace('"acting": true,\n', '"acting": true,\n    "answerQuestions": true,\n    "grantProceed": true,\n')
  r5.bridge = { ...r5.bridge!, address: 'https://claude.ai/chat/3f1c9a2e-5b7d-4e0a-9c1f-2a6b8d4e7f10' }
  r5.response = { ...r5.response, answered: [{ n: 1, question: 'Should I look in your Drive or in your email?', options: ['Drive', 'Email'], answer: 'Drive', how: 'choice' }], grantedDropped: 1 }
  R[1]!.bridge = { ...R[1]!.bridge!, by: { site: 'chatgpt.com', mode: 'chat', modelLabel: 'GPT-6', tools: ['connector'], chat: 'ordinary', acting: true }, reply: { chars: A2.length, fnv: fnv1a(A2), from: 'copy' }, finish: 'stop' }
  Object.assign(R[2]!, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: unavailable: the page stopped answering after the send' })
  R[2]!.bridge = { ...R[2]!.bridge!, status: 'error', code: 'unavailable', kind: 'page', sent: true }
  const turn: Turn = {
    seq: 1,
    prompt: PROMPT_R,
    attachments: [],
    council: { secretary, peers: [a1, a2, a3, a4, a5, a6], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 125_000),
  }
  return { turn, events: R }
}

// ---- turn S: a research seat researching (§14.10) ----

const PROMPT_S = 'What does the research say about rye sourdough and blood sugar?'
const s1: Peer = { id: 's1', role: 'council', color: '#42d4f4', root: 'gemini.google.com@bridge', route: 'chat', model: 'google/gemini-3.8-flash', effort: 'Medium', tools: ['Deep research'], long: true }
const s2: Peer = { id: 's2', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }

/**
 * Turn S, started 22 minutes ago: gemini's Deep research (a long seat) was answered `running`;
 * before it started the site showed its plan (started as offered) and asked one question
 * (answered once with the fixed line). Two checks found it still running; the turn is parked on
 * the long run (no request open) until the next check. The free seat's answer is kept.
 */
function turnS(T0: number, now: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const A2 = 'Rye sourdough tends to give a lower glucose and insulin response than wheat bread in small trials; the acids and the rye fibre both play a part.'
  const rs1 = respond(T0, 'r-s1', s1, 'gemini.google.com', 0, 0, '')
  const rs2 = respond(T0, 'r-s2', s2, 'groq.com', 10, 7_000, A2)
  for (const e of [rs1, rs2]) e.request.messages = [{ role: 'user', content: PROMPT_S }]
  rs2.callKey = 'k-respond-s2-0'
  rs2.done = true
  rs2.callOk = true
  const checkAt = now + 7 * 60_000
  Object.assign(rs1, { status: 'awaiting', receivedAt: undefined, response: { text: '' }, keyOwner: 'user', to: { ...rs1.to, path: 'gemini.google.com/bridge@chat/google/gemini-3.8-flash', host: 'gemini.google.com' }, request: { ...rs1.request, endpoint: 'bridge:gemini.google.com', params: {} }, callKey: 'k-respond-s1-0' })
  rs1.request.raw = JSON.stringify({ route: 'seat', body: { site: 'gemini.google.com', mode: 'chat', model: 'google/gemini-3.8-flash', effort: 'Medium', tools: ['Deep research'], chat: 'ordinary', long: true, input: [{ role: 'user', content: PROMPT_S }], step: 'respond' } }, null, 2)
  rs1.bridge = {
    requestId: 'brq_s_r-s1-check-2',
    site: 'gemini.google.com',
    mode: 'chat',
    status: 'running',
    input: { chars: PROMPT_S.length, fnv: fnv1a(PROMPT_S) },
    openedAt: T(T0, 400),
    startedAt: T(T0, 9_000),
    long: {
      run: '6f1c0a9e3b7d42e18c5a0f2d',
      startedAt: T(T0, 95_000),
      retryAfter: 900,
      nextCheckAt: checkAt,
      runningRequestId: 'brq_s_r-s1-check-2',
      checks: 2,
      asked: [
        { at: T(T0, 40_000), asked: 'plan', answered: 'start' },
        { at: T(T0, 70_000), asked: 'question', answered: 'line' },
      ],
    },
  }
  rs1.trace = statusItems(T0, [
    ['taken', 9_000],
    ['the site showed its research plan; the bridge started it (its own start control)', 40_000],
    ['the site asked a question before researching; the bridge answered "Proceed with your best reading of the request; ask nothing further."', 70_000],
    ['bloomwinnow: researching at gemini.google.com; next check no sooner than 21:47Z (the bridge\'s retryAfter, 300 s)', 95_000],
    ['check 1 on the research run sent', 395_000],
    ['check 2 on the research run sent', 995_000],
  ])
  const turn: Turn = {
    seq: 8,
    prompt: PROMPT_S,
    attachments: [],
    council: { secretary, peers: [s1, s2], stop: 1, grounding: 'off', level: 1 },
    status: 'parked',
    startedAt: T0,
    legs: 4,
    arrivals: ['s2'],
    parked: {
      since: T(T0, 995_000),
      wakeAt: checkAt,
      waitingOn: [{ kind: 'bridge', peerId: 's1', step: 'respond', eventId: 'r-s1', requestId: '', site: 'gemini.google.com', long: { run: '6f1c0a9e3b7d42e18c5a0f2d', checkAt } }],
    },
  }
  return { turn, events: [rs1, rs2] }
}

// ---- turn L: cancelled while two bridge seats were out (§14.4) ----

const PROMPT_L = 'Is rye starter faster than wheat starter?'
const l1: Peer = { id: 'l1', role: 'council', color: '#ffe119', root: 'chatgpt.com@bridge', route: 'chat', model: 'openai/gpt-5.6-sol' }
const l2: Peer = { id: 'l2', role: 'council', color: '#42d4f4', root: 'gemini.google.com@bridge', route: 'chat', model: 'google/gemini-3.8-flash' }
const l3: Peer = { id: 'l3', role: 'council', color: '#3cb44b', root: 'free', route: '*', model: 'openai/gpt-oss-120b' }

/** Turn L: cancelled. One bridge event closed by the backend; one left awaiting (as before that fix): both say so. */
function turnL(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const R = [respond(T0, 'r-l1', l1, 'chatgpt.com', 0, 40_000, ''), respond(T0, 'r-l2', l2, 'gemini.google.com', 10, 40_000, ''), respond(T0, 'r-l3', l3, 'groq.com', 20, 2_500, 'Usually yes: rye ferments faster, so a rye starter peaks sooner.')]
  for (const e of R) e.request.messages = [{ role: 'user', content: PROMPT_L }]
  const [r1, r2] = R as [Ev, Ev]
  Object.assign(r1, { status: 'error', callOk: false, response: { text: '' }, error: 'bridge: the turn was cancelled', keyOwner: 'user' })
  r1.bridge = { requestId: 'brq_l_1', site: 'chatgpt.com', mode: 'chat', status: 'cancelled', openedAt: T(T0, 0), startedAt: T(T0, 9_000), finishedAt: T(T0, 40_000) }
  Object.assign(r2, { status: 'awaiting', response: { text: '' }, keyOwner: 'user' })
  delete (r2 as Partial<Ev>).receivedAt
  r2.bridge = { requestId: 'brq_l_2', site: 'gemini.google.com', mode: 'chat', status: 'queued' }
  const turn: Turn = {
    seq: 12,
    prompt: PROMPT_L,
    attachments: [],
    council: { secretary, peers: [l1, l2, l3], stop: 1, grounding: 'off', level: 1 },
    status: 'error',
    error: 'cancelled',
    cancelRequested: true,
    startedAt: T0,
    finishedAt: T(T0, 40_000),
  }
  return { turn, events: R }
}

// ---- turn M: a 12-page PDF sent as page images to a model that takes images but not files (§13.3) ----

const PROMPT_M = 'Does this baking manual agree with my notes?'
const n1: Peer = { id: 'n1', role: 'council', color: '#ffe119', root: 'free', route: '*', model: 'meta-llama/llama-5-scout' }
const n2: Peer = { id: 'n2', role: 'council', color: '#42d4f4', ...OR, model: 'google/gemini-3.8-flash' }

function turnM(T0: number): { turn: Turn; events: Ev[] } {
  seq = 0
  const manual: AttachmentMeta = {
    name: 'manual.pdf', type: 'application/pdf', size: PDF_BYTES, upload: 'Mm1nN2bB3vV4cC5xX6zZ7aA8',
    artifact: { ...art('prompt', 'm', { id: 'p1', kind: 'pdf', mime: 'application/pdf', name: 'manual.pdf', bytes: PDF_BYTES, sha256: PDF_SHA, source: { how: 'upload' }, meta: { pages: 12 }, ext: 'pdf' }) },
  }
  const label = 'attachment 1 (application/pdf)'
  const pages: MessagePart[] = [{ type: 'text', text: `${label}, pages 1–8 of 12 as images:\n` }]
  for (let i = 1; i <= 8; i++) pages.push({ type: 'artifact', eventId: 'prompt-m', id: 'p1', sha256: PDF_SHA, label: `${label}, page ${i}`, as: 'image', page: i, altered: `page ${i} of 12, rendered from application/pdf` }, { type: 'text', text: '\n' })
  pages.push({ type: 'text', text: `[${label}: pages 9–12 not shown]\n` })
  const R = [
    respond(T0, 'r-n1', n1, 'groq.com', 0, 6_000, 'Mostly: the manual (pages 1–8) proofs at 24 °C, warmer than your 19 °C; I could not see pages 9–12.'),
    respond(T0, 'r-n2', n2, 'openrouter.com', 10, 9_000, 'Yes, except bulk temperature: the manual says 24 °C and your notes 19 °C.'),
  ]
  R[0]!.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_M }, ...pages] }]
  R[1]!.request.messages = [{ role: 'user', content: [{ type: 'text', text: PROMPT_M }, { type: 'artifact', eventId: 'prompt-m', id: 'p1', sha256: PDF_SHA, label, as: 'file' }] }]
  const turn: Turn = {
    seq: 13,
    prompt: PROMPT_M,
    attachments: [manual],
    council: { secretary, peers: [n1, n2], stop: 1, grounding: 'off', level: 1 },
    status: 'done',
    startedAt: T0,
    finishedAt: T(T0, 10_000),
  }
  return { turn, events: R }
}

export const ARTIFACT_TIDS = ['a', 'b', 'c', 'd', 'e', 'g', 'f', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's'] as const

/** The turns, oldest first, as Firestore would hold them (F is parked). */
export function artifactTurns(T0: number): { id: string; turn: Turn; events: Ev[] }[] {
  return [
    { id: 'a', ...turnA(T0 - 3_600_000) },
    { id: 'b', ...turnB(T0 - 3_000_000) },
    { id: 'c', ...turnC(T0 - 2_400_000) },
    // Started 20 minutes ago: one job still running, one stored late, one given up.
    { id: 'd', ...turnD(T0 - 20 * 60_000, T0) },
    { id: 'e', ...turnE(T0 - 5 * 60_000) },
    // Finished a minute before F started: three bridge calls, one done, one errored, one expired.
    { id: 'g', ...turnG(T0 - 15 * 60_000) },
    // Started 2 minutes ago, parked on its bridge seat.
    { id: 'f', ...turnF(T0 - 2 * 60_000, T0) },
    // A turn sent with four files: three read, one not kept (§13.9).
    { id: 'h', ...turnH(T0 - 60_000) },
    // One seat sees the image: the blind ones step aside from judging, and it writes for the blind winner.
    { id: 'i', ...turnI(T0 - 50_000) },
    // No seat sees the image: every judge grades from the line naming it (partial).
    { id: 'j', ...turnJ(T0 - 40_000) },
    // Tools on two bridge seats; ChatGPT's Work answers in an ordinary chat, its Chat grades for it.
    { id: 'k', ...turnK(T0 - 30_000) },
    // Cancelled while two bridge seats were out.
    { id: 'l', ...turnL(T0 - 20_000) },
    // A 12-page PDF: one seat sent pages 1–8 as images, the other the file.
    { id: 'm', ...turnM(T0 - 10_000) },
    // Before §14.7c: the Work seat won; its judge wrote the synthesis itself (no brief).
    { id: 'n', ...turnN(T0 - 5_000) },
    // A picture won; the rank-1 bridge seat could not see every answer, so the next seat wrote.
    { id: 'o', ...turnO(T0 - 2_000) },
    // §14.7c: the Work seat won and wrote its own synthesis; the site saved to memory from its answer's chat.
    { id: 'p', ...turnP(T0 - 1_500) },
    // §14.9: the prompt's image sent to Gemini's Chat; ChatGPT's Chat refused it; claude.ai takes none.
    { id: 'q', ...turnQ(T0 - 1_000) },
    // §14.7d: a first answer with acting tools allowed: actions shown, not shown, failed after the send.
    { id: 'r', ...turnR(T0 - 500) },
    // §14.10: a research seat researching: started 22 minutes ago, two checks, the next one due.
    { id: 's', ...turnS(T0 - 22 * 60_000, T0) },
  ]
}
