import { useRef } from 'react'
import { AlertTriangle, ChevronDown, KeyRound, X } from 'lucide-react'
import { chipModelLabel, expandedPath, inkFor, shownModel, ZEBRA, type Evaluation, type Peer } from '../council/council'
import { chipName } from '../council/story'
import { mediaOut } from '../council/artifacts'
import { findModel, textOnlySeat } from '../council/catalog'
import { CATEGORY_LABEL, categoryOf } from '../council/media'
import type { OpenPicker } from '../council/useCouncil'
import { HarnessPicker, ModelPicker, ToolsPicker, type PickerDeps } from './Pickers'
import { needsSurrogate } from '../council/surrogate'
import { noMachineLine, planNote, driverDownLine, takesNote, ACTING_HOW, answerActing, ownerAnswersHow, BRIDGE_TIME, GRADES_ORDINARY, NO_PICTURES, SEARCH_ALWAYS_ON, pictureChat, catalogOf, chooseStopText, effortLabel, isBridgeRoot, isLadder, seatEfforts, seatThinking, isOrdinary, limitsOf, makesText, limitsText, modeOf, modeRefusal, siteOf, toolChoices, toolShown, toolsText, defaultPermissionsLabel, allowanceLine, isProgramRoot, programTimeText, seatPermissions, surfaceDownLine } from '../council/bridge'

interface Props {
  peer: Peer
  evaluation: Evaluation
  open: OpenPicker | null
  onOpen: (which: 'harness' | 'model' | 'tools' | null) => void
  onRemove?: () => void
  deps: PickerDeps
  /** Show the full path instead of harness\vendor. Double-clicking any chip toggles it for all. */
  verbose: boolean
  onToggleVerbose: () => void
  /** §13.9: the draft's files this seat cannot see ("cannot see attachment 2 (video)"); it still runs, with a manifest line. */
  unseen?: string
  /** §13.3: a long PDF this seat sees only as its first pages ("attachment 2 (pdf): sees pages 1–8 of 12"). */
  pages?: string
  /** §13.8: a judged-for seat's read-only line (autoJudgeLine), for its full view. */
  judgeLine?: string
}

const CARET =
  'flex h-full items-center rounded px-0.5 text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground'

export function PeerChip({ peer, evaluation, open, onOpen, onRemove, deps, verbose, onToggleVerbose, unseen, pages, judgeLine }: Props) {
  const ready = evaluation.status === 'ready'
  const zebra = peer.color === ZEBRA
  const leftRef = useRef<HTMLButtonElement>(null)
  const rightRef = useRef<HTMLButtonElement>(null)
  const toolsRef = useRef<HTMLButtonElement>(null)
  const title = `${expandedPath(peer)}${peer.model ? `\nmodel: ${shownModel(peer.model)}` : ''}${
    evaluation.missing.length ? `\nneeds: ${evaluation.missing.join(', ')}` : ''
  }`
  const labelStyle = ready
    ? zebra
      ? { background: ZEBRA, color: '#0b0f1a' }
      : { background: peer.color, color: inkFor(peer.color) }
    : undefined
  const which = open?.id === peer.id ? open.which : null
  // §13.2 / §13.3: what the seat can return beyond text, and when its harness cannot capture files yet.
  const entry = peer.model ? findModel(deps.catalog, peer.model) : undefined
  const media = mediaOut(entry)
  const category = categoryOf(entry)
  // §13.8: only a generator seat grows a judging control; every other seat looks as before.
  const generator = peer.role === 'council' && needsSurrogate(entry)
  // §14.2a: a bridge seat says what it costs in time; its own effort (an override) only where the site names values.
  const bridge = isBridgeRoot(peer.root)
  const mode = bridge ? modeOf(peer.root, peer.route) : undefined
  // §14.7a: offered only with the models the list applies to.
  const efforts = seatEfforts(mode, peer.model)
  const ladder = isLadder(mode)
  const effortName = effortLabel(mode)
  const textOnly = textOnlySeat(peer)
  const acting = answerActing(peer, deps.turn ?? { first: true, attached: false })
  const program = isProgramRoot(peer.root)
  const permissions = program ? seatPermissions(peer.root) : []
  const bridgeDetails = program
    ? [noMachineLine(siteOf(peer.root)) ?? surfaceDownLine(siteOf(peer.root)) ?? '', allowanceLine(siteOf(peer.root)) ?? planNote(siteOf(peer.root)) ?? '', modeRefusal(mode) ?? '', `a program seat: ${programTimeText(siteOf(peer.root))}; ${textOnly ? 'text only' : 'text, and the files it writes'}`, peer.permissions ? `permissions: ${peer.permissions}` : `permissions: ${defaultPermissionsLabel(peer.root)}`, takesNote(peer) ? `files: ${takesNote(peer)}` : '', limitsText(limitsOf(catalogOf(siteOf(peer.root)), mode)) ?? ''].filter(Boolean).join('; ')
    : bridge
    ? [noMachineLine(siteOf(peer.root)) ?? driverDownLine() ?? '', modeRefusal(mode) ?? '', `a bridge seat: ${BRIDGE_TIME}; ${textOnly ? 'text only' : 'text, and the files its tools make'}`, isOrdinary(mode) ? GRADES_ORDINARY : '', pictureChat(peer) === 'none' ? NO_PICTURES : '', acting ? acting.text : '', takesNote(peer) ? `files: ${takesNote(peer)}` : '', mode?.searchAlwaysOn ? SEARCH_ALWAYS_ON : '', limitsText(limitsOf(catalogOf(siteOf(peer.root)), mode)) ?? ''].filter(Boolean).join('; ')
    : ''
  // §14.7: a council bridge seat's tool switches (from its mode's catalog).
  const tools = bridge && peer.role === 'council' ? toolChoices(mode) : []
  const noPictures = bridge && !program && peer.role === 'council' && pictureChat(peer) === 'none'

  // The turn's thinking level for this seat (the server's rule), and whether the seat overrides it with its own effort.
  const thinks = seatThinking(peer, deps.thinking)
  const own = !!thinks?.own
  const needsStop = bridge && ladder && efforts.length > 0 && !(peer.effort && efforts.includes(peer.effort))
  const modelText = chipModelLabel(peer) ?? 'choose a model'
  // §13.9 / §13.3: the draft's files this seat cannot see; in the compact view the model control shows a small warning sign and says so in its title.
  const fileNote = [unseen, pages].filter(Boolean).join('\n')

  return (
    <div className={`flex items-center gap-1 rounded-md bg-muted px-1.5 text-xs ${verbose ? 'min-h-8 min-w-0 max-w-full flex-wrap py-0.5' : 'h-8 max-w-full'}`}>
      {peer.role === 'secretary' && <span className="text-[10px] text-muted-foreground">secretary</span>}
      {/* The harness dropdown: the harness as a colored label (colored once the seat is ready); double-click for the full view. */}
      <button
        ref={leftRef}
        type="button"
        onClick={() => onOpen(which === 'harness' ? null : 'harness')}
        onDoubleClick={(e) => { e.preventDefault(); onToggleVerbose() }}
        aria-label="choose harness"
        title={`${title}\ndouble-click for the full view`}
        className={`flex items-center gap-0.5 rounded ${verbose ? '' : 'shrink-0'} ${which === 'harness' ? 'ring-1 ring-foreground/40' : ''}`}
      >
        <span
          style={labelStyle}
          className={`flex select-none items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-[13px] leading-5 font-semibold ${verbose ? 'break-all' : 'whitespace-nowrap'} ${
            ready ? '' : 'border border-border/60 text-muted-foreground'
          }`}
        >
          {verbose ? expandedPath(peer) : chipName(peer, deps.catalog)}
          {evaluation.status === 'locked' && <KeyRound size={12} className="opacity-80" />}
        </span>
        <ChevronDown size={13} className="text-muted-foreground" />
      </button>
      {/* The model dropdown: the model and, for a bridge seat, its effort, in one control. */}
      <button
        ref={rightRef}
        type="button"
        onClick={() => onOpen(which === 'model' ? null : 'model')}
        aria-label="choose model"
        title={[peer.model ? `model: ${shownModel(peer.model)}` : 'model', own ? `its own ${effortName.toLowerCase()}, ${peer.effort}, overrides the turn's thinking level` : '', needsStop ? `${chooseStopText(mode)} in the full view` : '', fileNote].filter(Boolean).join('\n')}
        className={`flex min-w-0 items-center gap-0.5 rounded px-1 py-0.5 text-[13px] hover:bg-background/60 ${which === 'model' ? 'bg-background/60 text-foreground' : ''} ${
          peer.model ? 'text-foreground' : 'text-muted-foreground'
        }`}
      >
        {/* It needs a choice, or can't see one of the draft's files: the title says which. */}
        {(needsStop || (fileNote && !verbose)) && <AlertTriangle size={12} aria-label="needs a look" className="mr-0.5 shrink-0" />}
        <span className="max-w-[16rem] truncate">{modelText}</span>
        {/* A seat whose own effort overrides the turn's thinking level: marked, so a discrepant panel is visible. */}
        {own && <span aria-label="own effort" className="rounded border border-foreground/50 px-0.5 text-[9px] leading-none text-foreground">own</span>}
        <ChevronDown size={13} className="shrink-0 text-muted-foreground" />
      </button>
      {verbose && (
        // The full view: everything the compact chip leaves out, each as before (the time estimate in words).
        <>
      {bridge && (
        <span className="font-mono text-[10px] text-muted-foreground" title={bridgeDetails}>
          {program ? programTimeText(siteOf(peer.root)) : BRIDGE_TIME}
        </span>
      )}
      {program && peer.role === 'council' && permissions.length > 0 && (
        // §14.11b the program's own permission levels, least to most; first what it runs at when none is chosen.
        <label className="flex items-center gap-0.5 font-mono text-[10px] text-muted-foreground" title="what the program may do on this seat's turns, at its own levels (least to most); the default unless chosen">
          <span>Permissions</span>
          <select
            aria-label="Permissions"
            value={peer.permissions && permissions.includes(peer.permissions) ? peer.permissions : ''}
            onChange={(e) => deps.setPermissions?.(peer.id, e.target.value || undefined)}
            className={`rounded border bg-transparent px-0.5 py-px text-[10px] ${peer.permissions ? 'border-foreground/30 text-muted-foreground' : 'border-border'}`}
          >
            <option value="">{defaultPermissionsLabel(peer.root)}</option>
            {permissions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
      {thinks && (
        // What the turn's thinking level becomes for this seat, as the server decides it.
        <span role="note" className={`font-mono text-[10px] ${own || needsStop ? 'text-foreground' : 'text-muted-foreground'}`}>
          {thinks.text}
        </span>
      )}
      {bridge && efforts.length > 0 && (
        // Advanced: this seat's own effort, overriding the turn's thinking level (a ladder's stop is chosen here too).
        <label
          className="flex items-center gap-0.5 font-mono text-[10px] text-muted-foreground"
          title={ladder ? `${effortName}: each stop names a model and an effort; the turn's thinking level does not set it, so this seat needs one` : `this seat's own ${effortName.toLowerCase()}, overriding the turn's thinking level for this seat only`}
        >
          <span>{ladder ? effortName : `own ${effortName.toLowerCase()}`}</span>
          <select
            aria-label={ladder ? effortName : `own ${effortName.toLowerCase()}, overriding the turn's thinking level`}
            value={peer.effort && efforts.includes(peer.effort) ? peer.effort : ''}
            onChange={(e) => deps.setEffort?.(peer.id, e.target.value || undefined)}
            className={`rounded border bg-transparent px-0.5 py-px text-[10px] ${own || needsStop ? 'border-foreground/50 text-foreground' : 'border-border'}`}
          >
            <option value="" disabled={ladder}>
              {ladder ? chooseStopText(mode) : "the turn's level"}
            </option>
            {efforts.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      )}
      {tools.length > 0 && (
        <button
          ref={toolsRef}
          type="button"
          onClick={() => onOpen(which === 'tools' ? null : 'tools')}
          title={`the ${program ? 'program' : 'site'}'s tools for this seat's answer: ${tools.map((t) => `${toolShown(t.label)}${t.why ? ` (${t.why})` : ''}`).join(', ')}`}
          className={`flex items-center gap-0.5 rounded border px-1 font-mono text-[10px] ${peer.tools?.length ? 'border-foreground/30 text-muted-foreground' : 'border-border text-muted-foreground'} hover:bg-background/60 ${which === 'tools' ? 'bg-background/60' : ''}`}
        >
          {toolsText(peer.tools)}
          <ChevronDown size={11} />
        </button>
      )}
      {acting && (
        // §14.7d: read only. The answer runs as a new chat at the site starts; the line says whether it may act on this turn, the title says how.
        <span
          role="note"
          aria-label={acting.text}
          title={[acting.text, ACTING_HOW, ...ownerAnswersHow()].join('\n')}
          className={`rounded border px-1 font-mono text-[10px] ${acting.acts && acting.on.length ? 'border-foreground/50 text-foreground' : 'border-dashed border-border text-muted-foreground'}`}
        >
          {acting.text}
        </span>
      )}
      {bridge && makesText(mode) && (
        <span className="font-mono text-[10px] text-muted-foreground" title={`${makesText(mode)}: this mode makes it when asked, with no tool switched on; the files come back with its answer`}>
          {makesText(mode)}
        </span>
      )}
      {noPictures && (
        <span className="rounded border border-dashed border-foreground/50 px-1 font-mono text-[10px] text-foreground" title={`${NO_PICTURES}: the site does not let them out; the answer's text still counts`}>
          {NO_PICTURES}
        </span>
      )}
      {generator && judgeLine && (
        <span role="note" className={`font-mono text-[10px] ${peer.judge && !/shares a lab/.test(judgeLine) ? 'text-muted-foreground' : 'text-foreground'}`}>
          {judgeLine}
        </span>
      )}
      {category ? (
        <span className="font-mono text-[10px] text-muted-foreground" title="a media model: it answers and is ranked, but does not grade">
          {CATEGORY_LABEL[category]}
        </span>
      ) : media.length > 0 && (
        <span className="font-mono text-[10px] text-muted-foreground" title={`this model outputs ${media.join(' and ')}`}>
          {media.join('+')} out
        </span>
      )}
      {textOnly && (
        <span className="font-mono text-[10px] text-muted-foreground" title="this harness returns text only for now: files it makes are not captured yet">
          text only
        </span>
      )}
      {unseen && (
        <span className="font-mono text-[10px] text-foreground" title={`${unseen}\nthis seat still answers, told the file is there by a line naming it${/not judge/.test(unseen) ? '; another seat sees every file, so this one does not grade' : ''}${/write/.test(unseen) ? ' and does not write the synthesis' : ''}`}>
          {unseen}
        </span>
      )}
      {pages && (
        <span className="font-mono text-[10px] text-muted-foreground" title={`${pages}: its model takes images but not files, so it is sent a PDF's pages as images, at most 8`}>
          {pages}
        </span>
      )}
        </>
      )}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`remove ${modelText}`} className={CARET}>
          <X size={12} />
        </button>
      )}
      {which === 'harness' && leftRef.current && (
        <HarnessPicker anchor={leftRef.current} peer={peer} evaluation={evaluation} deps={deps} onClose={() => onOpen(null)} />
      )}
      {which === 'tools' && toolsRef.current && (
        <ToolsPicker anchor={toolsRef.current} peer={peer} deps={deps} onClose={() => onOpen(null)} />
      )}
      {which === 'model' && rightRef.current && (
        <ModelPicker anchor={rightRef.current} peer={peer} deps={deps} onClose={() => onOpen(null)} />
      )}
    </div>
  )
}
