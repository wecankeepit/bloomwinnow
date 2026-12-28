/** Apart from lib.mjs, so that an adapter also runs in a browser, where there is no node:crypto (src/harness). */
export const clip = (s, max = 16_000) => (typeof s === 'string' && s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} characters]` : s ?? '')
