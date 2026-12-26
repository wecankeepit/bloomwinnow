/**
 * `system/catalog.media` entries for the picker (§13.6), added to the live catalog in dev with
 * `?catalog=media`. Illustrative: makers, names, scores and routes are made up to the settled
 * draft shape (MediaEntry), about 170 entries plus some OpenRouter-only ones AA does not list,
 * so the picker is exercised at the size the real lists will have.
 */
import { MEDIA_CATEGORIES, type MediaCategory, type MediaEntry } from '../council/media'

const MAKERS: Record<MediaCategory, string[]> = {
  'text-to-image': ['black-forest-labs', 'openai', 'google', 'recraft', 'bytedance-seed', 'qwen', 'krea', 'ideogram', 'midjourney', 'tencent', 'microsoft', 'x-ai'],
  'image-editing': ['black-forest-labs', 'openai', 'google', 'qwen', 'bytedance-seed', 'recraft'],
  'text-to-video': ['google', 'kwaivgi', 'bytedance', 'minimax', 'alibaba', 'runway', 'luma', 'x-ai'],
  'image-to-video': ['google', 'kwaivgi', 'bytedance', 'minimax', 'alibaba', 'runway', 'heygen'],
  'text-to-video-audio': ['google', 'openai', 'kwaivgi', 'bytedance'],
  'image-to-video-audio': ['google', 'kwaivgi', 'bytedance'],
  'text-to-speech': ['elevenlabs', 'fish-audio', 'microsoft', 'heygen', 'google', 'mistralai', 'minimax', 'openai', 'cartesia'],
  'speech-to-speech': ['openai', 'google', 'elevenlabs', 'qwen'],
  'speech-to-text': ['openai', 'deepgram', 'elevenlabs', 'mistralai', 'google', 'assemblyai'],
  'music-instrumental': ['google', 'elevenlabs', 'stability', 'suno'],
  'music-with-vocals': ['suno', 'elevenlabs', 'udio', 'google'],
}
const PER: Record<MediaCategory, number> = {
  'text-to-image': 34,
  'image-editing': 16,
  'text-to-video': 22,
  'image-to-video': 18,
  'text-to-video-audio': 8,
  'image-to-video-audio': 6,
  'text-to-speech': 26,
  'speech-to-speech': 8,
  'speech-to-text': 14,
  'music-instrumental': 7,
  'music-with-vocals': 7,
}
/** Per category, as the backend's CATEGORIES table has it (functions/src/media-catalog.ts). */
const KIND: Record<MediaCategory, Pick<MediaEntry, 'out' | 'wire' | 'needs' | 'in'>> = {
  'text-to-image': { out: ['image'], wire: 'image' },
  'image-editing': { out: ['image'], wire: 'image', needs: 'image', in: ['image'] },
  'text-to-video': { out: ['video'], wire: 'video' },
  'image-to-video': { out: ['video'], wire: 'video', needs: 'image', in: ['image'] },
  'text-to-video-audio': { out: ['video'], wire: 'video' },
  'image-to-video-audio': { out: ['video'], wire: 'video', needs: 'image', in: ['image'] },
  'text-to-speech': { out: ['speech'], wire: 'speech' },
  'speech-to-speech': { out: ['speech'], needs: 'audio', in: ['audio'] },
  'speech-to-text': { out: ['text'], needs: 'audio', in: ['audio'] },
  'music-instrumental': { out: ['audio'], wire: 'music' },
  'music-with-vocals': { out: ['audio'], wire: 'music' },
}

/** Deterministic noise, so the fixture is the same on every load. */
const rnd = (n: number) => {
  const x = Math.sin(n * 9301 + 49297) * 233280
  return x - Math.floor(x)
}

export const MEDIA_FIXTURE: MediaEntry[] = [
  ...MEDIA_CATEGORIES.flatMap((c, ci) =>
    Array.from({ length: PER[c] }, (_, i): MediaEntry => {
      const maker = MAKERS[c][i % MAKERS[c].length]!
      const n = ci * 100 + i
      const r = rnd(n)
      const slug = `${c.replace(/-/g, '')}-${['pro', 'flash', 'turbo', 'max', 'lite', 'ultra', 'v2', 'v3', 'preview'][i % 9]}-${i + 1}`
      const unit = c.includes('video') ? 'second' : c.includes('image') ? 'image' : c.startsWith('music') ? 'track' : c === 'text-to-speech' ? '1k characters' : 'minute'
      const usd = Math.round((c.includes('video') ? 0.05 + rnd(n + 2) * 0.5 : c.includes('image') ? 0.003 + rnd(n + 2) * 0.12 : 0.01 + rnd(n + 2) * 0.3) * 1000) / 1000
      // OpenRouter's lists carry a per-unit price; fal routes have none.
      // Every route carries its wire; OpenRouter prices speech and video only; fal routes are unpriced.
      const wire = KIND[c].wire ?? 'image'
      const priced = (c.includes('video') || c === 'text-to-speech') && i % 7 !== 3
      const or = { root: 'openrouter@api' as const, model: `${maker}/${slug}`, how: 'maker+name' as const, wire, ...(priced ? { price: { usd, unit: unit as 'second' } } : {}) }
      const fal = { root: 'fal@api' as const, model: `fal-ai/${maker}/${slug}`, how: 'name' as const, wire }
      // About a third on OpenRouter, a third on fal.ai, some on both, a fifth nowhere yet. Audio-input
      // categories have no routes at all (as the backend writes them).
      const routes = KIND[c].needs === 'audio' || r < 0.2 ? [] : r < 0.55 ? [or] : r < 0.85 ? [fal] : [or, fal]
      const score: Record<string, number> =
        c === 'speech-to-text'
          ? { wer: Math.round((4 + rnd(n + 1) * 14) * 10) / 10 }
          : c === 'speech-to-speech'
            ? { bba: Math.round(rnd(n + 1) * 100), fdb: Math.round(rnd(n + 3) * 100), tauVoice: Math.round(rnd(n + 4) * 100) }
            : { elo: Math.round(900 + rnd(n + 1) * 450), ci95: 12 }
      return { id: `aa:${c}:${n}`, name: `${maker} ${slug}`, maker, slug, category: c, score, ...KIND[c], routes }
    }),
  ),
  // An image chat model also in `models` (live id): the chat wire, listed in its category, can judge.
  { id: 'aa:text-to-image:nano-banana', name: 'Gemini Nano Banana 2.1', maker: 'google', category: 'text-to-image', score: { elo: 1342, ci95: 8 }, out: ['text', 'image'], in: ['image'], routes: [{ root: 'openrouter@api', model: 'google/gemini-nano-banana-2.1', how: 'exact-id', wire: 'chat' }] },
  // A speech model served free on the system key: offered on free seats.
  { id: 'aa:text-to-speech:fish-free', name: 'Fish Audio S2.1 Pro (free)', maker: 'fish-audio', category: 'text-to-speech', score: { elo: 1080 }, out: ['speech'], wire: 'speech', routes: [{ root: 'free', model: 'fish-audio/s2.1-pro-free:free', how: 'exact-id', wire: 'speech', price: { usd: 0, unit: '1k characters' } }] },
  // OpenRouter media models AA does not list: unranked, with their one route.
  ...['sourceful/riverflow-2', 'krea/krea-2', 'microsoft/mai-image-2'].map(
    (m): MediaEntry => ({ id: `or:${m}`, name: m.split('/')[1]!, maker: m.split('/')[0]!, category: 'text-to-image', out: ['image'], wire: 'image', routes: [{ root: 'openrouter@api', model: m, how: 'exact-id', wire: 'image' }] }),
  ),
]
