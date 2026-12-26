/**
 * §13.3 a PDF's pages as page images, an exact rendering for a judge or writer whose model takes
 * images but not files (recorded `altered`, as the SVG render is). pdf.js (pdfjs-dist, Apache-2.0,
 * pure JavaScript) lays the page out; @napi-rs/canvas (MIT, a prebuilt N-API binary per platform,
 * nothing compiled at deploy, as sharp) draws it. Rendered pages are kept in a small cache, so a
 * PDF sent to several graders is drawn once per page.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** At most this many pages are sent as images; a longer PDF is sent cut, and a grade on it is partial. */
export const PDF_PAGES = 8
/** The rendered width of a page, in pixels (readable text; the image goes to models as PNG). */
export const PAGE_WIDTH = 1024
/** A page never renders taller than this (a long strip is scaled down to fit). */
const PAGE_MAX_HEIGHT = 2048

const require = createRequire(import.meta.url)
// pdf.js reads the 14 standard fonts from its own folder when a PDF does not embed them.
const STANDARD_FONTS = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts') + '/'

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjs: Promise<PdfJs> | undefined
const load = () => (pdfjs ??= import('pdfjs-dist/legacy/build/pdf.mjs'))

/** Rendered pages by sha256 and page: a run sends one PDF to several graders. */
const cache = new Map<string, Buffer>()
const CACHE_MAX = 32

/** How many pages a PDF has (pdf.js's count), or undefined when it does not open. */
export async function pdfPageCount(bytes: Buffer): Promise<number | undefined> {
  const { getDocument } = await load()
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, standardFontDataUrl: STANDARD_FONTS, verbosity: 0 })
  try {
    return (await task.promise).numPages
  } catch {
    return undefined
  } finally {
    await task.destroy().catch(() => {})
  }
}

/**
 * Page `page` (1-based) of a PDF as a PNG, PAGE_WIDTH wide. Throws when the PDF does not open or
 * the page is not there (the caller sends a line instead).
 */
export async function renderPdfPage(bytes: Buffer, page: number, key?: string): Promise<Buffer> {
  const k = key ? `${key}#${page}` : undefined
  const hit = k ? cache.get(k) : undefined
  if (hit) return hit
  const { getDocument } = await load()
  const { createCanvas } = await import('@napi-rs/canvas')
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, standardFontDataUrl: STANDARD_FONTS, verbosity: 0 })
  try {
    const doc = await task.promise
    if (page < 1 || page > doc.numPages) throw new Error(`the PDF has ${doc.numPages} pages, not ${page}`)
    const p = await doc.getPage(page)
    const base = p.getViewport({ scale: 1 })
    const scale = Math.min(PAGE_WIDTH / base.width, PAGE_MAX_HEIGHT / base.height)
    const viewport = p.getViewport({ scale })
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await p.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise
    const png = canvas.toBuffer('image/png')
    p.cleanup()
    if (k) {
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
      cache.set(k, png)
    }
    return png
  } finally {
    await task.destroy().catch(() => {})
  }
}
