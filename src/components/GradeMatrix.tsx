import { useRef, useState, type ReactNode } from 'react'
import { shownModel, type Peer } from '../council/council'
import type { Grade, RankEntry, SkippedCell } from '../council/run-types'
import { useEdges } from './edges'
import { chipStyle, ownGradeLeftOut, rankText, type GradeGap, type Matrix } from '../council/run-view'

/** Color says who, never how good (run contract §5): the best grades are darkest, the two worst are underlined. */
const TONE: Record<Grade, string> = {
  A: 'text-foreground',
  B: 'text-foreground/80',
  C: 'text-foreground/65',
  D: 'text-foreground/65 underline decoration-dotted underline-offset-4',
  F: 'text-foreground underline underline-offset-4',
}

/** What a header says: the seat's chip label; the title names the model that actually served. */
export interface Served {
  text: string
  title: string
}

const Swatch = ({ peer, name, served, upright }: { peer: Peer; name: string; served?: Served; /** A column's head: in a narrow panel it stands on end, so that the columns stay narrow. */ upright?: boolean }) => (
  <span
    className={`inline-block truncate rounded-md font-sans text-[12px] font-semibold ${upright ? 'max-h-32 rotate-180 px-px py-1.5 [writing-mode:vertical-rl] @xl:max-h-none @xl:max-w-32 @xl:rotate-0 @xl:px-1.5 @xl:py-px @xl:[writing-mode:horizontal-tb]' : 'max-w-32 px-1.5 py-px'}`}
    style={chipStyle(peer)}
    title={served?.title ?? shownModel(peer.model)}
  >
    {served?.text ?? name}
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
  nameOf,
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
  /** A seat's one name in this turn (story.ts `seatName`). */
  nameOf: (id: string) => string
}) {
  const box = useRef<HTMLDivElement>(null)
  const edges = useEdges(box)
  const [hover, setHover] = useState<{ g: string; r: string } | null>(null)
  const [pinned, setPinned] = useState<{ g: string; r: string } | null>(null)
  const sel = hover ?? pinned
  const cell = sel ? matrix.get(sel.g)?.get(sel.r) : undefined
  const rankOf = (id: string) => ranking?.find((x) => x.peerId === id)
  const name = (id: string) => [...graders, ...receivers].find((p) => p.id === id)
  const leftOut = (g: string, r: string) => ownGradeLeftOut(ranking, g, r)
  const skip = (g: string, r: string) => skipped?.find((c) => c.graderPeerId === g && c.peerId === r)?.reason

  return (
    <div className="rounded-xl border border-border bg-muted/30 px-2 py-3 @xl:px-3">
      <div className="mb-2 text-xs text-muted-foreground">
        grades · graders across, responses down
        {skipped?.length ? ' · – skipped (hover for why)' : ''}
        {graders.some((g) => g.judge) && (
          <>
            {' · '}
            <Mark tone="text-muted-foreground">s</Mark> judged by a surrogate
          </>
        )}
        {[...matrix.values()].some((col) => [...col.values()].some((c) => c.partial)) && (
          <>
            {' · '}
            <Mark tone="text-foreground">p</Mark> partial
          </>
        )}
      </div>
      {aside && aside.size > 0 && (
        <div className="mb-2 flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
          {[...aside].map(([id, why]) => {
            const g = graders.find((x) => x.id === id)
            return (
              <div key={id} className="leading-5">
                {g && <Swatch peer={g} name={nameOf(id)} />} stepped aside: {why}; another judge could, so it graded nothing this turn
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
                {r && <Swatch peer={r} name={nameOf(id)} />} {why}; it is ranked after the graded answers
              </div>
            )
          })}
        </div>
      )}
      <div ref={box} className="overflow-x-auto" style={edges}>
        <table className="border-separate border-spacing-1 text-sm">
          <thead>
            <tr>
              <th />
              {/* Beside the names, so that it is in view however many graders there are. */}
              {ranking && <th className="px-1 text-left align-bottom text-[11px] font-normal text-muted-foreground">majority</th>}
              {graders.map((g) => (
                <th key={g.id} className="align-bottom font-normal whitespace-nowrap">
                  <Swatch peer={g} name={nameOf(g.id)} served={colServed?.get(g.id)} upright />
                  {aside?.has(g.id) && (
                    <sup className="ml-0.5 cursor-help text-[9px] text-foreground" title={`stepped aside: ${aside.get(g.id)}, while another judge could; it graded nothing this turn`}>
                      aside
                    </sup>
                  )}
                  {g.judge && (
                    <Mark tone="text-muted-foreground" title={`judged by a surrogate: ${shownModel(g.judge.model)} on ${g.judge.root} graded in this seat's place`}>
                      s
                    </Mark>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {receivers.map((r) => {
              const rk = rankOf(r.id)
              return (
                <tr key={r.id}>
                  <th className="pr-1 text-left font-normal whitespace-nowrap">
                    <Swatch peer={r} name={nameOf(r.id)} served={rowServed?.get(r.id)} />
                    {answersOnly?.has(r.id) && (
                      <span className="ml-1 font-mono text-[10px] text-muted-foreground" title="answers only: this model generates media and does not grade, so it has no column">
                        answers only
                      </span>
                    )}
                  </th>
                  {ranking && (
                    <td className="px-1 font-mono text-xs whitespace-nowrap">
                      {rk && notJudged?.has(r.id) ? (
                        <span className="cursor-help text-foreground" title={notJudged.get(r.id)}>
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
                          title={[c?.selfGrade ? `grade of its own answer${leftOut(g.id, r.id) ? ' (not counted in this ranking)' : ''}` : '', c?.partial ? 'partial: an artifact in this response was not kept, so the grader judged what it could see' : ''].filter(Boolean).join('\n') || undefined}
                          className={`h-7 w-9 rounded font-mono font-semibold ${on ? 'bg-muted ring-1 ring-muted-foreground/50' : ''} ${
                            c ? (leftOut(g.id, r.id) ? 'opacity-35' : TONE[c.grade]) : 'text-muted-foreground/40'
                          }`}
                        >
                          {c ? c.grade : '·'}
                          {c?.retest && <sup className="ml-px text-[9px] text-muted-foreground">{c.retest}</sup>}
                          {c?.partial && <sup className="ml-px text-[9px] text-foreground">p</sup>}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {gaps && gaps.length > 0 && (
        <div className="mt-2 flex flex-col gap-0.5 font-mono text-[11px]">
          {gaps.map((x) => (
            <div key={`${x.graderPeerId}/${x.peerId ?? ''}`} className={`leading-5 ${x.kind === 'failed' ? 'text-foreground' : 'text-muted-foreground'}`}>
              {x.text}
            </div>
          ))}
        </div>
      )}
      {sel && cell && (
        <div className="mt-2 flex flex-col gap-1 border-t border-border pt-2 text-xs">
          <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
            {name(sel.g) && <Swatch peer={name(sel.g)!} name={nameOf(sel.g)} />} graded {name(sel.r) && <Swatch peer={name(sel.r)!} name={nameOf(sel.r)} />}
            <span className={`font-mono font-semibold ${TONE[cell.grade]}`}>{cell.grade}</span>
            {cell.selfGrade && <span>(its own answer{leftOut(sel.g, sel.r) ? ', not counted in this ranking' : ''})</span>}
            {cell.retest && <span>(retest gave {cell.retest})</span>}
            {cell.partial && <span className="text-foreground">(partial: a lost artifact went unseen)</span>}
          </div>
          {cell.favorable != null || cell.unfavorable != null ? (
            <>
              <div><span className="text-muted-foreground">+ </span>{cell.favorable || '—'}</div>
              <div><span className="text-foreground">− </span>{cell.unfavorable || '—'}</div>
            </>
          ) : (
            <div className="text-muted-foreground">no rationale recorded</div>
          )}
        </div>
      )}
    </div>
  )
}
