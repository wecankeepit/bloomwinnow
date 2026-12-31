/** `2026-12` (UTC): the month a limit counts in. */
export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7)
