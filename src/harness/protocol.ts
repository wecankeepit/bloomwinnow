/**
 * Run contract §19 "A harness in the visitor's browser": what bloomwinnow's page /work-on.html and the site that shows it say to each other. Pure.
 *
 *   site → page   { type: 'bw-hello' } until answered; { type: 'bw-work', id, job, repo?, commit?, wish, patch?, tools?, ticket? }; { type: 'bw-stop', id };
 *                 { type: 'bw-outcome', id, good } once it is known whether the result is in the page and does something
 *   page → site   { type: 'bw-ready', can, jobs }; { type: 'bw-progress', id, say }; { type: 'bw-done', id, … }; { type: 'bw-failed', id, kind, say }
 *
 * `council` puts one question to `ais` (2 or 3) AIs side by side; `bw-progress` and `bw-done` then carry `council`, as the window of §17 does.
 *
 * The site names a job, never a harness or a model. What comes back was made in the visitor's browser, so the site treats it as something the visitor typed.
 */

import type { Council } from '../ask/protocol'

/** Public repositories of this owner only: the page is not a free machine for everybody's code. */
export const REPO_OWNER = 'wecankeepit'
export const JOBS = ['change-repo', 'answer', 'council'] as const
export type Job = (typeof JOBS)[number]
export const MAX_WISH = 20_000
/** A question comes with the conversation before it, and from a site's prompt box with the page and the files its answer needs. */
export const MAX_QUESTION = 250_000
/** Each AI of a council also reads the others' answers. */
const MAX_COUNCIL = 100_000
export const MAX_AIS = 3
export const MAX_PATCH = 1_000_000

/** `change-repo` changes a repository; `answer` answers a question, with a computer at hand but no repository. */
export type Work = Change | Question
export interface Many {
  id: string
  job: 'council'
  wish: string
  ais: number
  ticket?: string
}
export interface Question {
  id: string
  job: 'answer'
  wish: string
  /** The question brings all its answer needs: one model call, without a harness, a computer or the web. */
  tools?: 'none'
  ticket?: string
}
export interface Change {
  id: string
  job: 'change-repo'
  repo: string
  /** Missing: the newest one. `bw-done` names the one used. */
  commit?: string
  wish: string
  /** The visitor's own earlier changes, a unified diff against `commit`. */
  patch?: string
  /** From bloomwinnow to the site's own server, for this one wish: opens bloomwinnow's own free models. Without it the page uses those anybody can call. */
  ticket?: string
}
export type FromSite = { type: 'bw-hello' } | ({ type: 'bw-work' } & (Work | Many)) | { type: 'bw-stop'; id: string } | { type: 'bw-outcome'; id: string; good: boolean }

export type FailKind = 'unsupported' | 'allowance' | 'stopped' | 'patch' | 'failed'
export interface Done {
  type: 'bw-done'
  id: string
  /** The harness's last message. */
  reply: string
  commit?: string
  /** One unified diff against `commit`, the earlier changes included. */
  patch?: string
  /** This wish alone: the diff against the state it started from; empty when nothing changed. */
  step?: string
  /** For display only. */
  by: { harness: string; model: string }
  place: 'browser'
  seconds: number
  calls: number
  /** True when the time or the number of calls ran out: the patch is what stood then. */
  cut: boolean
  council?: Council
}
export interface Failed {
  type: 'bw-failed'
  id: string
  kind: FailKind
  say: string
  /** What there was of a run, for whoever looks into it and not for the visitor: the model that answered last, the calls of all tries, and the harness's last step. */
  model?: string
  calls?: number
  seconds?: number
  last?: string
  tries?: number
}
export type ToSite = { type: 'bw-ready'; can: boolean; jobs: Job[] } | { type: 'bw-progress'; id: string; say: string; council?: Council } | Done | Failed

/** A site's message, or undefined for anything else. */
export function readFromSite(data: unknown): FromSite | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (d.type === 'bw-hello') return { type: 'bw-hello' }
  if (typeof d.id !== 'string' || !d.id || d.id.length > 100) return undefined
  if (d.type === 'bw-outcome') return typeof d.good === 'boolean' ? { type: 'bw-outcome', id: d.id, good: d.good } : undefined
  if (d.type === 'bw-stop') return { type: 'bw-stop', id: d.id }
  if (d.type !== 'bw-work' || !JOBS.includes(d.job as Job)) return undefined
  const { repo, commit, wish, patch, tools, ticket } = d
  if (typeof wish !== 'string' || !wish.trim() || wish.length > (d.job === 'change-repo' ? MAX_WISH : d.job === 'council' ? MAX_COUNCIL : MAX_QUESTION)) return undefined
  if (ticket !== undefined && (typeof ticket !== 'string' || !/^[0-9a-f.-]{1,100}$/.test(ticket))) return undefined
  if (d.job === 'answer' && tools !== undefined && tools !== 'none') return undefined
  if (d.job === 'answer') return { type: 'bw-work', id: d.id, job: 'answer', wish, ...(tools === 'none' ? { tools } : {}), ...(ticket ? { ticket } : {}) }
  if (d.job === 'council') return { type: 'bw-work', id: d.id, job: 'council', wish, ais: Number.isInteger(d.ais) ? Math.min(MAX_AIS, Math.max(2, d.ais as number)) : MAX_AIS, ...(ticket ? { ticket } : {}) }
  if (typeof repo !== 'string' || !new RegExp(`^${REPO_OWNER}/[A-Za-z0-9._-]{1,100}$`).test(repo) || repo.endsWith('/..') || repo.endsWith('/.')) return undefined
  if (commit !== undefined && (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit))) return undefined
  if (patch !== undefined && (typeof patch !== 'string' || patch.length > MAX_PATCH)) return undefined
  return { type: 'bw-work', id: d.id, job: 'change-repo', repo, wish, ...(commit ? { commit } : {}), ...(patch ? { patch } : {}), ...(ticket ? { ticket } : {}) }
}
