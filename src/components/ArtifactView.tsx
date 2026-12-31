import { useEffect, useState, type ReactNode } from 'react'
import { Download, FileWarning } from 'lucide-react'
import { artifactLine, downloadName, fmtBytes, notCarriedText, kindLabel, renderable, shortHash, SVG_AUTOLOAD_BYTES, sourceText } from '../council/artifacts'
import type { Artifact, MessagePart } from '../council/run-types'
import { artifactText, artifactUrl, useArtifactUrl, type Loaded } from '../hooks/useArtifactUrl'
import { CopyButton } from './CopyButton'
import { StaleLine } from './StaleLine'
import { isStaleChunk } from '../council/stale'

/** How a judge was sent the artifact (an audit card's `artifact` part, §13.5). */
export type SentAs = Pick<Extract<MessagePart, { type: 'artifact' }>, 'label' | 'as' | 'altered'>

const meta = (a: Artifact) => {
  const m = a.meta
  if (!m) return ''
  return [m.width && m.height ? `${m.width}×${m.height}` : '', m.seconds != null ? `${m.seconds.toFixed(1)} s` : '', m.pages != null ? `${m.pages} pp` : '']
    .filter(Boolean)
    .join(' · ')
}

const Note = ({ children, tone = 'text-muted-foreground' }: { children: ReactNode; tone?: string }) => (
  <div className={`flex items-center gap-1.5 px-2 py-1.5 font-mono text-[11px] ${tone}`}>{children}</div>
)

/** The fallback every kind shares: the record stays, the bytes did not come. */
const CouldNotLoad = ({ loaded }: { loaded: Loaded }) =>
  loaded.state === 'error' ? (
    <Note>
      <FileWarning size={12} /> {isStaleChunk(loaded.error) ? <StaleLine /> : `could not load (${loaded.error})`}
    </Note>
  ) : loaded.state === 'loading' ? (
    <Note>loading…</Note>
  ) : null

/** Opens the bytes in a new tab (Storage URLs are cross-origin, so `download` may be ignored); rejects with the reason in words. */
export async function saveArtifact(a: Artifact): Promise<void> {
  let url: string
  try {
    url = await artifactUrl(a)
  } catch (e) {
    throw isStaleChunk(e) ? (e as Error).message : ((e as { code?: string })?.code?.replace(/^storage\//, '') ?? 'could not load')
  }
  const l = document.createElement('a')
  l.href = url
  l.download = downloadName(a)
  l.target = '_blank'
  l.rel = 'noopener noreferrer'
  l.click()
}

function DownloadButton({ a, label }: { a: Artifact; label?: string }) {
  const [err, setErr] = useState<string>()
  return (
    <span className="flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => void saveArtifact(a).catch(setErr)}
        className="flex items-center gap-1 rounded border border-border px-1.5 py-0.5 hover:bg-muted"
        title={`download ${downloadName(a)}`}
      >
        <Download size={12} /> {label ?? 'download'}
      </button>
      {err && <span className="text-muted-foreground">{isStaleChunk(err) ? <StaleLine /> : `could not load (${err})`}</span>}
    </span>
  )
}

/**
 * A `text` artifact: its source in a viewer. An SVG is a picture, so it opens rendered as an
 * image (loading itself when small); HTML may be rendered, sandboxed, on request.
 */
function TextBody({ a }: { a: Artifact }) {
  const [text, setText] = useState<string | undefined>(a.text)
  const [err, setErr] = useState<string>()
  const kind = renderable(a)
  const picture = kind === 'svg'
  const [rendered, setRendered] = useState(picture)
  const load = () => artifactText(a).then(setText, (e) => setErr((e as { code?: string })?.code?.replace(/^storage\//, '') ?? String(e)))
  const autoload = picture && text == null && !!a.path && a.bytes <= SVG_AUTOLOAD_BYTES
  useEffect(() => {
    if (autoload) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoload, a.path])
  if (text == null)
    return (
      <Note>
        {err ? (
          <>
            <FileWarning size={12} /> {isStaleChunk(err) ? <StaleLine /> : `could not load (${err})`}
          </>
        ) : autoload ? (
          <span>loading the picture…</span>
        ) : (
          <button type="button" className="underline-offset-2 hover:text-foreground hover:underline" onClick={() => void load()}>
            {picture ? 'load the picture' : 'load the text'} ({fmtBytes(a.bytes)})
          </button>
        )}
      </Note>
    )
  return (
    <div>
      {kind && (
        <div className="flex items-center gap-1 border-b border-border px-2 py-0.5 font-mono text-[11px]">
          {(picture ? (['rendered', 'source'] as const) : (['source', 'rendered'] as const)).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={(v === 'rendered') === rendered}
              onClick={() => setRendered(v === 'rendered')}
              className={`rounded px-1.5 ${(v === 'rendered') === rendered ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {v}
            </button>
          ))}
          <span className="ml-auto text-muted-foreground">{rendered ? (kind === 'svg' ? 'as an image: no scripts' : 'sandboxed: no scripts, no same-origin') : ''}</span>
          <CopyButton text={text} label={`${a.id} text`} />
        </div>
      )}
      {rendered && kind === 'svg' ? (
        // An <img> never runs an SVG's scripts or loads its external references.
        <img alt={a.name} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} className="mx-auto max-h-96 max-w-full bg-white p-1" />
      ) : rendered && kind === 'html' ? (
        // sandbox="" : no scripts, no same-origin, no forms, no popups, no top navigation.
        <iframe title={a.name} sandbox="" srcDoc={text} referrerPolicy="no-referrer" className="h-80 w-full bg-white" />
      ) : (
        <div className="relative">
          {!kind && (
            <span className="absolute top-0.5 right-0.5">
              <CopyButton text={text} label={`${a.id} text`} />
            </span>
          )}
          <pre className="max-h-80 overflow-auto px-2 py-1.5 font-mono text-[11px] leading-snug whitespace-pre">{text || <span className="text-muted-foreground">(empty)</span>}</pre>
        </div>
      )}
    </div>
  )
}

const NOUN: Record<string, string> = { image: 'image', audio: 'audio file', video: 'video', pdf: 'PDF' }

/**
 * Chrome "loads" some broken PNGs (a valid header over pixel data that is not zlib) as a blank
 * image without an error event; a strict decode of the loaded element catches them. Works on a
 * cross-origin <img> without CORS (the bitmap is only tainted, never read).
 */
function checkDecodes(img: HTMLImageElement, fail: () => void) {
  if (typeof createImageBitmap !== 'function') return
  createImageBitmap(img).then((b) => b.close(), fail)
}

/** The record and the download stay; only the in-place view is replaced. */
const Undecodable = ({ a }: { a: Artifact }) => (
  <Note tone="text-foreground">
    <FileWarning size={12} /> this file {a.invalid ?? `is not a decodable ${NOUN[a.kind] ?? a.kind}`}; the record and the download above are kept
  </Note>
)

/** Media and PDFs: loaded from Storage by path, shown in place; a failure keeps the record. */
export function MediaBody({ a }: { a: Artifact }) {
  // The bytes arrived but no decoder accepts them (a file with a valid signature and a broken body).
  const [broken, setBroken] = useState(false)
  const loaded = useArtifactUrl(a, !broken)
  if (broken) return <Undecodable a={a} />
  if (loaded.state !== 'ok') return <CouldNotLoad loaded={loaded} />
  const url = loaded.url
  const fail = () => setBroken(true)
  if (a.kind === 'image')
    return <img alt={a.name} src={url} loading="lazy" onError={fail} onLoad={(e) => checkDecodes(e.currentTarget, fail)} className="mx-auto max-h-96 max-w-full" />
  if (a.kind === 'audio') return <audio controls preload="metadata" src={url} onError={fail} className="w-full" />
  if (a.kind === 'video') return <video controls preload="metadata" src={url} onError={fail} className="mx-auto max-h-96 max-w-full" />
  // PDF: the browser's own viewer; a link when it cannot embed (phones). A broken PDF shows in
  // the viewer's own error page: <object> reports no decode error to the page.
  return (
    <object data={url} type="application/pdf" className="h-96 w-full" aria-label={a.name} onError={fail}>
      <Note>
        <a href={url} target="_blank" rel="noopener noreferrer" className="underline">
          open the PDF
        </a>
      </Note>
    </object>
  )
}

/**
 * One artifact, the same in response, synthesis and audit cards (§13.5): a header with kind,
 * mime, size, source and hash, then the artifact itself. `sentAs` marks the audit view: the
 * blind label the judge saw, the wire form, and whether the bytes were altered.
 */
export function ArtifactView({ artifact: a, sentAs, prompt }: { artifact: Artifact; sentAs?: SentAs; /** One of the prompt's files (§13.9): its lost line speaks of the seats. */ prompt?: boolean }) {
  const m = meta(a)
  return (
    <figure className="overflow-hidden rounded-md border border-border bg-background/60">
      <figcaption className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 border-b border-border px-2 py-1 font-mono text-[11px] text-muted-foreground">
        {sentAs && (
          <span className="rounded bg-muted px-1 text-foreground" title="the blind label the judge was shown">
            {sentAs.label}
          </span>
        )}
        {sentAs && <span title="the form it took on the wire">as {sentAs.as}</span>}
        {sentAs?.altered && <span className="text-foreground" title="the bytes sent differ from the stored artifact">altered: {sentAs.altered}</span>}
        <span className="font-semibold text-foreground" title={kindLabel(a) !== a.kind ? `stored as ${a.kind} (${a.mime})` : undefined}>
          {kindLabel(a)}
        </span>
        <span className="break-all">{a.name || a.id}</span>
        <span>{a.mime}</span>
        <span>{fmtBytes(a.bytes)}</span>
        {m && <span>{m}</span>}
        <span title={`source: ${sourceText(a.source)}`} className="break-all">
          {sourceText(a.source)}
        </span>
        <span title={`sha256 ${a.sha256}`}>#{shortHash(a.sha256)}</span>
        <span className="ml-auto flex items-center gap-1">
          {!a.lost && a.kind !== 'binary' && <DownloadButton a={a} label="" />}
          <CopyButton text={artifactLine(a)} label={`${a.id} name`} />
        </span>
      </figcaption>
      {a.lost ? (
        <Note tone="text-foreground">
          <FileWarning size={12} /> not kept: {a.lost}. The record stays; {prompt ? 'the seats were told the file was missing' : 'judges were told it was missing'}.
        </Note>
      ) : a.invalid ? (
        // Failed validation at store time: say so, without loading the bytes.
        <Undecodable a={a} />
      ) : a.kind === 'text' ? (
        <TextBody a={a} />
      ) : a.kind === 'binary' ? (
        <Note>
          <DownloadButton a={a} label={`download ${downloadName(a)}`} /> never opened here: {a.mime}
        </Note>
      ) : (
        <MediaBody a={a} />
      )}
    </figure>
  )
}

/** A response's or synthesis's artifacts, in the order the seat produced them. */
export function ArtifactList({ artifacts }: { artifacts?: Artifact[] }) {
  if (!artifacts?.length) return null
  // §14.7: files the site made that did not travel are one plain line, not a lost card each.
  const shown = artifacts.filter((a) => a.lost !== 'not-carried')
  const missed = notCarriedText(artifacts)
  return (
    <div className="mt-2 flex flex-col gap-2">
      {shown.map((a) => (
        <ArtifactView key={a.id} artifact={a} />
      ))}
      {missed && (
        <Note tone="text-foreground">
          <FileWarning size={12} /> {missed}
        </Note>
      )}
    </div>
  )
}
