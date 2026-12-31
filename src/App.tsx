import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Moon, Sun, X } from 'lucide-react'
import { BloomwinnowLogo } from './components/BloomwinnowLogo'
import { CouncilPanel } from './components/CouncilPanel'
import { InputBox, type Attachment } from './components/InputBox'
import { MeasuredPanel } from './components/MeasuredPanel'
import { useCouncil } from './council/useCouncil'
import { groundingForTurn, groundingOptions } from './council/grounding'
import type { Secrets } from './council/council'
import { useAuth } from './hooks/useAuth'
import { useCatalog } from './hooks/useCatalog'
import { useHarnesses } from './hooks/useHarnesses'
import { useOpenRouterConnect } from './hooks/useOpenRouterConnect'
import { useProviderModelLoader, useProviderModelsVersion } from './hooks/useProviderModels'
import { usePerplexityConnect } from './hooks/usePerplexityConnect'
import { useSecrets } from './hooks/useSecrets'
import { useBridge } from './hooks/useBridge'
import { useApiKeys } from './hooks/useApiKeys'
import { usePaidSettings } from './hooks/usePaidSettings'
import { usePaymentsProfile } from './hooks/usePaymentsProfile'
import { secretsHeld } from './council/payments-view'
import { actingComposerLine, isBridgeRoot, seatRefusal, setBridgeView, subscribeBridge } from './council/bridge'
import { bridgeState, budgetOf, driverDown, surfacesOf, takingRequests } from './council/bridge-view'
import { Simulacrum } from './components/Simulacrum'
import { Tagline } from './components/Tagline'
import { useTheme } from './hooks/useTheme'
import { useCleanview } from './hooks/useCleanview'
import { useConversation } from './hooks/useConversation'
import { useHistory } from './hooks/useHistory'
import { HistoryPanel } from './components/HistoryPanel'
import { Transcript } from './components/Transcript'
import type { AttachmentMeta } from './council/run-types'
import { SIGN_IN_TO_ATTACH, anonAttachOn, draftFiles, overLimit, guessKind, pdfPages } from './council/prompt-files'
import { uploadAll } from './hooks/upload'
import { STALE_APP } from './council/stale'
import { FAKE_SENT_NOTE, FAKE_UPLOAD, fakeUpload } from './fixtures/fake-upload'
import { armTone } from './council/tone'
import { FourPanelShell, type MainInfo, type Side } from './shell'

const CIRCLE =
  'flex shrink-0 items-center justify-center rounded-full border border-border bg-background text-foreground hover:bg-muted'
const CIRCLE_SIZE = { width: 'var(--tab)', height: 'var(--tab)' }

let nextId = 1
const uid = () => String(nextId++)

export default function App() {
  const { theme, toggleTheme } = useTheme()
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<Attachment[]>([])
  /** Page counts of the draft's PDFs, by attachment id. */
  const [pdfPagesById, setPdfPages] = useState<Record<string, number>>({})
  const [focusKey, setFocusKey] = useState(0)
  const { user, isAnonymous, signInWithGoogle, signOut } = useAuth()
  const { held, subscriptions, removeSecret, setDefaultSecret, setSubscriptions } = useSecrets(user?.uid)
  const bridge = useBridge(user?.uid, isAnonymous)
  // §16 B2: the onebrowser payments profile, read only while PAYMENTS_PROFILE is on and a bridge is paired.
  const paired = !!bridge && bridgeState(bridge.pairedHere, bridge.heartbeat, Date.now(), bridge.flag).state !== 'unpaired'
  const profile = usePaymentsProfile(user?.uid, isAnonymous, paired)
  // What the chips may offer: the stored keys, plus the profile's offered entries while the switch is on (payg.ts heldKinds).
  const secrets: Secrets = useMemo(() => secretsHeld(Object.keys(held), profile), [held, profile])
  const apiKeys = useApiKeys(user?.uid, isAnonymous)
  // §15.30 undefined while PAID_SELF is off.
  const paid = usePaidSettings(user?.uid, isAnonymous, apiKeys?.keys.map((k) => k.id).join() ?? '')
  // §14.2a: the selector's bridge rows read this; re-checked every 15 s so "online" turns "offline" on its own.
  useEffect(() => {
    const publish = () => {
      const st = bridgeState(bridge?.pairedHere, bridge?.heartbeat, Date.now(), bridge?.flag)
      setBridgeView({
        catalogs: bridge?.catalogs ?? [],
        paired: !!bridge && st.state !== 'unpaired',
        online: st.state === 'online',
        notDrivable: (bridge?.sites ?? []).filter((s) => !s.drivable).map((s) => s.site),
        noMachine: (bridge?.sites ?? []).filter((s) => s.noMachine).map((s) => s.site),
        taking: takingRequests(bridge?.heartbeat),
        ...(budgetOf(bridge?.heartbeat) ? { budget: budgetOf(bridge?.heartbeat)! } : {}),
        ...(driverDown(bridge?.heartbeat) ? { driver: driverDown(bridge?.heartbeat)! } : {}),
        // §14.11b each program surface's own driver and allowance (shown only while program seats are on).
        ...(surfacesOf(bridge?.heartbeat) ? { surfaces: surfacesOf(bridge?.heartbeat)! } : {}),
        ...('lastSeen' in st && st.lastSeen != null ? { lastSeen: st.lastSeen } : {}),
      })
    }
    publish()
    const id = setInterval(publish, 15_000)
    return () => clearInterval(id)
  }, [bridge])
  const orConnect = useOpenRouterConnect(!!user && !isAnonymous)
  const pxConnect = usePerplexityConnect(!!user && !isAnonymous)
  const { connect: connectOR, status: orStatus } = orConnect
  const { connect: connectPX, status: pxStatus } = pxConnect
  const keys = useMemo(
    () => ({
      held,
      removeSecret,
      setDefaultSecret,
      subscriptions,
      setSubscriptions,
      bridge,
      apiKeys,
      ...(paid ? { paid } : {}),
      ...(profile ? { profile } : {}),
      connects: {
        'openrouter-pkce': { connect: () => void connectOR(), status: orStatus },
        'perplexity-mcp': { connect: () => void connectPX(), status: pxStatus },
      },
    }),
    [held, removeSecret, setDefaultSecret, subscriptions, setSubscriptions, bridge, apiKeys, paid, profile, connectOR, orStatus, connectPX, pxStatus],
  )
  const { catalog } = useCatalog()
  const { harnesses } = useHarnesses()
  const providerVersion = useProviderModelsVersion()
  const council = useCouncil({ catalog, harnesses, secrets, providerVersion })
  const grounding = { value: groundingForTurn(council.grounding, secrets), options: groundingOptions(secrets), onChange: council.setGrounding }
  const thinking = { value: council.thinking, onChange: council.setThinking }
  // Seats on a provider route (a direct chat seat, a runner on the user's key) list that provider's models.
  const providerErrors = useProviderModelLoader([council.secretary, ...council.peers], !!user && !isAnonymous)
  const conversation = useConversation(user?.uid)
  const turnShape = useMemo(() => ({ first: !conversation.cid, attached: attachments.length > 0 }), [conversation.cid, attachments.length])
  // A refusal the page can foresee before sending (seatRefusal): a seat that cannot grade beside other
  // seats, or one that acts on every step on a later turn of a conversation. Nothing is sent.
  const sendRefusal = useSyncExternalStore(subscribeBridge, () => seatRefusal(council.peers.filter((p) => council.evaluations[p.id]?.status === 'ready'), turnShape))
  // Read as a store snapshot: the line depends on the bridge catalogs (which tools start on), which arrive after the page loads.
  const actingText = useSyncExternalStore(subscribeBridge, () => actingComposerLine(council.peers, turnShape))
  const actingLine = actingText ? { text: actingText, on: !actingText.startsWith('no seat') } : undefined
  const history = useHistory(user?.uid, !conversation.isFixture)
  const { cleanview, toggleCleanview } = useCleanview()
  // Expanded chip mode: the council bar's toggle, also read by the answer chips.
  const [verbose, setVerbose] = useState(false)
  const toggleVerbose = useCallback(() => setVerbose((v) => !v), [])
  const account = useMemo(
    () => ({
      isAnonymous,
      email: user?.email,
      signIn: () => void signInWithGoogle().catch(console.error),
      signOut: () => void signOut(),
    }),
    [isAnonymous, user?.email, signInWithGoogle, signOut],
  )

  // B and T panel heights follow their content until the user drags them themselves.
  const bMode = useRef<'auto' | 'manual'>('auto')
  const tMode = useRef<'auto' | 'manual'>('auto')
  const bHeight = useRef(0)
  const mainRef = useRef<MainInfo | null>(null)

  const onBottomHeight = useCallback((px: number) => {
    bHeight.current = px
    const m = mainRef.current
    if (m && bMode.current === 'auto' && m.sizes.B > 0 && Math.abs(m.sizes.B - px) > 1) m.setSize('B', px)
  }, [])

  const onTopHeight = useCallback((px: number) => {
    const m = mainRef.current
    if (m && tMode.current === 'auto' && m.sizes.T > 0 && Math.abs(m.sizes.T - px) > 1) m.setSize('T', px)
  }, [])

  const onUserResize = useCallback((side: Side) => {
    if (side === 'B') bMode.current = 'manual'
    if (side === 'T') tMode.current = 'manual'
  }, [])

  // §13.9: upload progress per attachment, whether files are going up, and the line under them.
  const [progress, setProgress] = useState<Record<string, number>>({})
  const [uploading, setUploading] = useState(false)
  const [attachNote, setAttachNote] = useState<string>()
  // Dev: `?upload=fake` lets an anonymous session try the attach flow (nothing is sent).
  // §13.9 "Anonymous attachments": with ANON_ATTACH on, an anonymous account attaches too (5 files of 10 MB, to uploads-anon/); off, as before.
  const anonAttach = !!user && isAnonymous && anonAttachOn()
  const canAttach = (!!user && !isAnonymous) || anonAttach || !!FAKE_UPLOAD
  // A refusal about the day's attached bytes comes after the upload: said under the files, which come back to the draft.
  useEffect(() => {
    if (conversation.attachRefused) setAttachNote(conversation.attachRefused)
  }, [conversation.attachRefused])
  const addFiles = useCallback(
    (files: File[]) => {
      if (!files.length) return
      // Anonymous accounts cannot attach (§13.9): say so rather than take the files.
      if (!canAttach) return setAttachNote(SIGN_IN_TO_ATTACH)
      setAttachNote(undefined)
      const added = files.map((file) => ({ id: uid(), file }))
      setAttachments((a) => [...a, ...added])
      // §13.3: a PDF's page count, read from its first 4 MB, so a chip can say "sees pages 1–8 of N".
      for (const { id, file } of added)
        if (guessKind(file.type, file.name) === 'pdf')
          void file
            .slice(0, 4 * 1024 * 1024)
            .arrayBuffer()
            .then((b) => {
              const n = pdfPages(new Uint8Array(b))
              if (n) setPdfPages((m) => ({ ...m, [id]: n }))
            })
            .catch(() => {})
    },
    [canAttach],
  )

  /** First interaction in main: open B (auto-sized) and carry the content over. */
  const start = (text: string, files: File[]) => {
    bMode.current = 'auto'
    setDraft(text)
    addFiles(files)
    mainRef.current?.open('B', Math.max(bHeight.current, 140))
    setFocusKey((k) => k + 1)
  }

  const sendPrompt = async () => {
    // Within the press itself: only then may the page sound when the answer is in.
    armTone()
    // A prompt still on its way has no turn yet: a second one now would start another conversation.
    if (uploading || conversation.pending) return
    const prompt = draft.trim()
    if (!prompt && attachments.length === 0) return
    const peers = council.peers
      .filter((p) => council.evaluations[p.id]?.status === 'ready')
      .map(({ acting: _a, ...p }) => (isBridgeRoot(p.root) && p.judge ? (({ judge: _j, ...rest }) => rest)(p) : p))
    if (!peers.length && !conversation.isFixture) {
      conversation.fail('no council chip is ready: pick a harness and model for at least one')
      return
    }
    // Foreseen refusal (seatRefusal): said here, nothing is sent.
    if (sendRefusal && !conversation.isFixture) {
      conversation.fail(sendRefusal)
      return
    }
    // §13.9: files go up first; a limit or a failed upload stops the send and keeps everything typed.
    let ready = attachments
    if (attachments.length) {
      if (!canAttach || !user) return setAttachNote(SIGN_IN_TO_ATTACH)
      const over = overLimit(attachments.map((a) => a.file), anonAttach)
      if (over) return setAttachNote(over)
      setAttachNote(undefined)
      if (attachments.some((a) => !a.upload)) {
        setUploading(true)
        const r = await uploadAll(user.uid, attachments, (id, f) => setProgress((p) => ({ ...p, [id]: f })), FAKE_UPLOAD ? fakeUpload : undefined, anonAttach)
        setUploading(false)
        ready = attachments.map((a) => (r.done[a.id] ? { ...a, upload: r.done[a.id] } : a))
        setAttachments((cur) => cur.map((a) => (r.done[a.id] ? { ...a, upload: r.done[a.id] } : a)))
        // §13.9: after a deploy the upload cannot load; nothing was sent, and only a reload helps.
        if (r.failed?.stale) return setAttachNote(`could not upload ${r.failed.name}: ${STALE_APP}. Nothing was sent.`)
        if (r.failed) return setAttachNote(`could not upload ${r.failed.name}: ${r.failed.reason}. Nothing was sent; send again to retry.`)
      }
      if (FAKE_UPLOAD) return setAttachNote(FAKE_SENT_NOTE)
    }
    const meta: AttachmentMeta[] = ready.map((a) => ({ name: a.file.name, type: a.file.type || 'application/octet-stream', size: a.file.size, upload: a.upload! }))
    const kept = { draft, attachments: ready }
    setProgress({})
    setDraft('')
    setAttachments([])
    setFocusKey((k) => k + 1)
    void conversation
      .send(prompt, meta, { secretary: council.secretaryForTurn(), peers, stop: council.stop, grounding: groundingForTurn(council.grounding, secrets), level: 1, ...(council.thinking ? { thinking: council.thinking } : {}) })
      .then((ok) => {
        // Give the text back if the turn never started.
        if (ok) return
        setDraft((d) => d || kept.draft)
        setAttachments((a) => (a.length ? a : kept.attachments))
      })
  }

  // Re-enter auto mode whenever B is closed, so the next auto-open fits the box again.
  useEffect(() => {
    const m = mainRef.current
    if (m && m.sizes.B === 0) bMode.current = 'auto'
    if (m && m.sizes.T === 0) tMode.current = 'auto'
  })

  return (
    <FourPanelShell
      onUserResize={onUserResize}
      topLeftExtra={(info) => (
        <>
          <button type="button" onClick={toggleTheme} aria-label="toggle theme" className={CIRCLE} style={CIRCLE_SIZE}>
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <button type="button" onClick={info.closeAll} aria-label="close all panels" className={CIRCLE} style={CIRCLE_SIZE}>
            <X size={18} />
          </button>
        </>
      )}
      left={() => (
        <div className="flex flex-col gap-3 px-3 pt-3 pb-3">
          <div className="flex justify-center">
            <BloomwinnowLogo />
          </div>
          <HistoryPanel
            history={history}
            {...(conversation.cid ? { current: conversation.cid } : {})}
            onOpen={conversation.open}
            onNew={conversation.reset}
            anonymous={isAnonymous}
            disabled={conversation.isFixture}
          />
        </div>
      )}
      top={() => (
        <MeasuredPanel onHeight={onTopHeight}>
          <CouncilPanel council={council} account={account} keys={keys} providerErrors={providerErrors} verbose={verbose} onToggleVerbose={toggleVerbose} turn={turnShape} files={draftFiles(attachments.map((a) => ({ name: a.file.name, type: a.file.type, size: a.file.size, ...(pdfPagesById[a.id] ? { pages: pdfPagesById[a.id] } : {}) })))} />
        </MeasuredPanel>
      )}
      right={() => null}
      bottom={(info) => (
        <MeasuredPanel onHeight={onBottomHeight} className="p-3">
          <InputBox
            value={draft}
            onChange={setDraft}
            attachments={attachments}
            onAddFiles={addFiles}
            onRemoveAttachment={(id) => {
              setAttachments((a) => a.filter((x) => x.id !== id))
              setAttachNote(undefined)
            }}
            onSendPrompt={() => void sendPrompt()}
            progress={progress}
            uploading={uploading}
            {...(attachNote ? { note: attachNote } : {})}
            {...(canAttach ? {} : { attachOff: SIGN_IN_TO_ATTACH, onAttachOff: () => setAttachNote(SIGN_IN_TO_ATTACH), onSignIn: signInWithGoogle })}
            onSendSecretary={() => {}}
            onSendSearch={() => {}}
            enterSends={!info.isMobile}
            focusKey={focusKey}
            maxTextareaHeight={Math.round(info.viewport.height * 0.4)}
            cleanview={cleanview}
            onToggleCleanview={toggleCleanview}
            grounding={grounding}
            thinking={thinking}
            {...(sendRefusal ? { refusal: sendRefusal } : {})}
            {...(actingLine ? { acting: actingLine } : {})}
          />
        </MeasuredPanel>
      )}
      main={(info) => {
        mainRef.current = info
        const c = conversation
        // Reopening from the address or the history: its turns are on their way.
        if (c.cid && !c.isFixture && c.turns.length === 0 && !c.pending && !c.error) {
          return <div className="flex h-full items-center justify-center text-sm text-muted-foreground">opening the conversation…</div>
        }
        if (c.turns.length === 0 && !c.pending && !c.error) {
          return (
            <div className="flex h-full flex-col items-center justify-center gap-6 px-4 py-16">
              {c.notice && (
                <div className="text-sm text-foreground" role="status">
                  {c.notice}
                </div>
              )}
              <Tagline />
              {info.sizes.B === 0 && (
                <div className="w-full">
                  <Simulacrum onStart={start} grounding={grounding} thinking={thinking} />
                </div>
              )}
            </div>
          )
        }
        return <Transcript turns={c.turns} pending={c.pending} error={c.error} cleanview={cleanview} verbose={verbose} onCancel={c.cancel} />
      }}
    />
  )
}
