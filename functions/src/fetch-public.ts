/**
 * Fetching a vendor's URL for an artifact (docs/run-contract.md §13.1 "Fetching"): once,
 * server-side, http(s) only, public addresses only, a size cap and a timeout.
 *
 * The address check happens at connect time (the `lookup` hook of node:http/https), so a
 * name that resolves to a public address for a check and a private one for the connection
 * (DNS rebinding) is still refused. Redirects are followed by hand, at most MAX_REDIRECTS,
 * and every hop goes through the same check.
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'

export const MAX_REDIRECTS = 3
export const FETCH_TIMEOUT_MS = 60_000

/** True for loopback, private, link-local (metadata), CGNAT, multicast, reserved and unspecified addresses. */
export function privateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number) as [number, number, number, number]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    )
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x)
    if (mapped) return privateAddress(mapped[1]!)
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(x)) {
      const [hi, lo] = x.slice(7).split(':').map((h) => parseInt(h, 16)) as [number, number]
      return privateAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
    }
    return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || /^64:ff9b:/.test(x) || /^2001:db8:/.test(x) || /^100::/.test(x)
  }
  return true
}

export type Lookup = (host: string, cb: (err: Error | null, addresses: LookupAddress[]) => void) => void
const systemLookup: Lookup = (host, cb) => dnsLookup(host, { all: true }, cb)

export interface Fetched {
  ok: boolean
  bytes?: Buffer
  mime?: string
  /** The host the bytes came from (after redirects). */
  host?: string
  error?: string
  /** Over `maxBytes`: the bytes were not kept. */
  tooLarge?: boolean
  size?: number
}

export interface FetchOptions {
  maxBytes: number
  timeoutMs?: number
  signal?: AbortSignal
  /** Tests: a resolver standing in for DNS. */
  lookup?: Lookup
  /** Tests only: addresses treated as public (a local test server on 127.0.0.1). */
  trust?: string[]
}

/** Validating lookup for node:http(s): every resolved address must be public. */
function safeLookup(resolve: Lookup, trust: string[] = []) {
  return (host: string, opts: unknown, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
    const all = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all
    const done = (addrs: LookupAddress[]) => {
      if (!addrs.length) return cb(new Error(`no address for ${host}`), '')
      const bad = addrs.find((a) => privateAddress(a.address) && !trust.includes(a.address))
      if (bad) return cb(new Error(`refused: ${host} resolves to a non-public address`), '')
      if (all) cb(null, addrs)
      else cb(null, addrs[0]!.address, addrs[0]!.family)
    }
    if (net.isIP(host)) return done([{ address: host, family: net.isIPv6(host) ? 6 : 4 }])
    resolve(host, (err, addrs) => (err ? cb(err, '') : done(addrs)))
  }
}

function once(url: URL, o: FetchOptions, signal: AbortSignal): Promise<{ status: number; location?: string; mime?: string; bytes?: Buffer; tooLarge?: boolean; size?: number }> {
  return new Promise((resolve, reject) => {
    const mod = url.protocol === 'https:' ? https : http
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (net.isIP(host) && privateAddress(host) && !(o.trust ?? []).includes(host)) return reject(new Error(`refused: ${host} is not a public address`))
    if (/(^|\.)(internal|local|localhost)$/i.test(host)) return reject(new Error(`refused: ${host} is not a public host`))
    const req = mod.request(
      url,
      { method: 'GET', lookup: safeLookup(o.lookup ?? systemLookup, o.trust) as never, signal, headers: { 'user-agent': 'bloomwinnow-artifacts/1', accept: '*/*' } },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400) {
          res.resume()
          return resolve({ status, location: res.headers.location })
        }
        if (status < 200 || status >= 300) {
          res.resume()
          return resolve({ status })
        }
        const declared = Number(res.headers['content-length'] ?? NaN)
        if (Number.isFinite(declared) && declared > o.maxBytes) {
          res.destroy()
          return resolve({ status, tooLarge: true, size: declared })
        }
        const chunks: Buffer[] = []
        let n = 0
        res.on('data', (c: Buffer) => {
          n += c.length
          if (n > o.maxBytes) {
            res.destroy()
            resolve({ status, tooLarge: true, size: n })
            return
          }
          chunks.push(c)
        })
        res.on('end', () => resolve({ status, mime: String(res.headers['content-type'] ?? '').split(';')[0] || undefined, bytes: Buffer.concat(chunks) }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

/** GET a vendor URL into memory, public hosts only. Never throws. */
export async function fetchPublic(raw: string, o: FetchOptions): Promise<Fetched> {
  const signal = AbortSignal.any([AbortSignal.timeout(o.timeoutMs ?? FETCH_TIMEOUT_MS), ...(o.signal ? [o.signal] : [])])
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return { ok: false, error: 'not a URL' }
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: `refused: ${url.protocol} URL` }
    if (url.username || url.password) return { ok: false, error: 'refused: credentials in the URL' }
    let r
    try {
      r = await once(url, o, signal)
    } catch (e) {
      return { ok: false, host: url.hostname, error: signal.aborted ? 'timed out' : (e as Error).message }
    }
    if (r.location) {
      try {
        url = new URL(r.location, url)
      } catch {
        return { ok: false, error: 'bad redirect' }
      }
      continue
    }
    if (r.tooLarge) return { ok: false, host: url.hostname, tooLarge: true, size: r.size, error: 'over the size cap' }
    if (!r.bytes) return { ok: false, host: url.hostname, error: `HTTP ${r.status}` }
    return { ok: true, bytes: r.bytes, host: url.hostname, ...(r.mime ? { mime: r.mime } : {}) }
  }
  return { ok: false, error: 'too many redirects' }
}
