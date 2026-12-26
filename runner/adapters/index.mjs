/** Every adapter the image ships, by harness id (the `harness` field of a run request). */
import codex from './codex.mjs'
import qwenCode from './qwen-code.mjs'
import goose from './goose.mjs'
import cline from './cline.mjs'
import openclaw from './openclaw.mjs'
import pi from './pi.mjs'
import kilo from './kilo.mjs'
import lettaCode from './letta-code.mjs'
import mimoCode from './mimo-code.mjs'
import openhands from './openhands.mjs'
import kimiCode from './kimi-code.mjs'
import grokBuild from './grok-build.mjs'
import omp from './omp.mjs'
import claudeCode from './claude-code.mjs'
import geminiCli from './gemini-cli.mjs'
import hermesAgent from './hermes-agent.mjs'
import zcode from './zcode.mjs'
import nanobot from './nanobot.mjs'
import dsh from './dsh.mjs'

const ALL = [codex, qwenCode, goose, cline, openclaw, pi, kilo, lettaCode, mimoCode, openhands, kimiCode, grokBuild, omp, claudeCode, geminiCli, hermesAgent, zcode, nanobot, dsh]

/**
 * Each adapter declares `wires` (the APIs it can speak, preferred first); `wire` is the
 * first, which functions/src/runner-wires.ts mirrors for the frontend's approach chips.
 */
for (const a of ALL) a.wire = a.wires[0]

export const ADAPTERS = Object.fromEntries(ALL.map((a) => [a.id, a]))
