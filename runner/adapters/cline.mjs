import { clip } from '../clip.mjs'

/** The switch cline reads before updating itself; set on every cline process we start. */
export const NO_AUTO_UPDATE = { CLINE_NO_AUTO_UPDATE: '1' }

export default {
  id: 'cline',
  name: 'Cline',
  cli: 'cline',
  version: '3.0.74',
  versionCmd: ['env', 'CLINE_NO_AUTO_UPDATE=1', 'cline', '--version'],
  wires: ['chat'],
  system: false,
  prepare(ctx) {
    const script = [
      // auth's stdout is dropped; its stderr is kept for the failure line, the run token taken
      // out and clipped to the last 400 characters (the server also redacts the token).
      'err=$(cline auth -p openai-compatible -k "$BW_KEY" -b "$BW_BASE" -m "$BW_MODEL" </dev/null 2>&1 >/dev/null); rc=$?',
      'if [ $rc -ne 0 ]; then err=${err//"$BW_KEY"/rk-…}; printf "cline auth failed (exit %s): %s\\n" "$rc" "$(printf %s "$err" | tr "\\n" " " | tail -c 400)" >&2; exit 3; fi',
      // cline 3.0.74 refuses piped stdin in --json mode, so the prompt is read here and
      // passed as an argument; /proc is mounted hidepid=2, so other uids cannot read it.
      'exec cline --json --yolo -P openai-compatible -m "$BW_MODEL" -c "$BW_CWD" -t "$BW_SECONDS" "$(cat)"',
    ].join('\n')
    return {
      cmd: 'bash',
      args: ['-c', script],
      env: { ...NO_AUTO_UPDATE, BW_KEY: ctx.token, BW_BASE: ctx.openaiBase, BW_MODEL: ctx.model, BW_CWD: ctx.cwd, BW_SECONDS: String(Math.max(30, ctx.seconds - 10)) },
      stdin: ctx.prompt,
    }
  },
  parser: () => parser(),
}

/**
 * cline --json: `agent_event` lines. Reasoning and text stream as content_start pieces and
 * close with a content_end holding the whole block; tools open with content_start (input)
 * and close with content_end (output). A headless run ends by calling submit_and_exit,
 * whose `summary` is the answer; `run_result` closes the run.
 */
const toolOutput = (o) =>
  typeof o === 'string'
    ? o
    : Array.isArray(o)
      ? o.map((r) => (typeof r === 'string' ? r : [r?.query ? `$ ${r.query}` : '', r?.result ?? r?.error ?? r?.content ?? (r?.query ? '' : JSON.stringify(r))].filter(Boolean).join('\n'))).join('\n\n')
      : JSON.stringify(o ?? '')

export function parser() {
  let answered = false
  let text = ''
  const submit = new Map()
  return {
    line(o) {
      if (!o || typeof o !== 'object') return []
      if (o.type === 'error') return [{ type: 'error', text: `cline: ${o.message ?? 'error'}` }]
      if (o.type === 'run_result') {
        if (o.finishReason && o.finishReason !== 'completed') return [{ type: 'error', text: `cline: ${o.finishReason}${o.text ? `: ${String(o.text).slice(0, 400)}` : ''}` }]
        if (!answered && typeof o.text === 'string' && o.text.trim()) {
          answered = true
          return [{ type: 'message', text: o.text.replace(/^Submission recorded \(verified\): /, '') }]
        }
        return []
      }
      if (o.type !== 'agent_event' || !o.event) return []
      const e = o.event
      switch (e.type) {
        case 'content_start':
          if (e.contentType === 'text') text += e.text ?? ''
          if (e.contentType !== 'tool') return []
          if (e.toolName === 'submit_and_exit') {
            // The answer counts only once cline accepts it (content_end without an error).
            submit.set(e.toolCallId, e.input?.summary)
            return []
          }
          return [{ type: 'call', name: e.toolName, id: e.toolCallId, args: JSON.stringify(e.input ?? {}) }]
        case 'content_end':
          if (e.contentType === 'reasoning') return [{ type: 'reasoning', text: e.reasoning ?? '' }]
          if (e.contentType === 'text') {
            const t = typeof e.text === 'string' ? e.text : text
            text = ''
            if (!t.trim()) return []
            answered = true
            return [{ type: 'message', text: t }]
          }
          if (e.contentType === 'tool' && e.toolName === 'submit_and_exit') {
            const summary = submit.get(e.toolCallId)
            const accepted = !e.error && (typeof e.output !== 'string' || /^Submission recorded/.test(e.output))
            if (!accepted || typeof summary !== 'string' || !summary.trim()) return []
            answered = true
            return [{ type: 'message', text: summary }]
          }
          if (e.contentType === 'tool') return [{ type: 'output', id: e.toolCallId, text: clip(`${e.error ? '[error] ' : ''}${toolOutput(e.output ?? e.error)}`) }]
          return []
        case 'error':
          return [{ type: e.recoverable === false ? 'error' : 'status', text: `cline: ${e.error?.message ?? 'error'}` }]
        default:
          return []
      }
    },
  }
}
