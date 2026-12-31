import { BloomwinnowLogo } from './BloomwinnowLogo'

/** The motto, "better than any lone AI agent", in Special Elite, followed by the logo. */
export function Tagline() {
  return (
    <h1 data-story="motto" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 px-4 text-center font-typewriter text-2xl font-bold leading-tight sm:text-4xl">
      <span className="text-balance">better than any lone AI agent:</span>
      <BloomwinnowLogo size="large" />
    </h1>
  )
}
