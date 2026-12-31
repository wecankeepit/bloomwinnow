/**
 * §15.17 the MCP server's pure parts: its switch, paths and times, the JSON-RPC shapes, the three
 * tools (their descriptions for an agent reader and their input schemas), each tool's arguments
 * read into a POST /v1/runs body, and a run view (apiview.ts runView) made into a tool result. No
 * Firebase here and no import of api.ts (which imports these constants at load); mcp.ts serves it.
 */
import { MAX_WAIT_S, REQUEST_DEADLINE_MS } from './apiview.js'
import { PAYMENTS_PROFILE } from './payg.js'
import { schemeEverywhereOn } from './ownerplans.js'
import { spareFirstOn } from './spareorder.js'
import { DEFAULT_SUBS, SURFACES, type Surface } from './subfallback.js'
import { PRIORITY_LINE, SUBS, WEB_SUBS, priorityOk, type Sub } from './subseats.js'
import { CHANNELS, DEFAULT_CHANNEL, DEFAULT_PANEL, frontAskOf, seatLines, simpleView, type FrontAsk } from './simpleask.js'
import { keptLines, type KeptEntry } from './keptreport.js'
import { FRONT_FIELDS, KEEP_NOTE, PRIVACIES, URGENCIES } from './frontdoor.js'
import { IMAGES_MAX } from './askimages.js'
import { AUDIO_MIMES, AUDIO_PART_MAX_S, AUDIO_WHY_MAX } from './audio.js'
import { VIDEO_AVOID_PLANS } from './video.js'

export const API_MCP = true

/** Protocol versions this server speaks, newest first; `initialize` echoes the client's when listed, else offers the newest. */
export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const
export const MCP_SERVER_INFO = { name: 'bloomwinnow', version: '1.0.0' } as const

/** Through Hosting's rewrite (https://your-project-id.web.app/mcp): every answer by 50 s, holds at most 45 s (§15.3). */
export const MCP_PATH = '/mcp'
/** At the function's own URL only (Hosting rewrites no path under /direct, §15.12): holds up to MCP_DIRECT_MAX_WAIT_S. */
export const MCP_DIRECT_PATH = '/direct/mcp'
export const MCP_HOSTED_URL = 'https://your-project-id.web.app/mcp'
export const MCP_DIRECT_URL = 'https://us-central1-your-project-id.cloudfunctions.net/api/direct/mcp'

/** The api function's timeout while the server is off (as before §15.17) and while it is on. */
export const API_TIMEOUT_S = 90
export const MCP_TIMEOUT_S = 330
/** On /direct/mcp every answer is given within this long of the request's arrival (with the read margin, well under MCP_TIMEOUT_S). */
export const MCP_DIRECT_DEADLINE_MS = 300_000
/** On /direct/mcp a tool may wait this long for a run (shortened to fit the deadline). */
export const MCP_DIRECT_MAX_WAIT_S = 290
/** What a tool that starts a run waits when the caller names no wait_seconds. */
export const MCP_DEFAULT_WAIT_S = 240
export const MCP_DEFAULT_PRIORITY = 3

export type McpBase = 'hosted' | 'direct'

/** Which MCP path a raw request path (no query) is, or undefined when it is not one. Exact: no other spelling is read as one. */
export function mcpBaseOf(rawPath: string): McpBase | undefined {
  if (rawPath === MCP_PATH || rawPath === `${MCP_PATH}/`) return 'hosted'
  if (rawPath === MCP_DIRECT_PATH || rawPath === `${MCP_DIRECT_PATH}/`) return 'direct'
  return undefined
}

/** The longest hold, and the deadline, on each base. */
export const holdCapOf = (b: McpBase): number => (b === 'direct' ? MCP_DIRECT_MAX_WAIT_S : MAX_WAIT_S)
export const deadlineOf = (b: McpBase): number => (b === 'direct' ? MCP_DIRECT_DEADLINE_MS : REQUEST_DEADLINE_MS)

/** The line /mcp answers while the switch is off. */
export const MCP_OFF_LINE = 'the bloomwinnow MCP server is not switched on yet'
/** The line a GET (or any method but POST) answers. */
export const MCP_POST_ONLY = 'this MCP server answers POST only: stateless Streamable HTTP with JSON responses, no event stream to GET'

// ---------------------------------------------------------------- JSON-RPC

export type JsonRpcId = string | number | null
export const RPC = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, unauthenticated: -32001 } as const

export const rpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: '2.0' as const, id, result })
export const rpcError = (id: JsonRpcId, code: number, message: string) => ({ jsonrpc: '2.0' as const, id, error: { code, message } })

/** The protocol version `initialize` answers with: the client's when this server speaks it, else the newest it speaks. */
export function negotiate(asked: unknown): string {
  return typeof asked === 'string' && (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0]
}

export const MCP_INSTRUCTIONS =
  "bloomwinnow answers prompts from the owner's own AI subscriptions (ChatGPT, Hermes Agent, OpenCode Go, Gemini, Claude), driven on their own bridge, a machine that runs them. " +
  'Every run spends one of this key\'s daily runs and some of their subscription allowance, and takes minutes. ' +
  'Use ask for one answer, council when several labs should answer and grade each other, and get_run to read a run that was not finished when a tool returned. ' +
  'Never start a second run for the same question while the first is still going: read it with get_run.'

// ---------------------------------------------------------------- tools

const ORDER = DEFAULT_SUBS.join(', ')
/**
 * The order `subs: "default"` and a left-out `subs` mean, as a tool description says it. While SCHEME_EVERYWHERE is on it is the order saved on
 * onebrowser's payments page (a description cannot read the profile at list time, so the built-in one is named as what stands without it); off, as before.
 */
const ownerOrder = (): string => (spareFirstOn() ? `the plans on onebrowser's payments page, the one with the most left first (built-in: ${ORDER})` : schemeEverywhereOn() ? `the order saved on onebrowser's payments page (built-in: ${ORDER})` : `the owner's order ${ORDER}`)
const WEB_ORDER: readonly Sub[] = DEFAULT_SUBS.filter((s) => WEB_SUBS.includes(s))
const firstWeb = (): Sub => WEB_ORDER[0]!

/** §15.19 the front door's fields on `ask` (only while FRONT_DOOR is on; any of them makes the call a simple ask). */
const frontSchema = {
  first: { type: 'string', enum: ['openai', 'hermes', 'opencode', 'google', 'claude', 'nous', 'anthropic'], description: "The simple ask: the plan to start from; the rest follow in the owner's order. Refused, never replaced, when that plan cannot take a seat now." },
  requestId: { type: 'string', pattern: '^[A-Za-z0-9._:-]{1,128}$', description: 'Your id for this ask: the same requestId with the same key within 24 h returns the same run and starts nothing.' },
  kind: { type: 'string', enum: ['text'], description: 'Only text is built.' },
  outputSchema: { type: 'object', description: 'A JSON Schema the answer should match: the model is asked for JSON only, and the result says schemaOk (checked: type, properties, required, items, enum). No automatic retry.' },
  urgency: { type: 'string', enum: [...URGENCIES], description: 'interactive (default): refused at once when every plan is out for a while. batch: held and started at the reset or in spare allowance; you get held: true and ask_id.' },
  privacy: { type: 'string', enum: [...PRIVACIES], description: 'may_train (default) or no_train (only surfaces whose catalog says they do not train on what they are sent).' },
} as const

/** §15.28 A `tools` on `ask`, listed only while ASK_NO_TOOLS is on. */
const noToolsSchema = {
  tools: { type: 'string', enum: ['none'], description: 'The simple ask: "none" runs the ask with the program\'s tools off (no web; Codex keeps a shell that can only read), on Codex, Claude Code or OpenCode; a plan that cannot is passed over, and `first` naming one is refused. For a step that needs no tools, such as sorting text you give it. Not with images or channel web. Leave it out for the program\'s own tools, which most questions do better with.' },
} as const

/** §15.28 B `keep` on `ask`, listed only while ASK_KEEP is on. */
const keepSchema = {
  keep: { type: 'boolean', description: `The simple ask: false deletes bloomwinnow's own storage of the run (the conversation, its turns, events and files, its bridge requests) an hour after it finishes, or at once on DELETE /v1/ask/{cid}/{tid}; read the answer before then. ${KEEP_NOTE} Text asks only (not with images); no follow-up turn takes a conversation asked this way. Leave it out (or true) to keep the run as usual.` },
} as const

/** §15.19 D stills: `images` on `ask`, listed only while ASK_IMAGES is on. */
const imagesSchema = {
  images: {
    type: 'array',
    minItems: 1,
    maxItems: IMAGES_MAX,
    items: { type: 'object', properties: { url: { type: 'string', description: 'An https link to a Google Cloud Storage object (storage.googleapis.com, firebasestorage.googleapis.com or *.storage.googleapis.com) that stays valid for an hour or more.' }, mime: { type: 'string', enum: ['image/jpeg', 'image/png', 'image/webp'] } }, required: ['url'], additionalProperties: false },
    description: `The simple ask: 1 to ${IMAGES_MAX} images, in the order they should be read, each at most 10 MB (60 MB in all), JPEG, PNG or WebP by the file's own bytes. Every image goes to the plan, or none does: a plan that takes fewer is never used, and when no plan takes them all the ask is refused. Not with urgency batch. On the web sites the stills stay in the owner's chat history.`,
  },
} as const

/** §15.20 video asks on `ask`, listed only while ASK_VIDEO (and the front door) is on. `kind` then also takes video. */
const videoSchema = {
  kind: { type: 'string', enum: ['text', 'video'], description: 'text (default) or video: a direct, PAID call to Google Gemini on your own Google key (not the owner\'s subscriptions). A video ask takes only prompt, kind, video, spend, outputSchema, maxOutputTokens, requestId, measure and wait_seconds.' },
  video: { type: 'object', properties: { url: { type: 'string', description: 'A public YouTube link, or an https link to a video file on Google Cloud Storage.' }, start: { type: 'number', description: 'Seconds.' }, end: { type: 'number', description: 'Seconds.' }, fps: { type: 'number', minimum: 0.1, maximum: 24 }, resolution: { type: 'string', enum: ['low', 'medium', 'high'] }, processing: { type: 'string', enum: ['static', 'agentic'] }, model: { type: 'string', description: 'A priced Gemini model id (default gemini-3.8-flash).' } }, required: ['url'], additionalProperties: false, description: 'kind video: the video and how to read it.' },
  spend: { type: 'object', properties: { capUsd: { type: 'number', exclusiveMinimum: 0, maximum: 15 } }, required: ['capUsd'], additionalProperties: false, description: 'kind video: the most this call may cost, in dollars (at most 15). Required for a real video ask. The call is refused before it is sent when its budget is over this: the estimate, or 3 times the estimate for processing agentic (measure shows budgetUsd).' },
  measure: { type: 'boolean', description: 'kind video: true counts the input tokens only (free, answered in this call) and returns { tokens, estimatedCostUsd }; nothing is asked of the model. YouTube links only.' },
  maxOutputTokens: { type: 'integer', minimum: 1, maximum: 65536, description: 'kind video: output limit (default 16384); also the output allowance in the cost estimate.' },
} as const

/**
 * §15.20 VIDEO_SUB on: what the video ask takes beyond the paid call's. `accept` names the ways a subscription seat is given the
 * video (the file, contact sheets of frames, or both: the default); `video.transcript` is what was said, for a seat that cannot hear the sound (frames, and a file site that does not hear).
 */
const videoSubSchema = {
  accept: { type: 'array', items: { type: 'string', enum: ['file', 'frames'] }, minItems: 1, maxItems: 2, uniqueItems: true, description: 'kind video with channel web: the ways a subscription seat is given the video, tried in this order: file (the video file, to a site that watches files) then frames (contact sheets of its frames, as images, to any seat that takes images). Default both.' },
  avoid: { type: 'array', items: { type: 'string', enum: [...VIDEO_AVOID_PLANS] }, minItems: 1, maxItems: VIDEO_AVOID_PLANS.length, uniqueItems: true, description: "kind video with channel web: the plans whose subscription seats are left out of both ways, by the owner's plan names (google: antigravity and gemini.google.com; openai: codex and chatgpt.com; opencode; claude: claude-code and claude.ai; hermes). Each seat left out is named in passedOver. google cannot be avoided on a list that ends in api (the paid call is Google's). Use it to try each plan's seats on purpose." },
} as const
/** §15.20 paidOption: `retryOf` on a video ask (channel api alone); the audio ask has its own `retryOf`, so the one property says both. */
const retryOfSchema = (audio: boolean) => ({
  type: 'string',
  description: `kind video with channel api alone: the video_id of an earlier video ask of yours that ended on a subscription with no answer and carries a paidOption. Sending this ask is what takes the paid route; nothing is paid before it. Send the paidOption.ask body as it is.${audio ? ' kind audio: the audio_id of an ask whose answer you rejected. The new ask starts at the seat AFTER the one that answered; send why too.' : ''}`,
})
const transcriptSchema = {
  type: 'array',
  minItems: 1,
  maxItems: 20000,
  items: { type: 'object', properties: { start: { type: 'number', minimum: 0 }, end: { type: 'number', minimum: 0 }, text: { type: 'string', maxLength: 2000 } }, required: ['start', 'end', 'text'], additionalProperties: false },
  description: 'What was said, in seconds of the ORIGINAL video (at most 200 KB as JSON). A seat that cannot hear the sound is given it (always on the frames way; on the file way only a site whose catalog says it does not hear); there is no speech model. The part inside the window goes in the prompt with its times.',
} as const

/**
 * `channel` is ONE property with two uses, so its schema covers both (a client that validates the schema must still be able to send
 * `channel: "cli"` on an ordinary text ask): the simple ask's words (cli, web), and, while video asks are listed, api, and, while
 * VIDEO_SUB is on, the video list form ["web","api"] too. The description says which applies to what.
 */
export function channelSchema(o: { video?: boolean; videoSub?: boolean; audio?: boolean }) {
  const base = channelSchemaOf(o)
  if (!o.audio) return base
  // §15.21 kind audio: cli, web or the list ["cli","web"], and api (the paid call) alone or last: ["web","api"], ["cli","api"], ["cli","web","api"].
  const list = { type: 'array', items: { type: 'string', enum: ['cli', 'web', 'api'] }, minItems: 1, maxItems: 3, uniqueItems: true }
  const note = ' For kind audio: cli (antigravity, hermes, codex), web (gemini.google.com chat, claude.ai chat) or ["cli","web"]; the owner\'s order is fixed. api is the paid call (Google Gemini on YOUR own Google key, under spend.capUsd): alone, or last of a list such as ["web","api"], where it runs only if every subscription seat of the list failed with an error (never after a seat refused the audio on content grounds).'
  const variants = 'anyOf' in base ? (base.anyOf as unknown[]) : [{ type: 'string', enum: (base as { enum: string[] }).enum }]
  return { anyOf: [...variants, list], description: `${base.description}${note}` }
}

function channelSchemaOf(o: { video?: boolean; videoSub?: boolean }) {
  const simple = `The simple ask (kind text): cli (the owner's command-line programs on their bridge; default ${DEFAULT_CHANNEL}) or web (their chat sites).`
  if (!o.video) return { type: 'string', enum: [...CHANNELS], description: simple }
  if (!o.videoSub) return { type: 'string', enum: [...CHANNELS, 'api'], description: `${simple} For kind video: how it is answered; only api (a direct PAID call to Google on your own key) is built, so a video ask says api or leaves channel out (web and cli on a subscription come later). Each run records its channel for comparison.` }
  return {
    anyOf: [
      { type: 'string', enum: [...CHANNELS, 'api'] },
      { type: 'array', items: { type: 'string', enum: ['api', 'web'] }, minItems: 1, maxItems: 2 },
    ],
    description: `${simple} For kind video: api is a direct PAID call to Google on your own key (needs spend.capUsd); web is their subscriptions (the owner's own account only: program surfaces first, then chat sites; a video FILE link on Google Cloud Storage, no YouTube link yet, at no cost per ask); cli is only the program surfaces. A list is tried in order, e.g. ["web","api"]: the paid call only if the subscription seat cannot take it, and api may come only last. The list form is for kind video only.`,
  }
}

/** §15.21 the audio ask on `ask`, listed only while ASK_AUDIO (and the front door) is on. */
const audioSchema = {
  audio: { type: 'object', properties: { url: { type: 'string', description: 'An https link to ONE part of audio on Google Cloud Storage (storage.googleapis.com, firebasestorage.googleapis.com or *.storage.googleapis.com), signed, valid for at least an hour.' }, start: { type: 'number', minimum: 0, description: "Where this part begins in the original recording, in seconds (default 0); the answer's times are absolute (this is added)." }, mime: { type: 'string', enum: [...AUDIO_MIMES], description: 'The file type, when the link does not say (MP3, M4A or WAV only).' }, model: { type: 'string', description: 'The paid call only (api in channel): a Gemini model priced for audio. Default: the cheapest the owner\'s table prices for audio.' } }, required: ['url'], additionalProperties: false, description: `kind audio: one part, at most ${AUDIO_PART_MAX_S / 60} minutes.` },
  retryOf: { type: 'string', description: 'kind audio: the audio_id of an ask whose answer you rejected. The new ask starts at the seat AFTER the one that answered; send why too.' },
  why: { type: 'string', maxLength: AUDIO_WHY_MAX, description: 'kind audio: with retryOf, why the first answer was not accepted, in your words (recorded on the first ask as that seat\'s error).' },
} as const
/** §15.21 the paid leg's fields when no video ask is listed to carry them (a video ask lists the same three). */
const audioPaidSchema = {
  spend: { type: 'object', properties: { capUsd: { type: 'number', exclusiveMinimum: 0, maximum: 15 } }, required: ['capUsd'], additionalProperties: false, description: 'kind audio with api in channel: the most the paid call may cost, in dollars (at most 15). Required for a real ask with api; refused before anything is sent when the call\'s estimate is over it.' },
  measure: { type: 'boolean', description: 'kind audio with api in channel: true counts the part\'s tokens (free, answered in this call) and returns { tokens, estimatedCostUsd, budgetUsd, price }; nothing is asked of the model and no job is made.' },
  maxOutputTokens: { type: 'integer', minimum: 1, maximum: 65536, description: 'kind audio with api: the paid call\'s output limit (default 16384); also the output allowance in the cost estimate.' },
} as const
/** §15.25 a video made by a tool: need.out video with a maker, shape, prompt, spend and requestId (nothing is started without all of them; a video is never held, read it with get_run make_id). */
const makeSchema = {
  maker: { type: 'string', description: 'need.out video only: who makes it, named, never picked for you: openrouter/<model>, fal/<endpoint> or heygen/video-agent. A maker or setting not offered is refused with what is.' },
  shape: { type: 'object', description: 'need.out video only: what to make: seconds, aspect (such as 16:9), resolution (such as 720p) and sound (true or false). Checked against the maker\'s own settings; the price rests on it.', properties: { seconds: { type: 'number' }, aspect: { type: 'string' }, resolution: { type: 'string' }, sound: { type: 'boolean' } }, additionalProperties: false },
}

/** §15.22 the general ask: `need` and its own `spend` (which replaces the video and audio ones; an ask with `need` takes no kind, channel, panel, level or accept). */
const generalSchema = {
  need: {
    type: 'object',
    description:
      'The general ask: say what you need, not where to get it (do not send kind, channel, panel, level or accept beside it). level 1 to 5 (or fast, standard, best): how strong; in: text, image, video, audio (must match what you attach: images, video or audio); out: text (default), json (needs outputSchema) or transcript (audio, or speech in a video); crowd: off (default) or synthesize (several of the owner\'s plans answer, grade each other, and one synthesizes); time: { precisionS, frameExact: required | preferred } for video. The answer has one shape: status done, refused (a content refusal only) or failed (with a reason), answeredBy, costUsd, costComplete, overCap.',
    properties: {
      level: { description: '1 to 5, or fast (1), standard (3), best (5). Left out: each harness\'s own default.' },
      in: { type: 'array', items: { type: 'string', enum: ['text', 'image', 'video', 'audio'] }, uniqueItems: true },
      out: { type: 'string', enum: ['text', 'json', 'transcript'] },
      crowd: { type: 'string', enum: ['off', 'synthesize'] },
      time: { type: 'object', properties: { precisionS: { type: 'number', exclusiveMinimum: 0 }, frameExact: { type: 'string', enum: ['required', 'preferred'] } }, additionalProperties: false },
    },
    additionalProperties: false,
  },
  spend: {
    type: 'object',
    description: 'With need: what may be spent. allowPaid (default false: their subscriptions only) true needs capUsd, the most you accept paying; paidOnly true (video and audio) skips every subscription and goes straight to the paid call, and needs allowPaid and capUsd; measure true answers the walk and its prices and starts nothing.',
    properties: { allowPaid: { type: 'boolean' }, capUsd: { type: 'number', exclusiveMinimum: 0 }, measure: { type: 'boolean' }, paidOnly: { type: 'boolean' } },
    additionalProperties: false,
  },
}

const audioKind = (o: { video?: boolean }) => ({ type: 'string', enum: ['text', ...(o.video ? ['video'] : []), 'audio'], description: `text (default)${o.video ? ', video (a direct PAID call to Google Gemini on your own Google key)' : ''} or audio: a verbatim transcript of ONE part of audio (at most ${AUDIO_PART_MAX_S / 60} minutes) by the owner's seats in their fixed order (antigravity, hermes, codex, then gemini chat, claude.ai chat), at no cost per ask; with api in channel, last, a paid call to Google Gemini on your own key follows if every seat failed (spend.capUsd is then required; measure: true prices it first). An audio ask takes only kind, audio, channel, prompt (an optional note, such as the language; send a short one), requestId, retryOf, why, urgency, spend, measure, maxOutputTokens and wait_seconds.` })

const waitSchema = (base: McpBase, dflt: number) => ({
  type: 'number',
  minimum: 0,
  maximum: holdCapOf(base),
  description: `How long to wait for the run to finish, in seconds (default ${Math.min(dflt, holdCapOf(base))}, at most ${holdCapOf(base)} here${base === 'hosted' ? `; ${MCP_DIRECT_URL} waits up to ${MCP_DIRECT_MAX_WAIT_S}` : ''}). If it is not finished by then you get run_id; call get_run with it later.`,
})

/** The tools as tools/list gives them; the descriptions say what each costs and how long it takes. */
export function toolList(o: { fallback: boolean; base: McpBase; front?: boolean; images?: boolean; video?: boolean; videoSub?: boolean; audio?: boolean; general?: boolean; make?: boolean; noTools?: boolean; keep?: boolean }) {
  const fallbackLine = o.fallback
    ? `subs: leave it out (or send "default") for ${ownerOrder()} (nous is Hermes Agent, opencode is OpenCode Go); or list the providers to try, in order. If one plan's allowance is used up, the next is tried, never anything off their subscriptions. surface: program (command-line programs on your bridge), web (chat sites) or either (default; a provider's program first).`
    : `Fallback across subscriptions is switched off now: subs names one of ${WEB_ORDER.join(', ')} (a web chat site), and leaving it out means ${firstWeb()}, the first web subscription in the owner's order ${ORDER}. surface may be web or either.`
  return [
    {
      name: 'ask',
      title: "Ask the owner's subscriptions",
      description:
        "Get one answer to a prompt from the owner's own AI subscriptions through bloomwinnow. " +
        "Cost: one of this API key's daily runs (40 a day unless the owner changed it) and some of the owner's subscription allowance. " +
        'It is slow: a web chat takes about 3 to 5 minutes, and their bridge answers web requests one at a time, so a run may wait in line. ' +
        `It waits up to wait_seconds and returns the answer, which subscription answered (sub) and run_id; if the run is not finished by then it returns run_id and its status: call get_run later, never ask again for the same prompt (that starts and spends a second run). ` +
        `Claude (anthropic) is last in the default order on purpose, to keep the owner's Claude allowance for their coding: put it first only when you need Claude. ` +
        fallbackLine +
        ` priority 1 to 5 picks the model at each site from the owner's own levels table (1 lightest, 5 strongest; default ${MCP_DEFAULT_PRIORITY}). thinking 1 to 5 is how hard the model thinks (default: each site's own). ` +
        `Or the simple ask, by panel, level and channel (any of them given; not with subs, surface, priority or thinking): panel is how many of the owner's plans answer, each a different subscription (default ${DEFAULT_PANEL}; more than one grade each other and the best writes a synthesis); level 1 to 5 is the owner's levels table, and left out each harness runs at its own default model and effort; channel is cli (their command-line programs, the default) or web (their chat sites), and a fallback never leaves it. ` +
        'Use it for an answer worth the owner\'s allowance (a second opinion, research, a hard question), not for what you can answer yourself.',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The question or task, as you would type it into a chat. It is sent as given.' },
          subs: { type: 'array', items: { type: 'string', enum: [...DEFAULT_SUBS] }, uniqueItems: true, minItems: 1, description: o.fallback ? `Providers to try, in order. Leave out for ${schemeEverywhereOn() ? ownerOrder() : `the owner's order: ${ORDER}`}.` : `One provider: ${WEB_ORDER.join(', ')} (fallback is switched off). Leave out for ${firstWeb()}.` },
          surface: { type: 'string', enum: [...SURFACES], description: 'program, web or either (default either).' },
          priority: { type: 'integer', minimum: 1, maximum: 5, description: `Which model, by the owner's levels table: 1 lightest to 5 strongest (default ${MCP_DEFAULT_PRIORITY}).` },
          thinking: { type: 'integer', minimum: 1, maximum: 5, description: "How hard the model thinks, 1 to 5 (default: each site's own)." },
          panel: { type: 'integer', minimum: 1, description: `The simple ask: how many of the owner's plans on the channel answer, each a different subscription (default ${DEFAULT_PANEL}). More than one grade each other and the best writes a synthesis.` },
          level: { type: 'integer', minimum: 1, maximum: 5, description: "The simple ask: the owner's levels table, 1 lightest to 5 strongest. Leave it out for each harness's own default model and effort." },
          channel: channelSchema({ video: !!(o.front && o.video), videoSub: !!o.videoSub, audio: !!(o.front && o.audio) }),
          ...(o.front ? frontSchema : {}),
          ...(o.front && o.images ? imagesSchema : {}),
          ...(o.front && o.noTools ? noToolsSchema : {}),
          ...(o.front && o.keep ? keepSchema : {}),
          ...(o.front && o.video ? videoSchema : {}),
          ...(o.front && o.audio ? { kind: audioKind({ video: !!o.video }), ...audioSchema, ...(o.video ? {} : audioPaidSchema) } : {}),
          ...(o.front && o.video && o.videoSub ? { video: { ...videoSchema.video, properties: { ...videoSchema.video.properties, transcript: transcriptSchema } }, ...videoSubSchema, retryOf: retryOfSchema(!!(o.front && o.audio)) } : {}),
          ...(o.front && o.general ? generalSchema : {}),
          ...(o.front && o.make ? makeSchema : {}),
          wait_seconds: waitSchema(o.base, MCP_DEFAULT_WAIT_S),
        },
        required: ['prompt'],
        additionalProperties: false,
      },
    },
    {
      name: 'get_run',
      title: 'Read a run',
      description:
        'Read a run that ask or council started: its status, the answer once finished, which subscription answered (sub) and any errors. ' +
        "Costs nothing: no run, no model call, none of the owner's allowance. wait_seconds (default 0) holds until the run finishes, up to that long. " +
        'Poll it every minute or two while status is not finished; a web chat takes minutes, a council many.' +
        (o.front ? HELD_GET_RUN : ''),
      inputSchema: {
        type: 'object',
        properties: {
          run_id: { type: 'string', description: o.front ? 'The run_id ask or council returned ("<cid>/<tid>"). Give this or ask_id, not both.' : 'The run_id ask or council returned ("<cid>/<tid>").' },
          ...(o.front ? { ask_id: { type: 'string', description: 'The ask_id of a held batch ask (what ask returned instead of a run_id). Give this or run_id, not both.' } } : {}),
          ...(o.front && o.video ? { video_id: { type: 'string', description: 'The video_id of a video ask (kind video). Give this alone.' } } : {}),
          ...(o.front && o.make ? { make_id: { type: 'string', description: 'The make_id of a video make (need.out video with a maker). Give this alone.' } } : {}),
          ...(o.front && o.audio ? { audio_id: { type: 'string', description: 'The audio_id of an audio ask (kind audio). Give this alone.' } } : {}),
          wait_seconds: waitSchema(o.base, 0),
        },
        ...(o.front ? {} : { required: ['run_id'] }),
        additionalProperties: false,
      },
    },
    {
      name: 'council',
      title: "A council of the owner's subscriptions",
      description:
        'A full collabograde run: every seat answers the prompt, every seat grades the others\' answers, and the best-graded seat writes a synthesis. ' +
        "Cost: one of this API key's daily runs and, for each seat, several turns of the owner's subscription allowance (an answer, a grade, maybe the synthesis). " +
        'It takes many minutes (often 10 to 20 with web seats, which their bridge runs one at a time); it waits up to wait_seconds, then returns run_id for get_run. ' +
        'Returns the synthesis, the grades table in brief and run_id. ' +
        'council is what POST /v1/runs takes: { peers: [seat, ...], priority?, thinking?, level? }. A seat is { sub: "openai", priority: 3 } (one web subscription), ' +
        (o.fallback ? '{ subs: ["google", "nous"], surface: "either" } (several, falling back in order), ' : '') +
        'or { root, route, model }. ' +
        "Keep anthropic (Claude) out unless you need it: the owner keeps their Claude allowance for coding. Prefer ask unless you need several labs to check each other.",
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'The question or task, sent to every seat as given.' },
          council: { type: 'object', description: 'The council, as POST /v1/runs takes it: { peers: [...], priority?, thinking?, level? }.' },
          wait_seconds: waitSchema(o.base, MCP_DEFAULT_WAIT_S),
        },
        required: ['prompt', 'council'],
        additionalProperties: false,
      },
    },
  ]
}

export const TOOL_NAMES = ['ask', 'get_run', 'council'] as const
export type ToolName = (typeof TOOL_NAMES)[number]

// ---------------------------------------------------------------- arguments

type Refuse = { refuse: string }
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Arguments a tool does not take, as one line; undefined when there are none. */
function unknownArgs(tool: string, args: Record<string, unknown>, takes: readonly string[]): string | undefined {
  const extra = Object.keys(args).filter((k) => !takes.includes(k))
  return extra.length ? `${tool} takes ${takes.join(', ')}; not ${extra.join(', ')}` : undefined
}

const promptOf = (v: unknown): string | Refuse => (typeof v === 'string' && v.trim() ? v : { refuse: 'prompt is required: the question or task, as text' })

/** wait_seconds: absent is `dflt`; a number from 0 up is taken and capped at the base's longest hold (not refused). */
export function waitOf(v: unknown, dflt: number, base: McpBase): number | Refuse {
  if (v === undefined || v === null) return Math.min(dflt, holdCapOf(base))
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return { refuse: `wait_seconds is a number of seconds from 0 to ${holdCapOf(base)}` }
  return Math.min(v, holdCapOf(base))
}

/** §15.18 the simple ask's inputs to `ask`; any of them given makes the call a simple ask. */
export const SIMPLE_ARGS = ['panel', 'level', 'channel'] as const
const OLD_ARGS = ['subs', 'surface', 'priority', 'thinking'] as const

export function askBody(raw: unknown, fallback: boolean, front = false, images = false, noTools = false, keep = false): { body: { prompt: string; council: Record<string, unknown> }; note?: string } | { simple: FrontAsk } | Refuse {
  const a = obj(raw)
  // §15.19 while the front door is on, its fields too (`spend` is taken and refused in words, as POST /v1/ask does).
  const simpleArgs: readonly string[] = front ? [...SIMPLE_ARGS, ...FRONT_FIELDS, ...(images ? ['images'] : []), ...(noTools ? ['tools'] : []), ...(keep ? ['keep'] : [])] : SIMPLE_ARGS
  const extra = unknownArgs('ask', a, ['prompt', 'subs', 'surface', 'priority', 'thinking', ...simpleArgs, 'wait_seconds'])
  if (extra) return { refuse: extra }
  const given = (k: string) => (k === 'tools' || k === 'keep' ? a[k] !== undefined : a[k] !== undefined && a[k] !== null)
  if (simpleArgs.some(given) || !OLD_ARGS.some(given)) {
    const mixed = OLD_ARGS.filter(given)
    if (mixed.length) return { refuse: `ask takes ${front ? `${simpleArgs.join(', ')} (the simple ask)` : 'panel, level and channel (the simple ask)'} or subs, surface, priority and thinking; not both (${[...simpleArgs.filter(given), ...mixed].join(', ')} were given)` }
    const { wait_seconds: _w, ...rest } = a
    return (() => {
      const s = frontAskOf(rest, ['prompt', ...SIMPLE_ARGS], 'ask', { on: front, payments: PAYMENTS_PROFILE, images: front && images, noTools: front && noTools, keep: front && keep })
      return 'refuse' in s ? s : { simple: s }
    })()
  }
  const prompt = promptOf(a.prompt)
  if (typeof prompt !== 'string') return prompt
  const SUBS_LINE = `subs is a list of provider ids in order (${ORDER}), each at most once, or "default" for that order`
  let subs: Sub[] | 'default'
  if (a.subs === undefined || a.subs === null || a.subs === 'default' || (Array.isArray(a.subs) && a.subs.length === 1 && a.subs[0] === 'default')) subs = 'default'
  else if (typeof a.subs === 'string' && (SUBS as readonly string[]).includes(a.subs)) subs = [a.subs as Sub]
  else if (Array.isArray(a.subs) && a.subs.length && a.subs.every((x) => typeof x === 'string' && (SUBS as readonly string[]).includes(x)) && new Set(a.subs).size === a.subs.length) subs = a.subs as Sub[]
  else return { refuse: SUBS_LINE }
  if (a.surface !== undefined && !(SURFACES as readonly unknown[]).includes(a.surface)) return { refuse: `surface is one of ${SURFACES.join(', ')}` }
  const surface = a.surface as Surface | undefined
  if (a.priority !== undefined && !priorityOk(a.priority)) return { refuse: PRIORITY_LINE }
  const priority = (a.priority as number | undefined) ?? MCP_DEFAULT_PRIORITY
  if (a.thinking !== undefined && !priorityOk(a.thinking)) return { refuse: 'thinking is a whole number from 1 to 5' }
  const thinking = a.thinking as number | undefined
  const council = (seat: Record<string, unknown>) => ({ peers: [seat], ...(thinking ? { thinking } : {}) })
  if (fallback) return { body: { prompt, council: council({ subs, ...(surface ? { surface } : {}), priority }) } }
  // §15.16 switched off: one web subscription, as §15.14's single sub.
  if (surface === 'program') return { refuse: `surface program needs fallback across subscriptions, which is switched off; leave surface out, or ask for web` }
  if (subs !== 'default' && subs.length > 1) return { refuse: `fallback across subscriptions is switched off, so ask takes one subscription: name one of ${WEB_ORDER.join(', ')} in subs` }
  const sub = subs === 'default' ? firstWeb() : subs[0]!
  if (!WEB_SUBS.includes(sub)) return { refuse: `${sub} is reached only through a program on your bridge, which needs fallback across subscriptions (switched off); name one of ${WEB_ORDER.join(', ')}` }
  return {
    body: { prompt, council: council({ sub, priority }) },
    note: `fallback across subscriptions is switched off: this run asked ${sub} only (its web chat), with no fallback to another subscription`,
  }
}

/** `council`'s arguments made into a POST /v1/runs body (the council as sent; startRun and startTurn judge it). */
export function councilBody(raw: unknown): { body: { prompt: string; council: Record<string, unknown> } } | Refuse {
  const a = obj(raw)
  const extra = unknownArgs('council', a, ['prompt', 'council', 'wait_seconds'])
  if (extra) return { refuse: extra }
  const prompt = promptOf(a.prompt)
  if (typeof prompt !== 'string') return prompt
  if (!a.council || typeof a.council !== 'object' || Array.isArray(a.council)) return { refuse: 'council is required: an object { peers: [...] }, as POST /v1/runs takes it' }
  return { body: { prompt, council: a.council as Record<string, unknown> } }
}

const ID = /^[A-Za-z0-9_-]{1,64}$/
/**
 * §15.19 what get_run says about a held batch ask, when the front door is on (its description only then).
 */
const HELD_GET_RUN =
  ' A batch ask that was held (urgency "batch") returned an ask_id and no run_id: give that as ask_id. Still held, you get "held" and when it may start (not an error); once it has started, you get what get_run gives for its run, in this one call; if it failed, the reason.'

/** get_run's run_id: "<cid>/<tid>"; with the front door on (§15.19), or the ask_id of a held ask instead. */
export function runIdOf(raw: unknown, front = false): { cid: string; tid: string } | { askId: string } | Refuse {
  const a = obj(raw)
  const extra = unknownArgs('get_run', a, front ? ['run_id', 'ask_id', 'wait_seconds'] : ['run_id', 'wait_seconds'])
  if (extra) return { refuse: extra }
  if (front && a.ask_id !== undefined) {
    if (a.run_id !== undefined) return { refuse: 'get_run takes run_id or ask_id, not both' }
    if (typeof a.ask_id !== 'string' || !a.ask_id) return { refuse: 'ask_id is the ask_id a held batch ask returned' }
    return { askId: a.ask_id }
  }
  if (front && a.run_id === undefined) return { refuse: 'get_run takes run_id (the "<cid>/<tid>" that ask or council returned) or ask_id (a held batch ask\'s)' }
  const parts = typeof a.run_id === 'string' ? a.run_id.split('/') : []
  if (parts.length !== 2 || !ID.test(parts[0]!) || !ID.test(parts[1]!)) return { refuse: 'run_id is the "<cid>/<tid>" that ask or council returned' }
  return { cid: parts[0]!, tid: parts[1]! }
}

// ---------------------------------------------------------------- results

export interface ToolResult {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

/** A refusal or failure as a tool result: one plain line, never a stack. */
/** A tool error: the line, and in `structuredContent.error` its code and (§15.18, a simple ask refused only for a while) `reason` and `until`. */
export const toolError = (message: string, code?: string, more: { reason?: string; until?: string } = {}): ToolResult => ({ content: [{ type: 'text', text: message }], structuredContent: { error: { ...(code ? { code } : {}), message, ...more } }, isError: true })

type View = Record<string, unknown>
type Out = { from?: string; text?: string; peerId?: string; model?: string; sub?: SubOf }
type SubOf = { sub: string; site: string; surface: 'program' | 'web'; fellBack: boolean }
type Resp = { peerId?: string; model?: string; status?: string; error?: string; sub?: SubOf }
type Seat = { id?: string; asked?: { sub?: string; site?: string } }

/**
 * Which subscription answered: §15.16's `sub` on the output (or the only response), else, for a
 * single sub (§15.14, fallback off), the provider and site the seat was resolved to.
 */
export function subOf(view: View): SubOf | undefined {
  const out = view.output as Out | null | undefined
  if (out?.sub) return out.sub
  const rs = (view.responses as Resp[] | undefined) ?? []
  const peerId = out?.peerId ?? (rs.length === 1 ? rs[0]!.peerId : undefined)
  const r = rs.find((x) => x.peerId === peerId)
  if (r?.sub) return r.sub
  const seat = (((view.council as { peers?: Seat[] } | undefined)?.peers ?? []) as Seat[]).find((p) => p.id === peerId)
  return seat?.asked?.sub && seat.asked.site ? { sub: seat.asked.sub, site: seat.asked.site, surface: 'web', fellBack: false } : undefined
}

/** What went wrong in a run, as plain lines: the turn's error, then each answer's. */
export function errorsOf(view: View): string[] {
  const rs = (view.responses as Resp[] | undefined) ?? []
  return [...(typeof view.error === 'string' && view.error ? [view.error] : []), ...rs.filter((r) => r.error).map((r) => `${r.peerId}: ${r.error}`)]
}

const runIdOfView = (v: View) => String(v.id ?? `${v.cid}/${v.tid}`)
const answeredLine = (s: SubOf | undefined) => (s ? `answered by ${s.sub} (${s.site}, ${s.surface}${s.fellBack ? ', after falling back' : ''})` : undefined)

/** A run not finished when the tool returns: its id and status, and where to read it (not an error). */
function notYet(view: View, o: { waited: number; cutTo?: number; note?: string }): ToolResult {
  const id = runIdOfView(view)
  const status = String(view.status ?? 'queued')
  const lines = [
    `run ${id} is not finished yet (status: ${status}) after ${Math.round(o.waited)} s. Call get_run with run_id "${id}" to read it; do not start it again.`,
    ...(o.cutTo !== undefined ? [`(This server was reached through ${MCP_HOSTED_URL}, where a call waits at most ${o.cutTo} s; ${MCP_DIRECT_URL} waits up to ${MCP_DIRECT_MAX_WAIT_S} s.)`] : []),
    ...(o.note ? [o.note] : []),
  ]
  return { content: [{ type: 'text', text: lines.join('\n') }], structuredContent: { run_id: id, status, finished: false, ...(o.note ? { note: o.note } : {}) } }
}

/** A finished run with no answer: an error, naming why and the run. */
function noAnswer(view: View, note?: string): ToolResult {
  const id = runIdOfView(view)
  const errors = errorsOf(view)
  const text = `run ${id} ended without an answer${errors.length ? `: ${errors.join('; ')}` : ''}${note ? `\n${note}` : ''}`
  return { content: [{ type: 'text', text }], structuredContent: { run_id: id, status: String(view.status ?? ''), finished: true, errors, ...(note ? { note } : {}) }, isError: true }
}

/** `ask`'s result from the run view. */
export function askResult(view: View, o: { waited: number; cutTo?: number; note?: string }): ToolResult {
  if (view.finished !== true) return notYet(view, o)
  const out = view.output as Out | null | undefined
  if (!out?.text) return noAnswer(view, o.note)
  const id = runIdOfView(view)
  const sub = subOf(view)
  const meta = [answeredLine(sub), out.model ? `model ${out.model}` : undefined, `run ${id}`].filter(Boolean).join('; ')
  return {
    content: [{ type: 'text', text: out.text }, { type: 'text', text: [meta, ...(o.note ? [o.note] : [])].join('\n') }],
    structuredContent: { run_id: id, status: String(view.status), finished: true, answer: out.text, ...(out.model ? { model: out.model } : {}), ...(sub ? { sub } : {}), ...(o.note ? { note: o.note } : {}) },
  }
}

/**
 * §15.18 `ask`'s result for a simple ask: the answer (a panel of one) or the synthesis, then a line a
 * seat saying which plan and harness answered, how its model was chosen and any fallback;
 * `structuredContent` is what POST /v1/ask answers.
 */
export function simpleAskResult(view: View, o: { waited: number; cutTo?: number }): ToolResult {
  const v = simpleView(view)
  if (view.finished !== true) return { ...notYet(view, o), structuredContent: v }
  if (!v.answer) return { ...noAnswer(view), structuredContent: v }
  const meta = [...seatLines(v), `${v.from === 'synthesis' ? `synthesis by ${v.writer}; ` : ''}run ${v.run_id}`, ...('keptReport' in v ? ['keep: false.', ...keptLines(v.keptReport as KeptEntry[])] : [])]
  return { content: [{ type: 'text', text: v.answer }, { type: 'text', text: meta.join('\n') }], structuredContent: v }
}

/** §15.19 a batch ask held for later: not an error; its ask_id and when it may start (read it with get_run's ask_id; over HTTP, GET /v1/ask/held/{ask_id}). */
export function heldResult(h: Record<string, unknown>): ToolResult {
  const line = `held for later (urgency batch): ask ${String(h.ask_id)}${h.until ? `, until ${String(h.until)} at the latest` : ''}. ${String(h.message ?? '')} Read it later with get_run, ask_id "${String(h.ask_id)}" (over HTTP, GET /v1/ask/held/${String(h.ask_id)}); do not ask again.`
  return { content: [{ type: 'text', text: line }], structuredContent: h }
}

/**
 * §15.19 get_run on a held ask that has not started: still held, a plain result with when it may start
 * (not an error); failed, the reason, as an error so a caller does not wait for it. `h` is heldView's.
 */
export function heldReadResult(h: Record<string, unknown>): ToolResult {
  const id = String(h.ask_id)
  if (h.status === 'failed') {
    const line = `held ask ${id} failed and was not started: ${String(h.error ?? h.message ?? 'no reason given')}`
    return { content: [{ type: 'text', text: line }], structuredContent: h, isError: true }
  }
  const line = `held, not started: ask ${id}${h.until ? `, until ${String(h.until)} at the latest` : ''}. ${String(h.message ?? '')}${h.note ? ` (${String(h.note)})` : ''} Call get_run with ask_id "${id}" again later; do not ask again.`
  return { content: [{ type: 'text', text: line }], structuredContent: h }
}

/**
 * §15.20 a video job as a tool result: one plain line, and the job itself as structuredContent. A refused
 * or failed job is an error result (so a caller does not wait for it); a job still going is a plain result
 * naming the video_id to read with get_run.
 */
export function videoResult(v: Record<string, unknown>): ToolResult {
  const id = String(v.video_id)
  const cost = typeof v.costUsd === 'number' ? ` It cost $${(v.costUsd as number).toFixed(4)}${typeof (v.measured as { estimatedCostUsd?: unknown } | undefined)?.estimatedCostUsd === 'number' ? ` (estimated $${((v.measured as { estimatedCostUsd: number }).estimatedCostUsd).toFixed(4)} before the call)` : ''}.` : ''
  if (v.status === 'done') return { content: [{ type: 'text', text: `${String(v.answer ?? '')}\n\n[video ${id} done.${cost}${v.schemaOk === false ? ' The answer did not match outputSchema.' : ''}]` }], structuredContent: v }
  const option = v.paidOption as { estimatedCostUsd?: unknown; unavailable?: unknown } | undefined
  const paid = option ? ` Nothing was paid. Paid route: ${typeof option.estimatedCostUsd === 'number' ? `about $${option.estimatedCostUsd.toFixed(4)} (paidOption.ask is the body to send again, which is what would pay it)` : String(option.unavailable ?? 'no estimate')}.` : ''
  if (v.status === 'refused' || v.status === 'failed') return { content: [{ type: 'text', text: `video ${id} ${v.status === 'refused' ? 'was refused' : 'failed'}: ${String(v.error ?? 'no reason given')}${v.refusal ? ` (${(v.refusal as { kind: string }).kind})` : ''}.${cost}${paid}` }], structuredContent: v, isError: true }
  return { content: [{ type: 'text', text: `video ${id} is ${String(v.status)}: a video call can take minutes. Call get_run with video_id "${id}" later; do not ask again (that would start and pay for a second call).` }], structuredContent: v }
}

/**
 * §15.21 an audio job as a tool result: the transcript as plain text and the job as structuredContent. A refused or failed job is an
 * error result (its `reason` says why; `order_exhausted` means no seat of the order is left); a job still going names the audio_id for get_run.
 */
export function audioResult(v: Record<string, unknown>): ToolResult {
  const id = String(v.audio_id)
  if (v.status === 'done') {
    const segs = Array.isArray(v.segments) ? (v.segments as Array<{ text?: unknown }>) : []
    const seat = v.seat as { site?: unknown; surface?: unknown } | undefined
    return { content: [{ type: 'text', text: `${segs.map((s) => String(s.text ?? '')).join('\n')}\n\n[audio ${id} done by ${String(seat?.site ?? seat?.surface ?? 'a seat')} (${String(v.answeredBy)}); ${v.timed === true ? 'timed' : 'not timed: one segment spans the part'}${v.schemaOk === false ? '; the reply did not fit the format' : ''}]` }], structuredContent: v }
  }
  if (v.status === 'refused' || v.status === 'failed') return { content: [{ type: 'text', text: `audio ${id} ${v.status === 'refused' ? 'was refused' : 'failed'}${v.reason ? ` (${String(v.reason)})` : ''}: ${String(v.error ?? 'no reason given')}.` }], structuredContent: v, isError: true }
  return { content: [{ type: 'text', text: `audio ${id} is ${String(v.status)}: a transcript can take minutes. Call get_run with audio_id "${id}" later; do not ask again (that starts a second ask).` }], structuredContent: v }
}

/**
 * §15.22 an ask made with `need`, as a tool result, whatever its kind: the answer (or the transcript) as text, and the general shape as structuredContent.
 * `refused` and `failed` are error results (the reason says which; a failed one that paid says what it cost); one still going names the id to read with get_run.
 */
export function generalResult(v: Record<string, unknown>): ToolResult {
  const idKey = v.run_id !== undefined ? 'run_id' : v.video_id !== undefined ? 'video_id' : 'audio_id'
  const id = String(v[idKey] ?? '')
  const by = v.answeredBy as { surface?: unknown; plan?: unknown; model?: unknown; tier?: unknown } | undefined
  const cost = typeof v.costUsd === 'number' && v.costUsd > 0 ? ` It cost $${v.costUsd.toFixed(4)}${v.costComplete === false ? ' (a best reading)' : ''}${v.overCap === true ? ', over your cap' : ''}.` : ''
  if (v.status === 'done') {
    const segs = Array.isArray(v.segments) ? (v.segments as Array<{ text?: unknown }>).map((s) => String(s.text ?? '')).join('\n') : undefined
    const text = segs ?? (typeof v.answer === 'string' ? v.answer : '')
    const who = by ? ` by ${String(by.surface ?? by.plan ?? 'a seat')}${by.model ? ` (${String(by.model)})` : ''}, ${by.tier === 'paid' ? 'paid' : 'on a subscription'}` : ''
    return { content: [{ type: 'text', text: `${text}\n\n[done${who}.${cost}${v.schemaOk === false ? ' The answer did not match outputSchema.' : ''}]` }], structuredContent: v }
  }
  if (v.status === 'refused' || v.status === 'failed') {
    const option = v.paidOption as { estimatedCostUsd?: unknown } | undefined
    const paid = option && typeof option.estimatedCostUsd === 'number' ? ` Nothing was paid. A paid route would cost about $${option.estimatedCostUsd.toFixed(4)}: send spend.allowPaid true with spend.capUsd to allow it.` : ''
    const words = typeof v.error === 'string' && v.error ? v.error : Array.isArray(v.errors) && v.errors.length ? v.errors.join('; ') : 'no words given'
    return { content: [{ type: 'text', text: `${v.status === 'refused' ? 'refused on content grounds' : 'failed'} (${String(v.reason ?? 'no reason given')}): ${words}.${cost}${paid}` }], structuredContent: v, isError: true }
  }
  return { content: [{ type: 'text', text: `${String(v.status)}: this can take minutes. Call get_run with ${idKey} "${id}" later; do not ask again (that starts, and may pay for, a second ask).` }], structuredContent: v }
}

/**
 * §15.25 a make, as a tool result: the file's address and measure once done, why not when refused or failed (and whether it may have been billed), or the id to read with get_run.
 * A measure says its estimate and what would refuse it.
 */
export function makeResult(v: Record<string, unknown>): ToolResult {
  if (v.measure === true) {
    const refuse = Array.isArray(v.wouldRefuse) && v.wouldRefuse.length ? ` This would be refused now: ${(v.wouldRefuse as string[]).join('; ')}.` : ' Nothing would refuse it now.'
    const est = typeof v.estimateUsd === 'number' ? `about $${v.estimateUsd.toFixed(4)} (${String(v.basis)})` : 'no price known'
    return { content: [{ type: 'text', text: `${String(v.maker)} would cost ${est}.${refuse} Nothing was sent, reserved or counted.` }], structuredContent: v }
  }
  const id = String(v.make_id)
  const cost = typeof v.costUsd === 'number' && v.costUsd > 0 ? ` It cost $${v.costUsd.toFixed(4)}${v.costComplete === false ? ' (a best reading)' : ''}${v.overEstimate === true ? ', over the estimate' : ''}${v.overCap === true ? ', over your cap' : ''}.` : ''
  if (v.status === 'done') {
    const f = v.file as { url?: string; seconds?: number; bytes?: number } | undefined
    return { content: [{ type: 'text', text: f ? `[make ${id} done by ${String(v.answeredBy)}.${cost}] ${f.seconds !== undefined ? `${f.seconds} s, ` : ''}${f.bytes ?? '?'} bytes${f.url ? `, at ${f.url} (a link that lasts an hour; read again for a new one)` : ''}.` : `[make ${id} done by ${String(v.answeredBy)}.${cost}] The file is no longer stored; the record stays.` }], structuredContent: v }
  }
  const e = v.error as { message?: string; mayBeBilled?: boolean } | undefined
  if (v.status === 'refused' || v.status === 'failed') return { content: [{ type: 'text', text: `make ${id} ${v.status === 'refused' ? 'was refused' : 'failed'}: ${e?.message ?? 'no reason given'}${e?.mayBeBilled ? ' (it may have been billed)' : ''}.${cost}` }], structuredContent: v, isError: true }
  return { content: [{ type: 'text', text: `make ${id} is ${String(v.status)}: a video takes minutes. Call get_run with make_id "${id}" later; do not ask again (that would start and pay for a second video).` }], structuredContent: v }
}

/** §15.20 a measure as a tool result. */
export function measureResult(m: Record<string, unknown>): ToolResult {
  const budget = typeof m.budgetUsd === 'number' && m.budgetUsd !== m.estimatedCostUsd ? ` An agentic ask is budgeted at ${String(m.overrun)} times its estimate, $${m.budgetUsd.toFixed(4)}, because its real cost has run past the estimate: send spend.capUsd at or above that.` : ''
  return { content: [{ type: 'text', text: `${String(m.tokens)} input tokens for ${String(m.model)}; the call would cost at most about $${(m.estimatedCostUsd as number).toFixed(4)} (input plus up to ${String(m.maxOutputTokens)} output tokens).${budget} Nothing was asked of the model and nothing was charged.` }], structuredContent: m }
}

/** `get_run`'s result: as GET /v1/runs/{id} gives it, in brief. */
export function getRunResult(view: View, o: { waited: number; cutTo?: number }): ToolResult {
  const id = runIdOfView(view)
  const out = view.output as Out | null | undefined
  const sub = subOf(view)
  const errors = errorsOf(view)
  const rs = ((view.responses as Resp[] | undefined) ?? []).map((r) => ({ peerId: r.peerId, model: r.model, status: r.status, ...(r.sub ? { sub: r.sub } : {}), ...(r.error ? { error: r.error } : {}) }))
  const structured = { run_id: id, status: String(view.status ?? ''), finished: view.finished === true, ...(out?.text ? { answer: out.text, from: out.from } : {}), ...(sub ? { sub } : {}), errors, responses: rs }
  if (view.finished !== true) return { ...notYet(view, o), structuredContent: structured }
  if (!out?.text) return { ...noAnswer(view), structuredContent: structured }
  const meta = [answeredLine(sub), out.model ? `model ${out.model}` : undefined, `run ${id}`, ...(errors.length ? [`errors: ${errors.join('; ')}`] : [])].filter(Boolean).join('; ')
  return { content: [{ type: 'text', text: out.text }, { type: 'text', text: meta }], structuredContent: structured }
}

type Rank = { peerId: string; model: string; rank: number; majorityGrade?: string; grades?: Record<string, string> }

/** The grades table in brief: each seat by rank, its majority grade and the grade each other seat gave it. */
export function gradesOf(view: View): Array<{ rank: number; peerId: string; model: string; majority?: string; grades: Record<string, string> }> {
  return [...((view.ranking as Rank[] | undefined) ?? [])].sort((a, b) => a.rank - b.rank).map((r) => ({ rank: r.rank, peerId: r.peerId, model: r.model, ...(r.majorityGrade ? { majority: r.majorityGrade } : {}), grades: r.grades ?? {} }))
}

/** `council`'s result: the synthesis (or the answer that stands), the grades in brief and the run. */
export function councilResult(view: View, o: { waited: number; cutTo?: number }): ToolResult {
  if (view.finished !== true) return notYet(view, o)
  const out = view.output as Out | null | undefined
  const grades = gradesOf(view)
  const id = runIdOfView(view)
  if (!out?.text) {
    const r = noAnswer(view)
    return { ...r, structuredContent: { ...r.structuredContent, grades } }
  }
  const table = grades.map((g) => `${g.rank}. ${g.peerId} (${g.model})${g.majority ? `: ${g.majority}` : ''}${Object.keys(g.grades).length ? ` [${Object.entries(g.grades).map(([k, v]) => `${k} ${v}`).join(', ')}]` : ''}`)
  const dropped = ((view.dropped as Array<{ peerId: string; reason: string }> | undefined) ?? []).map((d) => `${d.peerId} dropped: ${d.reason}`)
  const meta = [`${out.from === 'synthesis' ? `synthesis by ${out.peerId}` : `${out.from === 'stands' ? 'the top answer stands' : 'the top answer'} (${out.peerId})`}; run ${id}`, ...(table.length ? ['grades (rank. seat (model): majority [grader grade]):', ...table] : ['not graded']), ...dropped]
  return {
    content: [{ type: 'text', text: out.text }, { type: 'text', text: meta.join('\n') }],
    structuredContent: { run_id: id, status: String(view.status), finished: true, synthesis: out.text, from: out.from, writer: out.peerId, grades, ...(dropped.length ? { dropped } : {}) },
  }
}
