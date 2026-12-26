"""nanobot (HKUDS/nanobot, MIT) one run for the runner, through its Python SDK.

Usage: nanobot_run.py <config.json> <workspace>   (the prompt on stdin)

The CLI's one-shot form takes the prompt only as an argument (`-m`), which Linux caps at
128 KiB, and without it the CLI wants an interactive terminal; so the runner drives the SDK
(docs/python-sdk.md: Nanobot.from_config(config_path, workspace=), bot.stream(message)) and
prints one JSON line per typed event the stream yields, for adapters/nanobot.mjs:
  {"type": "reasoning", "text"}           reasoning.delta pieces, joined at reasoning.completed
  {"type": "text", "text"}                text.completed (an assistant message)
  {"type": "call", "id", "name", "args"}  tool.started
  {"type": "output", "id", "text", "error"}  tool.completed / tool.failed (the tool event's detail)
  {"type": "done", "content", "usage", "stop_reason", "error"}  run.completed
  {"type": "failed", "error"}             run.failed, or an exception before a result
Text deltas are not printed (text.completed carries the message). Exit code 0 when the run completed, 1 otherwise.
"""

import asyncio
import json
import sys


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def clip(text, n=4000):
    text = "" if text is None else str(text)
    return text if len(text) <= n else text[:n] + "…"


def usage_of(u):
    if u is None:
        return None
    if isinstance(u, dict):
        return u
    out = {}
    for k in ("prompt_tokens", "completion_tokens", "total_tokens", "input_tokens", "output_tokens"):
        v = getattr(u, k, None)
        if v is not None:
            out[k] = v
    return out or str(u)


async def main(config_path, workspace, prompt):
    from nanobot import Nanobot

    ok = False
    thinking = []
    async with Nanobot.from_config(config_path, workspace=workspace) as bot:
        async for ev in bot.stream(prompt, session_key="runner:run"):
            t = ev.type
            if t == "reasoning.delta":
                thinking.append(ev.delta or "")
            elif t == "reasoning.completed":
                text = "".join(thinking) or (ev.content or "")
                thinking = []
                if text.strip():
                    emit({"type": "reasoning", "text": text})
            elif t == "text.completed" and (ev.content or "").strip():
                emit({"type": "text", "text": ev.content})
            elif t == "tool.started":
                emit({"type": "call", "id": ev.tool_call_id, "name": ev.name, "args": json.dumps(ev.arguments or {}, ensure_ascii=False, default=str)})
            elif t in ("tool.completed", "tool.failed"):
                # The result as nanobot summarizes it in the tool event (metadata.detail).
                detail = (ev.metadata or {}).get("detail") if isinstance(ev.metadata, dict) else None
                emit({"type": "output", "id": ev.tool_call_id, "name": ev.name, "text": clip(ev.content or detail or ev.error), "error": t == "tool.failed"})
            elif t == "run.completed":
                r = ev.result
                err = (r.error if r else None) or ev.error
                emit({"type": "done", "content": (r.content if r else ev.content) or "", "usage": usage_of((r.usage if r else None) or ev.usage), "stop_reason": r.stop_reason if r else None, "error": err})
                ok = not err
            elif t == "run.failed":
                emit({"type": "failed", "error": ev.error or "the run failed"})
    return ok


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.stderr.write("usage: nanobot_run.py <config.json> <workspace>\n")
        sys.exit(2)
    text = sys.stdin.read()
    try:
        done = asyncio.run(main(sys.argv[1], sys.argv[2], text))
    except Exception as e:  # an SDK error before any result: the seat's error line
        emit({"type": "failed", "error": f"{type(e).__name__}: {e}"})
        done = False
    sys.exit(0 if done else 1)
