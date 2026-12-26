import { RotateCw } from 'lucide-react'
import { STALE_APP } from '../council/stale'

/** Shown where a lazy import failed after a deploy: one line and a reload control; never reloads by itself. */
export function ReloadButton() {
  return (
    <button type="button" onClick={() => window.location.reload()} className="ml-1 inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline">
      <RotateCw size={11} /> reload
    </button>
  )
}

export const StaleLine = () => (
  <span className="inline-flex flex-wrap items-center gap-1">
    {STALE_APP}
    <ReloadButton />
  </span>
)
