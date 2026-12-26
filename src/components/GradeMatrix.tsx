import { useState, type ReactNode } from 'react'
import { collapsedLabel, shownModel, type Peer } from '../council/council'
import type { Grade, RankEntry, SkippedCell } from '../council/run-types'
import { chipStyle, rankText, type GradeGap, type Matrix } from '../council/run-view'

const TONE: Record<Grade, string> = {
  A: 'text-emerald-500',
  B: 'text-lime-500',
  C: 'text-amber-500',
  D: 'text-orange-500',
  F: 'text-red-500',
}

/** What a header says: the seat's chip label; the title names the model that actually served. */
export interface Served {
  text: string
  title: string
}

const Swatch = ({ peer, served }: { peer: Peer; served?: Served }) => (
  <span
    className="inline-block max-w-32 truncate rounded px-1 py-px font-mono text-[11px] font-medium"
    style={chipStyle(peer)}
    title={served?.title ?? shownModel(peer.model)}
  >
    {served?.text ?? collapsedLabel(peer)}
  </span>
)

/**
 * A legend mark: a small boxed letter, the same in the legend and beside a column head, so it
 * never reads as the end of the seat's label ("heygen@free" then "s", not "heygen@frees").
 */
const Mark = ({ tone, title, children }: { tone: string; title?: string; children: ReactNode }) => (
  <span
    className={`ml-1 inline-block cursor-help rounded border border-current/50 px-1 align-middle font-mono text-[10px] leading-[13px] font-semibold ${tone}`}
    title={title}
    aria-label={title}
  >
    {children}
  </span>
)

/**
 * Graders across, receivers down, one letter per cell. Self cells are dimmed (recorded,
 * not ranked). Hover or tap a cell for the grader's two rationales.
 */
export function GradeMatrix({
  graders,
  receivers,
  matrix,
  ranking,
  rowServed,
  colServed,
  skipped,
  answersOnly,
  aside,
  notJudged,
  gaps,
}: {
  graders: Peer[]
  receivers: Peer[]
  matrix: Matrix
  ranking?: RankEntry[]
  /** Per peer: the model that served its response (rows) and its grades (columns). */
  rowServed?: Map<string, Served>
  colServed?: Map<string, Served>
  /** §13.3: cells not asked for, with why ("cannot perceive video"). */
  skipped?: SkippedCell[]
  /** §13.3: seats that answer only (a row, no column). */
  answersOnly?: Set<string>
  /** §13.9: graders that stepped aside for the prompt's files, with why ("could not see attachment 1 (image)"). */
  aside?: Map<string, string>
  /** §13.9: the one seat that saw a file, ranked without grades, with why. */
  notJudged?: Map<string, string>
  /** Under the table: graders whose grade failed, and skipped cells, in plain words (run-view gradeGaps). */
  gaps?: GradeGap[]
}) {
  const [hover, setHover] = useState<{ g: string; r: string } | null>(null)
  const [pinned, setPinned] = useState<{ g: string; r: string } | null>(null)
  const sel = hover ?? pinned
  const cell = sel ? matrix.get(sel.g)?.get(sel.r) : undefined
  const rankOf = (id: string) => ranking?.find((x) => x.peerId === id)
  const name = (id: string) => [...graders, ...receivers].find((p) => p.id === id)
  const skip = (g: string, r: string) => skipped?.find((c) => c.graderPeerId === g && c.peerId === r)?.reason

  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3">
      <div className="mb-2 text-xs text-muted-foreground">
        grades · graders across, responses down
        {skipped?.length ? ' · – skipped (hover for why)' : ''}
        {graders.some((g) => g.judge) && (
          <>
            {' · '}
            <Mark tone="text-violet-500">s</Mark> judged by a surrogate
          </>
        )}
        {[...matrix.values()].some((col) => [...col.values()].some((c) => c.partial)) && (
          <>
            {' · '}
            <Mark tone="text-amber-500">p</Mark> partial
          </>
        )}
      </div>
      {aside && aside.size > 0 && (
        <div className="mb-2 flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
          {[...aside].map(([id, why]) => {
            const g = graders.find((x) => x.id === id)
            return (
              <div key={id} className="leading-5">
                {g && <Swatch peer={g} />} stepped aside: {why}; another judge could, so it graded nothing this turn
              </div>
            )
          })}
        </div>
      )}
      {notJudged && notJudged.size > 0 && (
        <div className="mb-2 flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
          {[...notJudged].map(([id, why]) => {
            const r = receivers.find((x) => x.id === id)
            return (
              <div key={id} className="leading-5">
                {r && <Swatch peer={r} />} {why}; it is ranked after the graded answers, its own grade not counted
              </div>
            )
          })}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-1 text-sm">
          <thead>
            <tr>
              <th />
              {graders.map((g) => (
                <th key={g.id} className="font-normal whitespace-nowrap">
                  <Swatch peer={g} served={colServed?.get(g.id)} />
                  {aside?.has(g.id) && (
                    <sup className="ml-0.5 cursor-help text-[9px] text-amber-500" title={`stepped aside: ${aside.get(g.id)}, while another judge could; it graded nothing this turn`}>
                      aside
                    </sup>
                  )}
                  {g.judge && (
                    <Mark tone="text-violet-500" title={`judged by a surrogate: ${shownModel(g.judge.model)} on ${g.judge.root} graded in this seat's place`}>
                      s
                    </Mark>
                  )}
                </th>
              ))}
              {ranking && <th className="px-1 text-left text-[11px] font-normal text-muted-foreground">majority</th>}
            </tr>
          </thead>
          <tbody>
            {receivers.map((r) => {
              const rk = rankOf(r.id)
              return (
                <tr key={r.id}>
                  <th className="pr-1 text-left font-normal whitespace-nowrap">
                    <Swatch peer={r} served={rowServed?.get(r.id)} />
                    {answersOnly?.has(r.id) && (
                      <span className="ml-1 font-mono text-[10px] text-muted-foreground" title="answers only: this model generates media and does not grade, so it has no column">
                        answers only
                      </span>
                    )}
                  </th>
                  {graders.map((g) => {
                    const c = matrix.get(g.id)?.get(r.id)
                    const on = sel?.g === g.id && sel.r === r.id
                    const raw = !c ? skip(g.id, r.id) : undefined
                    // §13.9: a whole column stepped aside for the prompt, not missing grades.
                    const why = raw === 'prompt' ? `stepped aside: ${aside?.get(g.id) ?? "could not see the prompt's files"}` : raw ? `skipped: ${raw}` : undefined
                    if (why)
                      return (
                        <td key={g.id} className="p-0 text-center">
                          <span title={why} aria-label={why} className="inline-block h-7 w-9 cursor-help font-mono leading-7 text-muted-foreground">
                            –
                          </span>
                        </td>
                      )
                    return (
                      <td key={g.id} className="p-0 text-center">
                        <button
                          type="button"
                          disabled={!c}
                          onMouseEnter={() => c && setHover({ g: g.id, r: r.id })}
                          onMouseLeave={() => setHover(null)}
                          onClick={() => setPinned((p) => (p?.g === g.id && p.r === r.id ? null : { g: g.id, r: r.id }))}
                          title={[c?.selfGrade ? 'self-grade (not ranked)' : '', c?.partial ? 'partial: an artifact in this response was not kept, so the grader judged what it could see' : ''].filter(Boolean).join('\n') || undefined}
                          className={`h-7 w-9 rounded font-mono font-semibold ${on ? 'bg-muted ring-1 ring-muted-foreground/50' : ''} ${
                            c ? (c.selfGrade ? 'opacity-35' : TONE[c.grade]) : 'text-muted-foreground/40'
                          }`}
                        >
                          {c ? c.grade : '·'}
                          {c?.retest && <sup className="ml-px text-[9px] text-muted-foreground">{c.retest}</sup>}
                          {c?.partial && <sup className="ml-px text-[9px] text-amber-500">p</sup>}
                        </button>
                      </td>
                    )
                  })}
                  {ranking && (
                    <td className="px-1 font-mono text-xs whitespace-nowrap">
                      {rk && notJudged?.has(r.id) ? (
                        <span className="cursor-help text-amber-500" title={notJudged.get(r.id)}>
                          not judged <span className="text-muted-foreground">{rankText(rk, ranking)}</span>
                        </span>
                      ) : rk ? (
                        <>
                          {rk.majorityGrade && <span className={`font-semibold ${TONE[rk.majorityGrade]}`}>{rk.majorityGrade}</span>}
                          <span className="text-muted-foreground"> {rankText(rk, ranking)}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {gaps && gaps.length > 0 && (
        <div className="mt-2 flex flex-col gap-0.5 font-mono text-[11px]">
          {gaps.map((x) => (
            <div key={`${x.graderPeerId}/${x.peerId ?? ''}`} className={`leading-5 ${x.kind === 'failed' ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}`}>
              {x.text}
            </div>
          ))}
        </div>
      )}
      {sel && cell && (
        <div className="mt-2 flex flex-col gap-1 border-t border-border pt-2 text-xs">
          <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
            {name(sel.g) && <Swatch peer={name(sel.g)!} />} graded {name(sel.r) && <Swatch peer={name(sel.r)!} />}
            <span className={`font-mono font-semibold ${TONE[cell.grade]}`}>{cell.grade}</span>
            {cell.selfGrade && <span>(self-grade, not ranked)</span>}
            {cell.retest && <span>(retest gave {cell.retest})</span>}
            {cell.partial && <span className="text-amber-500">(partial: a lost artifact went unseen)</span>}
          </div>
          {cell.favorable != null || cell.unfavorable != null ? (
            <>
              <div><span className="text-emerald-500">+ </span>{cell.favorable || '—'}</div>
              <div><span className="text-red-500">− </span>{cell.unfavorable || '—'}</div>
            </>
          ) : (
            <div className="text-muted-foreground">no rationale recorded</div>
          )}
        </div>
      )}
    </div>
  )
}
