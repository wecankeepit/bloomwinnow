import { useEffect, useState } from 'react'
import { Hourglass, Plus } from 'lucide-react'
import { ANON_HISTORY, HISTORY_NOT_READY, markOf, titleOf, whenText } from '../council/history'
import type { History } from '../hooks/useHistory'

/** Re-render every 30 s so "12 min ago" keeps up. */
function useMinuteTick() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/**
 * The left panel's history: a new-conversation action, then the account's conversations newest
 * first, each with its title, when, and a mark while its latest turn runs or is parked. Opening
 * one sets the address (#c=<cid>), so a reload comes back to it.
 */
export function HistoryPanel({
  history,
  current,
  onOpen,
  onNew,
  anonymous,
  disabled,
}: {
  history: History
  current?: string
  onOpen: (cid: string) => void
  onNew: () => void
  anonymous: boolean
  /** Dev fixtures replace the conversation: no history then. */
  disabled?: boolean
}) {
  const now = useMinuteTick()
  const { rows, status, hasMore, more, loaded, error } = history
  return (
    <nav aria-label="conversations" data-private className="flex flex-col gap-1 text-sm">
      <button
        type="button"
        onClick={onNew}
        disabled={!current}
        className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-left text-xs hover:bg-muted disabled:opacity-50"
        title={current ? 'start a new conversation' : 'this is a new conversation'}
      >
        <Plus size={13} /> new conversation
      </button>
      {disabled ? (
        <div className="px-1 text-xs text-muted-foreground">history is off while a fixture is shown</div>
      ) : (
        <>
          <div data-story="history" className="mt-2 px-1 text-[11px] tracking-wide text-muted-foreground uppercase">history</div>
          {error && (
            <div className={`px-1 text-xs ${error === HISTORY_NOT_READY ? 'text-muted-foreground' : 'text-foreground'}`}>
              {error === HISTORY_NOT_READY ? error : `could not load the history: ${error}`}
            </div>
          )}
          {loaded && !error && rows.length === 0 && <div className="px-1 text-xs text-muted-foreground">no conversations yet</div>}
          <ul className="flex flex-col">
            {rows.map((r) => {
              const mark = markOf(status[r.id])
              const open = r.id === current
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(r.id)}
                    aria-current={open ? 'page' : undefined}
                    className={`flex w-full min-w-0 flex-col rounded-md px-2 py-1 text-left hover:bg-muted ${open ? 'bg-muted' : ''}`}
                    title={titleOf(r)}
                  >
                    <span className="truncate">{titleOf(r)}</span>
                    <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                      {whenText(r.updatedAt, now)}
                      {mark === 'parked' && (
                        <span className="flex items-center gap-0.5 text-muted-foreground" title="its latest turn is parked, waiting on the bridge">
                          · <Hourglass size={10} /> parked
                        </span>
                      )}
                      {mark === 'running' && (
                        <span className="text-muted-foreground" title="its latest turn is still running">
                          · running
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {hasMore && (
            <button type="button" onClick={more} className="self-start rounded-md px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
              more
            </button>
          )}
          {anonymous && <div className="mt-1 px-1 text-[11px] text-muted-foreground">{ANON_HISTORY}</div>}
        </>
      )}
    </nav>
  )
}
