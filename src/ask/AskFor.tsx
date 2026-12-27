/**
 * /ask-for.html (run contract §17 "The window for a site"): a site opened this window so that its visitor can use their own subscriptions there. The person
 * signs in here, allows the site here, and sees here what it asks. Closing the window ends it.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useAuth } from '../hooks/useAuth'
import { useBridge } from '../hooks/useBridge'
import { useTheme } from '../hooks/useTheme'
import { bridgeState } from '../council/bridge-view'
import { hasLevels, mayAsk, readFromSite, signInProblem, siteLabel, START, webOnly, wrongDevice, type FailKind, type ToSite } from './protocol'
import { useAsk } from './useAsk'

const DEV = import.meta.env.DEV
const LINK = 'underline underline-offset-2'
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
  /** What somebody who isn't signed in chose: to read how to get onebrowser, or to sign in to theirs. */
  const [way, setWay] = useState<'setup' | 'have'>()
  /** Google's window is open: a second press would only close the first. */
  const [busy, setBusy] = useState(false)
  const settled = useSettled()
  const name = siteLabel(site)

  const tell = useCallback((m: ToSite) => (window.opener as Window | null)?.postMessage(m, site), [site])
  const { asked, ask, stop } = useAsk(site, tell, hasLevels(bridge?.catalogs ?? []))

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
      // Nothing about a missing computer on a hello: the person may be typing its code here.
      else if (s.none && m.type === 'bw-ask') refuse('not_paired', 'No computer with onebrowser is connected to this account.')
      else if (m.type === 'bw-ask') s.ready ? void s.ask(m.id, m.prompt, m.ais) : refuse('denied', 'Not allowed in the bloomwinnow window yet.')
      else if (s.ready) tell({ type: 'bw-ready' })
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [site, tell])
  useEffect(() => {
    if (ready) tell({ type: 'bw-ready' })
  }, [ready, tell])

  const who = user && !isAnonymous && (
    <p className="text-xs text-muted-foreground">
      Signed in as {user.email}.{' '}
      <button type="button" className={LINK} onClick={() => { setAllowed(false); void signOut() }}>
        Sign out
      </button>
    </p>
  )

  if (loading) return <Frame title="Connecting…" />
  const back = (
    <button type="button" className={BUTTON} disabled={!settled} onClick={() => { tell({ type: 'bw-failed', kind: 'denied', say: 'onebrowser was not used.' }); window.close() }}>
      Not now
    </button>
  )
  const signedOut = !user || isAnonymous
  const setUp = <SetUp name={name} onHave={() => setWay('have')} signedIn={!signedOut}>{back}</SetUp>
  if (way === 'setup') return setUp

  // Most people who come here have no onebrowser: they learn what it is and how to try it, and meet no sign-in unless they say that they have it.
  if (signedOut && !way)
    return (
      <Frame title="Use the AI plans you already have">
        <p>
          onebrowser is free, open-source software for a Mac or Linux computer you own. With it, {name} can ask AI you already pay for, such as Claude or ChatGPT, at no extra cost per
          question and with no key to hand over.
        </p>
        <div className="flex flex-wrap gap-2">
          <SetItUp className={STRONG} disabled={!settled} onGo={() => setWay('setup')} />
          <button type="button" className={BUTTON} disabled={!settled} onClick={() => setWay('have')}>
            I have onebrowser
          </button>
          {back}
        </div>
      </Frame>
    )
  if (signedOut)
    return (
      <Frame title="Sign in to use your onebrowser">
        <p>bloomwinnow is the site that passes your questions to your onebrowser, so you sign in with the Google account you connect it to. {name} doesn’t get your sign-in. It gets the answers.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={STRONG} disabled={!settled || busy} onClick={() => { setBusy(true); setProblem(undefined); void signInWithGoogle().catch((e: unknown) => setProblem(signInProblem(e))).finally(() => setBusy(false)) }}>
            {busy ? 'Waiting for Google’s window…' : 'Sign in with Google'}
          </button>
          <button type="button" className={BUTTON} onClick={() => { setProblem(undefined); setWay(undefined) }}>
            Back
          </button>
        </div>
        {problem && <p role="alert">{problem}</p>}
      </Frame>
    )
  if (none)
    return (
      <Frame title="Connect your onebrowser">
        <p>No computer is connected to this account yet. Press “Connect to bloomwinnow” on onebrowser’s page, type the code it shows here, then press “It was me: allow” there.</p>
        <Code pair={bridge!.pair} />
        <div className="flex flex-wrap gap-2">
          <SetItUp className={BUTTON} onGo={() => setWay('setup')} />
          {back}
        </div>
        {who}
      </Frame>
    )
  if (!allowed)
    return (
      <Frame title={`Let ${name} ask on your subscriptions?`}>
        <p>While this window is open, what you ask on {name} goes to your own plans, and {name} gets the answers. You see each question here.</p>
        <p>
          AI programs on your computer answer, up to three of them where {name} compares AIs.{' '}
          {webOnly(bridge?.catalogs ?? []) ? 'They can search the web for it, and can’t open your files, run commands or use the sites you’re signed in to.' : 'They work with the access they normally have there, so allow only a site you trust.'}
        </p>
        {computer?.state === 'offline' && <p role="status">{bridge?.pairedHere ? 'Connected. If onebrowser’s page asks, press “It was me: allow” there. Your computer answers within a minute.' : 'Your computer looks off right now. It has to be on to answer.'}</p>}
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

/** Opens onebrowser's setup page beside this window, which goes on to the steps. A phone or a Windows computer can't run it, so there only the steps show. */
function SetItUp({ className, disabled, onGo }: { className: string; disabled?: boolean; onGo: () => void }) {
  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
      onClick={() => {
        if (!wrongDevice(navigator.userAgent, navigator.maxTouchPoints)) window.open(START, '_blank', 'noopener,noreferrer')
        onGo()
      }}
    >
      Set it up
    </button>
  )
}

/** For somebody who wants to try onebrowser: the three steps, with the details where the open code is. */
function SetUp({ name, signedIn, onHave, children }: { name: string; signedIn: boolean; onHave: () => void; children: ReactNode }) {
  const wrong = wrongDevice(navigator.userAgent, navigator.maxTouchPoints)
  return (
    <Frame title="Set up onebrowser">
      {wrong && <p role="status" className="rounded-md border border-border p-2">{wrong}</p>}
      <ol className="flex list-decimal flex-col gap-3 pl-5">
        <li>
          Install it on your computer, beside an AI program you’re signed in to there, such as Claude Code.{' '}
          <a href={START} target="_blank" rel="noopener noreferrer" className={LINK}>
            How to install it
          </a>
        </li>
        <li>Ask it something on its own page. It works there from the start, without {name} or bloomwinnow.</li>
        <li>
          Press “Connect to bloomwinnow” on its page. It shows a code. Come back here, sign in and type it, then press “It was me: allow” on its page, and {name} can ask your plans.
        </li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={STRONG} onClick={onHave}>
          {signedIn ? 'Type the code' : 'I have onebrowser'}
        </button>
        {children}
      </div>
    </Frame>
  )
}

/** The code that onebrowser shows. Once it is taken, the window goes on by itself. */
function Code({ pair }: { pair: (code: string) => Promise<string | null> }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const send = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setProblem(undefined)
    const words = await pair(code)
    setBusy(false)
    if (words) setProblem(`${words[0]!.toUpperCase()}${words.slice(1).replaceAll('the bridge', 'onebrowser')}.`)
  }
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => void send(e)}>
      <label htmlFor="code">The code onebrowser shows</label>
      <div className="flex gap-2">
        <input id="code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={20} className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-1.5 font-mono text-base" />
        <button type="submit" className={STRONG} disabled={busy || !code.trim()}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </div>
      {problem && <p role="alert">{problem}</p>}
    </form>
  )
}
