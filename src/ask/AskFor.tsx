/**
 * /ask-for.html (run contract §17 "The window for a site"): a site opened this window so that its visitor can use their own subscriptions there. The person
 * signs in here, allows the site here, and sees here what it asks. Closing the window ends it.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../hooks/useAuth'
import { useBridge } from '../hooks/useBridge'
import { useTheme } from '../hooks/useTheme'
import { bridgeState } from '../council/bridge-view'
import { mayAsk, readFromSite, signInProblem, siteLabel, type FailKind, type ToSite } from './protocol'
import { useAsk } from './useAsk'

const DEV = import.meta.env.DEV
const BUTTON = 'rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50'
const STRONG = 'rounded-md bg-foreground px-3 py-1.5 text-sm text-background hover:opacity-90 disabled:opacity-50'
/** The buttons that allow something wait this long, so that a click meant for the page behind can't press them. */
const SETTLE_MS = 800

export function AskFor() {
  useTheme()
  /** The address of the page that opened this window, once it has spoken. */
  const [site, setSite] = useState<string>()
  if (!window.opener) return <Frame title="Nothing to answer here">This window is opened by a site when you choose to use your own subscriptions there.</Frame>
  if (!site) return <Waiting heard={setSite} />
  return <For site={site} />
}

function Frame({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col gap-4 bg-background p-5 text-sm text-foreground">
      <div className="text-xs text-muted-foreground">onebrowser, through bloomwinnow</div>
      <h1 className="text-lg font-semibold">{title}</h1>
      {children}
    </main>
  )
}

function Waiting({ heard }: { heard: (origin: string) => void }) {
  const [stranger, setStranger] = useState<string>()
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== window.opener || !readFromSite(e.data)) return
      void mayAsk(e.origin, DEV).then((may) => (may ? heard(e.origin) : setStranger(e.origin)))
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [heard])
  return stranger ? <Frame title="This site can’t ask here">{siteLabel(stranger)} is not one of the sites bloomwinnow answers.</Frame> : <Frame title="Connecting…" />
}

function useSettled() {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setSettled(true), SETTLE_MS)
    return () => clearTimeout(t)
  }, [])
  return settled
}

function For({ site }: { site: string }) {
  const { user, loading, isAnonymous, signInWithGoogle, signOut } = useAuth()
  const bridge = useBridge(user?.uid, isAnonymous)
  const [allowed, setAllowed] = useState(false)
  const [problem, setProblem] = useState<string>()
  /** The person said that they run onebrowser. */
  const [signing, setSigning] = useState(false)
  /** Google's window is open: a second press would only close the first. */
  const [busy, setBusy] = useState(false)
  const settled = useSettled()
  const name = siteLabel(site)

  const tell = useCallback((m: ToSite) => (window.opener as Window | null)?.postMessage(m, site), [site])
  const { asked, ask, stop } = useAsk(site, tell)

  // The profile says whether a computer was ever paired; until it is read, nothing is said about it.
  const known = !!bridge && bridge.flag !== undefined
  const computer = bridge ? bridgeState(bridge.pairedHere, bridge.heartbeat, Date.now(), bridge.flag) : undefined
  const unpaired = known && computer?.state === 'unpaired'
  const [patience, setPatience] = useState(false)
  useEffect(() => {
    setPatience(false)
    const t = setTimeout(() => setPatience(true), 6000)
    return () => clearTimeout(t)
  }, [user?.uid, isAnonymous])
  /** An account whose profile never carried the flag and that shows no computer after a while has none. */
  const none = unpaired || (patience && !!bridge && !known && computer?.state === 'unpaired')
  const ready = allowed && !!user && !isAnonymous && !none

  // What a hello, an ask and a stop get now; read by the one listener.
  const say = useRef({ ready, none, ask, stop })
  say.current = { ready, none, ask, stop }
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (e.source !== window.opener || e.origin !== site) return
      const m = readFromSite(e.data)
      const s = say.current
      const refuse = (kind: FailKind, words: string) => tell({ type: 'bw-failed', ...(m && 'id' in m ? { id: m.id } : {}), kind, say: words })
      if (!m) return
      if (m.type === 'bw-stop') s.stop(m.id)
      else if (s.none) refuse('not_paired', 'No computer with onebrowser is connected to this account.')
      else if (m.type === 'bw-ask') s.ready ? void s.ask(m.id, m.prompt) : refuse('denied', 'Not allowed in the bloomwinnow window yet.')
      else if (s.ready) tell({ type: 'bw-ready' })
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [site, tell])
  useEffect(() => {
    if (none) tell({ type: 'bw-failed', kind: 'not_paired', say: 'No computer with onebrowser is connected to this account.' })
    else if (ready) tell({ type: 'bw-ready' })
  }, [none, ready, tell])

  const who = user && !isAnonymous && (
    <p className="text-xs text-muted-foreground">
      Signed in as {user.email}.{' '}
      <button type="button" className="underline underline-offset-2" onClick={() => { setAllowed(false); void signOut() }}>
        Sign out
      </button>
    </p>
  )

  if (loading) return <Frame title="Connecting…" />
  const back = (
    <button type="button" className={signing ? BUTTON : STRONG} disabled={!settled} onClick={() => { tell({ type: 'bw-failed', kind: 'denied', say: 'onebrowser was not used.' }); window.close() }}>
      Go back to {name}
    </button>
  )
  const without = <p>Without it, {name} answers with free AI, or on an OpenRouter account of yours.</p>

  // Most people who come here have no onebrowser: they learn what it is and meet no sign-in unless they say that they run it.
  if ((!user || isAnonymous) && !signing)
    return (
      <Frame title="This needs onebrowser on your own computer">
        <WhatItIs name={name} />
        {without}
        <div>{back}</div>
        <p className="border-t border-border pt-4">
          Is yours connected to bloomwinnow already?{' '}
          <button type="button" className="underline underline-offset-2" onClick={() => setSigning(true)}>
            Sign in
          </button>
        </p>
      </Frame>
    )
  if (!user || isAnonymous)
    return (
      <Frame title="Sign in to use your onebrowser">
        <p>bloomwinnow is the site that passes your questions to your onebrowser, so you sign in with the Google account you connected it to. {name} doesn’t get your sign-in. It gets the answers.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={STRONG} disabled={!settled || busy} onClick={() => { setBusy(true); setProblem(undefined); void signInWithGoogle().catch((e: unknown) => setProblem(signInProblem(e))).finally(() => setBusy(false)) }}>
            {busy ? 'Waiting for Google’s window…' : 'Sign in with Google'}
          </button>
          {back}
        </div>
        {problem && <p role="alert">{problem}</p>}
      </Frame>
    )
  if (none)
    return (
      <Frame title="No onebrowser is connected to this account">
        <WhatItIs name={name} />
        {without}
        <div>{back}</div>
        {who}
        <p className="text-xs text-muted-foreground">If yours is connected to another Google account, sign out here and choose onebrowser on {name} again.</p>
      </Frame>
    )
  if (!allowed)
    return (
      <Frame title={`Let ${name} ask on your subscriptions?`}>
        <p>While this window is open, what you ask on {name} goes to your own plans, and {name} gets the answers. You see each question here.</p>
        <p>
          A program on your computer, such as Claude Code or Codex, answers. It works with the access it normally has there, so allow only a site you trust.
        </p>
        {computer?.state === 'offline' && <p role="status">Your computer looks off right now. It has to be on to answer.</p>}
        <div className="flex gap-2">
          <button type="button" className={STRONG} disabled={!settled} onClick={() => setAllowed(true)}>
            Allow while this window is open
          </button>
          <button type="button" className={BUTTON} onClick={() => { tell({ type: 'bw-failed', kind: 'denied', say: 'Not allowed.' }); window.close() }}>
            Don’t allow
          </button>
        </div>
        {who}
      </Frame>
    )
  return (
    <Frame title={`${name} can ask on your subscriptions`}>
      <p>Leave this window open while you ask. Closing it ends the permission.</p>
      <ul className="flex flex-col gap-2" aria-live="polite">
        {asked.map((q) => (
          <li key={q.id} className="rounded-md border border-border p-2">
            <div className="flex items-center justify-between gap-2">
              <span>{q.state}</span>
              {!q.done && (
                <button type="button" className={BUTTON} onClick={() => stop(q.id)}>
                  Stop
                </button>
              )}
            </div>
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">What {name} sent</summary>
              <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words">{q.prompt}</pre>
            </details>
          </li>
        ))}
      </ul>
      {who}
    </Frame>
  )
}

/** For somebody who has no onebrowser yet: what it is, what it takes, and where the open code is. */
function WhatItIs({ name }: { name: string }) {
  return (
    <>
      <p>
        onebrowser is free, open-source software for a Mac or Linux computer you own. With it, {name} can ask AI you already pay for, such as Claude or ChatGPT, at no
        extra cost per question and with no key to hand over.
      </p>
      <p>
        <a href="https://github.com/wecankeepit/onebrowser" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
          See onebrowser on GitHub
        </a>
        . Connecting it to sites such as {name} isn’t part of its easy setup yet: today that means editing its settings file.
      </p>
    </>
  )
}
