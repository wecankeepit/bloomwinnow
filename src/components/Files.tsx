import { useEffect, useState, type ReactNode } from 'react'
import { FileText } from 'lucide-react'
import { inPlace, notCarriedText, renderable } from '../council/artifacts'
import type { Artifact } from '../council/run-types'
import { isStaleChunk } from '../council/stale'
import { artifactText } from '../hooks/useArtifactUrl'
import { ArtifactView, MediaBody, saveArtifact } from './ArtifactView'
import { StaleLine } from './StaleLine'

/*
 * Files on the screen after go (run contract §5): one line each, with "open" and "save"; a picture, sound or
 * film is itself the answer, so it shows in place, in a box whose size is known before it has loaded. The
 * whole record (type, size, source, hash) is behind "open".
 */

const Action = ({ children, onClick, name, open }: { children: ReactNode; onClick: () => void; name: string; open?: boolean }) => (
  <button type="button" aria-label={`${children} ${name}`} {...(open != null ? { 'aria-expanded': open } : {})} onClick={onClick} className="px-1 py-1.5 text-muted-foreground hover:text-foreground">
    {children}
  </button>
)

/** One file in one line. `note` stands in place of the actions: not here yet, or not kept. */
export function FileLine({ name, note, actions }: { name: string; note?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex max-w-full min-w-0 items-center gap-1 self-start rounded-lg border border-border px-2.5 text-[15px] leading-6">
      <FileText size={15} aria-hidden className="mr-1 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate py-1.5" title={name}>{name}</span>
      {note && <span className="min-w-0 truncate py-1.5 pl-1 text-[13px] text-muted-foreground">{note}</span>}
      {actions && <span className="flex shrink-0 text-[13px]">{actions}</span>}
    </div>
  )
}

/** An SVG as a picture: an <img> never runs its scripts or loads what it refers to. */
function Drawing({ a }: { a: Artifact }) {
  const [text, setText] = useState<string | undefined>(a.text)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (text == null) artifactText(a).then(setText, () => setFailed(true))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.path])
  if (text == null) return <span className="text-[13px] text-muted-foreground">{failed ? 'the picture could not be loaded' : 'loading…'}</span>
  return <img alt={a.name} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} className="max-h-full max-w-full bg-white" />
}

/** The box a picture or film loads into; what joins has its final height at once. */
function Shown({ a }: { a: Artifact }) {
  if (a.kind === 'audio') return <div className="flex h-14 w-full max-w-md items-center"><MediaBody a={a} /></div>
  const { width: w, height: h } = a.meta ?? {}
  const box = w && h ? { aspectRatio: `${w} / ${h}`, width: `min(100%, ${w}px, ${((24 * w) / h).toFixed(2)}rem)` } : undefined
  return (
    <div className={`flex max-w-full items-center justify-center overflow-hidden rounded-lg border border-border [&_img]:max-h-full [&_video]:max-h-full ${box ? '' : 'h-64 w-full max-w-xl'}`} style={box}>
      {renderable(a) === 'svg' ? <Drawing a={a} /> : <MediaBody a={a} />}
    </div>
  )
}

function OneFile({ a, lines, prompt }: { a: Artifact; lines: boolean; prompt?: boolean }) {
  const [open, setOpen] = useState(false)
  const [err, setErr] = useState<string>()
  const name = a.name || a.id
  if (a.lost) return <FileLine name={name} note={`not kept: ${a.lost.replace(/-/g, ' ')}${prompt ? '; the agents were told it was missing' : ''}`} />
  const save = () => saveArtifact(a).then(() => setErr(undefined), setErr)
  return (
    <div className="flex max-w-full flex-col gap-1.5">
      {!open && !lines && inPlace(a) && <Shown a={a} />}
      <FileLine
        name={name}
        {...(err ? { note: isStaleChunk(err) ? <StaleLine /> : `could not be loaded (${err})` } : a.invalid ? { note: a.invalid } : {})}
        actions={
          <>
            {a.kind !== 'binary' && <Action name={name} open={open} onClick={() => setOpen(!open)}>{open ? 'close' : 'open'}</Action>}
            <Action name={name} onClick={() => void save()}>save</Action>
          </>
        }
      />
      {open && <ArtifactView artifact={a} {...(prompt ? { prompt } : {})} />}
    </div>
  )
}

/** An output's files in the order they were made. `lines`: one line each, media too. */
export function Files({ artifacts, lines = false, prompt }: { artifacts?: Artifact[]; lines?: boolean; prompt?: boolean }) {
  if (!artifacts?.length) return null
  const missed = notCarriedText(artifacts)
  return (
    <div className="mt-3 flex flex-col gap-2" data-files>
      {artifacts.filter((a) => a.lost !== 'not-carried').map((a) => (
        <OneFile key={a.id} a={a} lines={lines} {...(prompt ? { prompt } : {})} />
      ))}
      {missed && <div className="text-[13px] leading-5 text-muted-foreground">{missed}</div>}
    </div>
  )
}
