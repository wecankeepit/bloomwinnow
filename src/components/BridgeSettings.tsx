import { useEffect, useState } from 'react'
import { Laptop } from 'lucide-react'
import { MAX_PAIRED_NODES, NOT_DRIVABLE, NOT_TAKING, NO_MACHINE, PAIR_EMAIL, PAIR_WARNING, WAITING, ago, bridgeState, budgetOf, budgetText, nodeLineText, takingRequests } from '../council/bridge-view'
import type { BridgeControl } from '../hooks/useBridge'

/** Re-render every 10 s so "online" turns "offline" when the heartbeat stops. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(id)
  }, [])
  return now
}

export function BridgeSettings({ bridge, signIn }: { bridge?: BridgeControl; signIn: () => void }) {
  const now = useNow()
  const [code, setCode] = useState('')
  const [confirming, setConfirming] = useState(false)
  /** Asking to unpair: one machine by name, or every machine (node undefined); null when not asking. */
  const [unpairing, setUnpairing] = useState<{ node?: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null)

  const header = (
    <h3 className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
      <Laptop size={12} /> bridge
    </h3>
  )
  const blurb = (
    <div className="text-xs text-muted-foreground">
      your own subscriptions (chatgpt.com, gemini.google.com, claude.ai) as seats, through the bridge on your Mac; it shows a one-time code to pair it here. You can pair up to {MAX_PAIRED_NODES} machines: a code from a new machine adds it, and a code from a machine with the same name replaces that one
    </div>
  )
  // The live control is absent for anonymous accounts (useBridge), so this is the advertised block.
  if (!bridge)
    return (
      <section className="flex flex-col gap-1">
        {header}
        {blurb}
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>a bridge pairs with an account:</span>
          <button type="button" onClick={signIn} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
            sign in with Google
          </button>
        </div>
      </section>
    )

  const st = bridgeState(bridge.pairedHere, bridge.heartbeat, now, bridge.flag)
  const since = 'pairedAt' in st && st.pairedAt != null ? ` · paired ${ago(st.pairedAt, now)}` : ''
  const pair = async () => {
    setBusy(true)
    setNote(null)
    const err = await bridge.pair(code)
    setBusy(false)
    setConfirming(false)
    if (err) setNote({ tone: 'error', text: err })
    else {
      setCode('')
      setNote({ tone: 'ok', text: `paired: ${WAITING}` })
    }
  }
  const nodes = bridge.nodes ?? []
  const lineOf = (node: string) => bridge.nodeLines?.find((l) => l.node === node)
  const several = nodes.length > 1
  const unpair = async (node?: string) => {
    setBusy(true)
    setNote(null)
    try {
      const was = await bridge.unpair(node)
      setNote({
        tone: 'ok',
        text: !was
          ? 'no bridge was paired with this account'
          : node !== undefined
            ? `${node} is unpaired: it no longer receives this account’s seat requests`
            : 'unpaired: the bridge no longer receives this account’s seat requests',
      })
    } catch (e) {
      setNote({ tone: 'error', text: (e as Error).message || 'the unpairing did not go through; try again' })
    }
    setBusy(false)
    setUnpairing(null)
  }

  const build = bridge.heartbeat?.build
  const version = 'version' in st && st.version ? ` · version ${st.version}${build ? ` (build ${build})` : ''}` : ''
  const status =
    st.state === 'online' ? (
      <span>
        <span className="text-emerald-500">paired · online</span>
        {!takingRequests(bridge.heartbeat) && (
          <span className="text-amber-500" title={`${NOT_TAKING}: its seat rows stay gray until it is`}>
            {' '}
            · not taking requests
          </span>
        )}
        {bridge.heartbeat?.busy && <span className="text-amber-500"> · busy</span>}
        {version} · checked in {ago(st.lastSeen, now)}
        {since}
      </span>
    ) : st.state === 'offline' ? (
      <span>
        <span className="text-amber-500">paired · offline</span>
        {version} · {st.lastSeen != null ? `last seen ${ago(st.lastSeen, now)}` : 'not seen yet'}
        {since}
      </span>
    ) : st.state === 'unknown' ? (
      <span>
        <span className="text-amber-500">offline</span>
        {version} · last seen {ago(st.lastSeen, now)} (still paired unless you unpaired it; the pairing itself is not readable here)
      </span>
    ) : (
      <span>not paired</span>
    )

  return (
    <section className="flex flex-col gap-1.5">
      {header}
      {blurb}
      <div className="text-xs">{status}</div>
      {st.state !== 'unpaired' && budgetOf(bridge.heartbeat) && (
        <div className="text-xs text-muted-foreground" title="your bridge's own daily limit; past it, it refuses seat requests">
          {budgetText(budgetOf(bridge.heartbeat)!)}
        </div>
      )}
      {st.state !== 'unpaired' && !several && bridge.nodeLines?.[0] && (
        <div className="text-xs text-muted-foreground">
          <span className="font-mono">{bridge.nodeLines[0].node}</span> · {nodeLineText(bridge.nodeLines[0], now, nodes[0]?.pairedAt)}
        </div>
      )}
      {st.state !== 'unpaired' && several && (
        <div className="flex flex-col gap-0.5 text-xs">
          {nodes.map((n) => (
            <span key={n.node} className="flex flex-wrap items-center gap-1.5">
              <span className="font-mono">{n.node}</span>
              <span className="text-muted-foreground">{n.pairedAt != null ? `paired ${ago(n.pairedAt, now)}` : 'paired'}</span>
              {lineOf(n.node) && <span className={lineOf(n.node)!.online ? 'text-emerald-500' : 'text-amber-500'}>{nodeLineText(lineOf(n.node)!, now, n.pairedAt)}</span>}
              {unpairing?.node === n.node ? (
                <>
                  <span>unpair {n.node}: it stops receiving this account’s seat requests.</span>
                  <button type="button" disabled={busy} onClick={() => void unpair(n.node)} className="rounded-md border border-red-500/50 px-2 py-0.5 text-red-500 hover:bg-muted">
                    unpair
                  </button>
                  <button type="button" onClick={() => setUnpairing(null)} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
                    keep
                  </button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={() => setUnpairing({ node: n.node })} className="rounded-md border border-border px-2 py-0.5 text-muted-foreground hover:bg-muted">
                  unpair {n.node}…
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {st.state !== 'unpaired' && bridge.pages && (
        <div className="text-xs">
          <a
            href={bridge.pages.url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            title="your allowances and payments, served by your own machine; opens only where that machine can be reached"
            className="underline underline-offset-2 hover:text-foreground"
          >
            onebrowser’s pages
          </a>
          <span className="text-muted-foreground"> · on {bridge.pages.node}</span>
        </div>
      )}
      {bridge.sites.length > 0 && (
        <div className="flex flex-col text-xs text-muted-foreground">
          {bridge.sites.map((s) => (
            <span key={s.site}>
              {s.site}
              {s.readAt != null ? ` · read ${ago(s.readAt, now)}` : ''} ·{' '}
              {s.drivable ? (
                <span>drivable</span>
              ) : s.noMachine ? (
                <span className="text-amber-500">{NO_MACHINE}</span>
              ) : (
                <span className="text-amber-500" title={NOT_DRIVABLE}>
                  not drivable (signed out, or its page changed)
                </span>
              )}
            </span>
          ))}
        </div>
      )}
      {!confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && code.trim() && setConfirming(true)}
            placeholder="code from the bridge, e.g. ABCD-EFGH"
            aria-label="bridge pairing code"
            autoComplete="off"
            spellCheck={false}
            className="w-56 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs outline-none focus:border-foreground"
          />
          <button
            type="button"
            disabled={!code.trim() || busy}
            onClick={() => setConfirming(true)}
            className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
          >
            pair
          </button>
          {st.state !== 'unpaired' &&
            (unpairing && unpairing.node === undefined ? (
              <span className="flex items-center gap-1.5 text-xs">
                {several ? 'unpair all: every bridge stops' : 'unpair: the bridge stops'} receiving this account’s seat requests.
                <button type="button" disabled={busy} onClick={() => void unpair()} className="rounded-md border border-red-500/50 px-2 py-0.5 text-red-500 hover:bg-muted">
                  {several ? 'unpair all' : 'unpair'}
                </button>
                <button type="button" onClick={() => setUnpairing(null)} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
                  keep
                </button>
              </span>
            ) : (
              <button type="button" onClick={() => setUnpairing({})} className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
                {several ? 'unpair all…' : 'unpair…'}
              </button>
            ))}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5 rounded-md border border-amber-500/50 px-2 py-1.5 text-xs">
          <span>{PAIR_WARNING}</span>
          <span className="text-muted-foreground">{PAIR_EMAIL}</span>
          <span className="flex items-center gap-2">
            <button type="button" disabled={busy} onClick={() => void pair()} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
              {busy ? 'pairing…' : `pair with ${code.trim()}`}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="rounded-md border border-border px-2 py-0.5 hover:bg-muted">
              cancel
            </button>
          </span>
        </div>
      )}
      {note && <div className={`text-xs ${note.tone === 'error' ? 'text-red-500' : 'text-emerald-500'}`}>{note.text}</div>}
    </section>
  )
}
