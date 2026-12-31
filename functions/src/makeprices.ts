import type { Shape } from './make.js'
import { VIDEO_PRICES_STALE_DAYS } from './video.js'

export const MAKE_MONTH_USD: number | undefined = 10

let forcedMonth: number | null | undefined
/** Tests only: the account's monthly figure (a number), none (null), or the constant (undefined). */
export const forceMakeMonthUsd = (v: number | null | undefined): void => {
  forcedMonth = v
}
export const makeMonthUsd = (): number | undefined => (forcedMonth === undefined ? MAKE_MONTH_USD : (forcedMonth ?? undefined))

export const MAKE_HEYGEN_ENTRY: string | undefined = undefined

export interface MakeRate {
  /** As the endpoint spells it ("720p", "4K"). Absent: the rate does not depend on the resolution. */
  resolution?: string
  /** Absent: the same with or without sound. */
  sound?: boolean
  usdPerSecond: number
}

export interface MakePrice {
  /** The page the rates were read on. */
  source: string
  /** The day it was read (UTC). */
  read: string
  rates: readonly MakeRate[]
}

export const MAKE_PRICES: Readonly<Record<string, MakePrice>> = {
  'fal/kling/v4/text-to-video': {
    source: 'https://fal.ai/models/kling/v4/text-to-video/llms.txt',
    read: '2026-12-25',
    rates: [
      { resolution: '720p', usdPerSecond: 0.157 },
      { resolution: '1080p', usdPerSecond: 0.235 },
      { resolution: '4K', usdPerSecond: 0.549 },
    ],
  },
  'fal/fal-ai/kling-video/o3/standard/text-to-video': {
    source: 'https://fal.ai/models/fal-ai/kling-video/o3/standard/text-to-video/llms.txt',
    read: '2026-12-25',
    rates: [
      { sound: false, usdPerSecond: 0.084 },
      { sound: true, usdPerSecond: 0.112 },
    ],
  },
  'heygen/video-agent': {
    source: 'https://platform.heygen.com/pricing (signed in; "Video Agent, Prompt to Video")',
    read: '2026-12-26',
    rates: [{ usdPerSecond: 0.097 }],
  },
  // Google bills Omni by output tokens (a rate per second of each resolution, with sound); OpenRouter's list carries the same four per-second figures as SKUs (read the same day).
  // The table is here so a stale or odd listing can never lower the price held to a cap: the dearer of the two is used.
  'openrouter/google/gemini-omni-1.2-flash': {
    source: 'https://ai.google.dev/gemini-api/docs/pricing#gemini-omni-1.2-flash',
    read: '2026-12-25',
    rates: [
      { resolution: '360p', usdPerSecond: 0.023172 },
      { resolution: '720p', usdPerSecond: 0.069504 },
      { resolution: '1080p', usdPerSecond: 0.104256 },
      { resolution: '4K', usdPerSecond: 0.208512 },
    ],
  },
}

/**
 * Makers that take a length only as a wish (it goes in the prompt) and bill by the length they made: the price of the length asked is held to the caps and reserved this many times over,
 * and set right from the file's own measured length. A guess until a real make is measured. It is no ceiling at the provider: HeyGen makes videos of up to 30 minutes, and only the
 * prepaid balance there stops it.
 */
export const MAKE_OVERRUN: Readonly<Record<string, number>> = { 'heygen/video-agent': 2 }
export const budgetOf = (maker: string, estimateUsd: number): number => Math.round(estimateUsd * (Object.hasOwn(MAKE_OVERRUN, maker) ? MAKE_OVERRUN[maker]! : 1) * 1e4) / 1e4

/** The makers that have a dated row: what an ask may name beyond a model OpenRouter lists. */
export const TABLE_MAKERS: readonly string[] = Object.keys(MAKE_PRICES)

const dayMs = (read: string) => Date.parse(`${read}T00:00:00Z`)
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
/** Rounded up to a hundredth of a cent, as make.ts does: an estimate checked against a cap never rounds down. */
const up = (usd: number): number => Math.ceil(usd * 1e4 - 1e-6) / 1e4

export type TablePrice = { ok: true; usd: number; basis: string } | { ok: false; why: string }

/**
 * `maker`'s price from our own table: the dearest rate that could apply to `shape` (no resolution named: any resolution; no sound named: either), times the length. Refused in words when the
 * maker has no row, the row is over 120 days old, the length is not named, or no rate fits the resolution asked. `table` is the one searched (tests pass their own).
 */
export function tablePriceOf(maker: string, shape: Shape, now: number, table: Readonly<Record<string, MakePrice>> = MAKE_PRICES): TablePrice {
  const row = Object.hasOwn(table, maker) ? table[maker] : undefined
  if (!row) return { ok: false, why: `bloomwinnow has no dated price for ${maker}` }
  const age = (now - dayMs(row.read)) / 86_400_000
  if (!(age <= VIDEO_PRICES_STALE_DAYS)) return { ok: false, why: `bloomwinnow's price for ${maker} was read on ${row.read} (${row.source}) and is over ${VIDEO_PRICES_STALE_DAYS} days old, so it is refused until it is read again` }
  if (shape.seconds === undefined) return { ok: false, why: 'the length is not named, and a price a second cannot be held to a cap without it: name shape.seconds' }
  const res = shape.resolution
  const byRes = res === undefined ? row.rates : row.rates.filter((r) => r.resolution !== undefined && same(r.resolution, res))
  const fits = byRes.filter((r) => shape.sound === undefined || r.sound === undefined || r.sound === shape.sound)
  if (!fits.length) return { ok: false, why: `bloomwinnow's price table for ${maker} has no rate for ${shape.resolution ?? 'this shape'}${shape.sound !== undefined ? ` with sound ${shape.sound ? 'on' : 'off'}` : ''}` }
  const top = fits.reduce((a, b) => (b.usdPerSecond > a.usdPerSecond ? b : a))
  const usd = up(top.usdPerSecond * shape.seconds)
  return { ok: true, usd, basis: `${row.source}, read ${row.read}: $${top.usdPerSecond} a second${top.resolution ? ` at ${top.resolution}` : ''}${top.sound !== undefined ? ` ${top.sound ? 'with' : 'without'} sound` : ''}${shape.resolution === undefined && row.rates.some((r) => r.resolution) ? ' (the dearest resolution, none named)' : ''} × ${shape.seconds} s` }
}
