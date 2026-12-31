import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown, KeyRound, Plus } from 'lucide-react'
import { judgeShortfall, pictureJudgeShortfall } from '../council/artifacts'
import { autoJudgeLine, autoJudges } from '../council/surrogate'
import { findModel } from '../council/catalog'
import { driverDownLine, isResearchSeat, seatRefusal, RESEARCH_ESTIMATE, CLAUDE_ALLOWANCE, GOOGLE_BESIDE_GEMINI_PICTURE, ORDINARY_CHATS, temporaryPickerLine, bridgeEstimate, claudeBridgeSeat, bridgeView, googleBesideGeminiPicture, isSiteRoot, subscribeBridge, type TurnShape } from '../council/bridge'
import type { Council, OpenPicker } from '../council/useCouncil'
import { STOPS, type Stop } from '../council/council'
import { PeerChip } from './PeerChip'
import { chipNote, pagesNote, type PromptFile } from '../council/prompt-files'
import type { PickerDeps } from './Pickers'
import { SecretsSettings, type SecretsSettingsProps } from './SecretsSettings'

const Say = ({ children }: { children: ReactNode }) => (
  <div className="text-center text-xs text-foreground" role="status">
    {children}
  </div>
)

export interface Account {
  isAnonymous: boolean
  email?: string | null
  signIn: () => void
  signOut: () => void
}

/**
 * T panel content: the chip row (secretary, council, add, settings toggle), with the
 * speed/IQ, keys and account controls (web grounding is the prompt's, in the B panel) shown above only when settings are expanded.
 */
export function CouncilPanel({ council, account, keys, providerErrors, verbose, onToggleVerbose, files = [], turn }: {
  council: Council
  /** §14.7d this turn as the bridge seats' answer line reads it: the conversation's first prompt, an attachment. */
  turn?: TurnShape
  /** §13.9: the draft's attached files, so each chip can say which it cannot see. */
  files?: PromptFile[]
  account: Account
  /** The keys settings: held secrets and how to remove or connect them. */
  /** Why a provider's model list could not load, by provider id. */
  providerErrors?: Record<string, string>
  keys: Pick<SecretsSettingsProps, 'held' | 'removeSecret' | 'connects' | 'setDefaultSecret' | 'subscriptions' | 'setSubscriptions' | 'bridge' | 'apiKeys' | 'paid' | 'profile'>
  /** Expanded chip mode: shared with the transcript's answer chips. */
  verbose: boolean
  onToggleVerbose: () => void
}) {
  const c = council
  // Coming back from a Connect flow opens the keys settings, where its status shows.
  const returning = Object.values(keys.connects ?? {}).some((f) => f && f.status.state !== 'idle')
  const [settingsOpen, setSettingsOpen] = useState(returning)
  const [keysOpen, setKeysOpen] = useState(returning)
  const toggleVerbose = onToggleVerbose
  const deps = useMemo<PickerDeps>(
    () => ({
      catalog: c.catalog,
      harnesses: c.harnesses,
      stop: c.stop,
      secrets: c.secrets,
      setHarness: c.setHarness,
      setModel: c.setModel,
      setEffort: c.setEffort,
      thinking: c.thinking,
      setTools: c.setTools,
      setPermissions: c.setPermissions,
      ...(turn ? { turn } : {}),
      isAnonymous: account.isAnonymous,
      signIn: account.signIn,
      connects: keys.connects,
      subscriptions: keys.subscriptions,
      providerErrors,
      grounding: c.grounding,
    }),
    [c.catalog, c.harnesses, c.stop, c.secrets, c.setHarness, c.setModel, c.setEffort, c.setTools, c.setPermissions, c.thinking, turn, account.isAnonymous, account.signIn, keys.connects, c.grounding, keys.subscriptions, providerErrors],
  )
  // §13.3 enough judges, said before sending: seats that output media need two seats that can grade and see it.
  const shortfall = useMemo(() => judgeShortfall(c.peers, c.catalog), [c.peers, c.catalog])
  // §13.8: each judged-for seat's automatic judge, for its read-only line (the same pick useCouncil applies).
  const auto = useMemo(() => autoJudges(c.peers, c.catalog, c.secrets, c.stop), [c.peers, c.catalog, c.secrets, c.stop])
  // §14.7: a bridge picture seat with fewer than two seats that can judge a picture. Read as a store
  // snapshot so it changes when the bridge catalogs (which tool makes pictures) arrive. When the
  // generator rule above already says images cannot be judged, it is not said twice.
  const pictureJudges = useSyncExternalStore(subscribeBridge, () => pictureJudgeShortfall(c.peers, c.catalog))
  const pictureLine = pictureJudges && !shortfall.some((l) => l.includes('judge images')) ? pictureJudges : undefined
  // §14: bridge seats answer one at a time, about 2 minutes a call: say so before sending.
  // §14.11b a program seat runs as its own program, not in the one browser: not counted here, nor in the ordinary-chats line.
  const bridgeSeats = c.peers.filter((p) => isSiteRoot(p.root)).length
  const estimate = bridgeEstimate(bridgeSeats)
  // The seats that will be sent (complete and unlocked), as the server will see the council.
  const gradeRefusal = useSyncExternalStore(subscribeBridge, () => seatRefusal(c.peers.filter((p) => c.evaluations[p.id]?.status === 'ready'), turn ?? { first: true }))
  // §14.7c a seat whose mode's temporary chat does not offer its model and effort: that step runs in an ordinary chat; a snapshot, so it follows the catalogs.
  const pickerLine = useSyncExternalStore(subscribeBridge, () => temporaryPickerLine(c.peers))
  // §14.10: a seat with a research tool on starts a long run; said beside the estimate. A snapshot, so it follows the catalogs.
  const research = useSyncExternalStore(subscribeBridge, () => c.peers.some((p) => p.role === 'council' && isResearchSeat(p)))
  // §14.8: while the bridge's driver is down, the estimate line says why instead.
  const driver = useSyncExternalStore(subscribeBridge, driverDownLine)
  const budget = useSyncExternalStore(subscribeBridge, () => bridgeView().budget)
  // §14.7: a Google model beside a Gemini picture seat; one plain line under the estimate, never blocks.
  // Read as a snapshot so it changes when the catalogs (which tool makes pictures) arrive.
  const googleNote = useSyncExternalStore(subscribeBridge, () => googleBesideGeminiPicture([c.secretary, ...c.peers]))
  const [notesOpen, setNotesOpen] = useState(false)
  const notes = [
    estimate && !driver ? `${bridgeSeats === 1 ? '1 bridge seat' : `${bridgeSeats} bridge seats`}: about ${estimate.calls} calls (an answer and a grade each), one at a time, about 2 minutes each: roughly ${estimate.minutes} minutes before the turn finishes, more if one writes the synthesis${budget ? `; ${budget.left} seat ${budget.left === 1 ? 'turn' : 'turns'} left today (${budget.used} of ${budget.limit} used)` : ''}` : '',
    research && !driver ? RESEARCH_ESTIMATE : '',
    bridgeSeats > 0 ? ORDINARY_CHATS : '',
    pickerLine ?? '',
    claudeBridgeSeat([c.secretary, ...c.peers]) ? CLAUDE_ALLOWANCE : '',
    googleNote ? GOOGLE_BESIDE_GEMINI_PICTURE : '',
    pictureLine ?? '',
  ].filter(Boolean)
  const openFor = (id: string) => (which: OpenPicker['which'] | null) => c.setOpen(which ? { id, which } : null)

  return (
    <div className="flex flex-col gap-3 px-4 pt-3 pb-3">
      {settingsOpen && (
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm">
          <label className="flex flex-col items-center gap-1">
            <span data-story="slider" className="font-medium">prioritize</span>
            <input
              type="range"
              min={0}
              max={3}
              step={1}
              value={c.stop}
              onChange={(e) => c.setStop(Number(e.target.value) as Stop)}
              aria-label="prioritize"
              className="w-40 accent-current"
            />
            <span className="flex w-44 justify-between text-[11px] text-muted-foreground">
              {STOPS.map((name, i) => (
                <span key={name} className={i === c.stop ? 'text-foreground' : ''}>
                  {name}
                </span>
              ))}
            </span>
          </label>
          <button
            type="button"
            onClick={() => setKeysOpen((o) => !o)}
            aria-expanded={keysOpen}
            className={`flex items-center gap-1.5 rounded-full border border-border px-3 py-1 hover:bg-muted ${keysOpen ? 'bg-muted' : ''}`}
          >
            <KeyRound size={14} />
            <span>keys{Object.keys(keys.held).length ? ` · ${Object.keys(keys.held).length}` : ''}</span>
          </button>
          <div data-keep className="flex items-center gap-2 text-muted-foreground">
            {account.isAnonymous ? (
              <button type="button" onClick={account.signIn} className="rounded-full border border-border px-3 py-1 hover:bg-muted">
                sign in
              </button>
            ) : (
              <>
                <span className="max-w-40 truncate">{account.email}</span>
                <button type="button" onClick={account.signOut} className="rounded-full border border-border px-3 py-1 hover:bg-muted">
                  sign out
                </button>
              </>
            )}
          </div>
        </div>
      )}
      {settingsOpen && keysOpen && (
        <div className="flex justify-center">
          <SecretsSettings
            {...keys}
            harnesses={c.harnesses}
            isAnonymous={account.isAnonymous}
            signIn={account.signIn}
          />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-center gap-2">
        <PeerChip
          peer={c.secretary}
          evaluation={c.evaluations[c.secretary.id]!}
          open={c.open}
          onOpen={openFor(c.secretary.id)}
          deps={deps}
          verbose={verbose}
          onToggleVerbose={toggleVerbose}
          unseen={chipNote(c.secretary, c.peers, files, deps.catalog)}
        />
        {c.peers.map((p) => (
          <PeerChip
            key={p.id}
            peer={p}
            evaluation={c.evaluations[p.id]!}
            open={c.open}
            onOpen={openFor(p.id)}
            onRemove={() => c.removePeer(p.id)}
            deps={deps}
            verbose={verbose}
            onToggleVerbose={toggleVerbose}
            unseen={chipNote(p, c.peers, files, deps.catalog)}
            pages={pagesNote(p, files, deps.catalog)}
            judgeLine={auto.has(p.id) ? autoJudgeLine(auto.get(p.id), findModel(c.catalog, p.model)) : undefined}
          />
        ))}
        <button
          type="button"
          onClick={c.addPeer}
          aria-label="add peer"
          className="flex h-7 w-7 items-center justify-center rounded-md bg-muted text-muted-foreground hover:text-foreground"
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          data-story="seats"
          onClick={() => setSettingsOpen((o) => !o)}
          title={settingsOpen ? 'hide council settings' : 'show council settings'}
          className={`flex h-7 items-center gap-1 rounded-md bg-muted px-2 text-[10px] leading-none ${
            settingsOpen ? 'text-foreground' : 'text-muted-foreground'
          } hover:text-foreground`}
        >
          <svg className="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="8" y1="4" x2="8" y2="20" />
            <circle cx="8" cy="9" r="2" fill="currentColor" />
            <line x1="16" y1="4" x2="16" y2="20" />
            <circle cx="16" cy="15" r="2" fill="currentColor" />
          </svg>
          <span className="flex flex-col gap-0.5">
            <span>council</span>
            <span>settings</span>
          </span>
        </button>
      </div>
      {/* What stands in the way is said; the rest is one line that opens. */}
      {estimate && driver && <Say>{driver}</Say>}
      {/* Foreseen (seatRefusal): the server refuses a seat that cannot grade beside others, or one that acts on every step on a later turn. */}
      {gradeRefusal && <Say>{gradeRefusal}</Say>}
      {estimate && !driver && budget && estimate.calls > budget.left && (
        <Say>{`${budget.left} seat ${budget.left === 1 ? 'turn' : 'turns'} left today (${budget.used} of ${budget.limit} used): this turn needs about ${estimate.calls}, and the bridge refuses past its daily limit`}</Say>
      )}
      {notes.length > 0 && (
        <div className="text-center text-xs text-muted-foreground">
          <button type="button" aria-expanded={notesOpen} onClick={() => setNotesOpen((o) => !o)} className="hover:text-foreground">
            {estimate && !driver ? `about ${estimate.minutes} minutes: ${bridgeSeats === 1 ? '1 agent answers' : `${bridgeSeats} agents answer`} at your own sites, one at a time` : `${notes.length === 1 ? 'a note' : `${notes.length} notes`} on these agents`}
            <ChevronDown size={12} aria-hidden className={`ml-1 inline transition-transform ${notesOpen ? 'rotate-180' : ''}`} />
          </button>
          {notesOpen && (
            <div role="status" className="mx-auto mt-1 flex max-w-2xl flex-col gap-1">
              {notes.map((l) => <div key={l}>{l}</div>)}
            </div>
          )}
        </div>
      )}
      {shortfall.length > 0 && (
        <div className="flex flex-col items-center gap-0.5 text-center text-xs text-foreground" role="status">
          {shortfall.map((line) => (
            <span key={line} className="flex items-start gap-1">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              <span>{line}; without two judges the turn stops after the answers, unranked</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
