"""
Headless driver for the OpenHands agent SDK (OpenHands/software-agent-sdk, MIT), run by
the runner's openhands adapter with /opt/openhands/bin/python.

Reads the prompt on stdin. Environment: BW_MODEL (OpenRouter id), BW_BASE (the proxy's
OpenAI base URL), BW_KEY (the run token), BW_TURNS (max iterations). Writes one JSON
object per line to stdout:
  {"type": "action", "tool", "id", "args", "thought", "reasoning"}
  {"type": "observation", "id", "tool", "text", "error"}
  {"type": "message", "text"}           an agent message
  {"type": "error", "text"}             an agent error event
  {"type": "final", "text", "status"}   the run's final answer and state
The agent gets the terminal, file editor and task tracker tools; the SDK's default
confirmation policy never asks, so every action runs (§8.1 autonomy).
"""
import json
import os
import re
import sys

os.environ.setdefault("OPENHANDS_SUPPRESS_BANNER", "1")

from openhands.sdk import LLM, Agent, Conversation, Tool  # noqa: E402
from openhands.sdk.event import ActionEvent, AgentErrorEvent, MessageEvent, ObservationEvent  # noqa: E402
from openhands.tools.file_editor import FileEditorTool  # noqa: E402
from openhands.tools.task_tracker import TaskTrackerTool  # noqa: E402
from openhands.tools.terminal import TerminalTool  # noqa: E402


def out(obj):
    sys.stdout.write(json.dumps(obj, default=str) + "\n")
    sys.stdout.flush()


def text_of(content):
    """Text from a list of content parts, a single part, or a string."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, (list, tuple)):
        return "".join(text_of(c) for c in content)
    return getattr(content, "text", "") or ""


def dump(obj):
    try:
        return obj.model_dump(mode="json", exclude_none=True)
    except Exception:  # noqa: BLE001
        return str(obj)


ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


def observation_text(obs):
    for attr in ("to_llm_content", "content"):
        v = getattr(obs, attr, None)
        if v is not None:
            t = text_of(v() if callable(v) else v)
            if t:
                return t
    return json.dumps(dump(obs))[:16000]


final = {"text": ""}


def on_event(e):
    if isinstance(e, ActionEvent):
        args = dump(e.action) if e.action is not None else {}
        if isinstance(args, dict):
            args.pop("kind", None)
        if e.tool_name == "finish" and isinstance(args, dict) and args.get("message"):
            final["text"] = args["message"]
        out({
            "type": "action",
            "tool": e.tool_name,
            "id": e.tool_call_id,
            "args": args,
            "thought": text_of(getattr(e, "thought", None)),
            "reasoning": getattr(e, "reasoning_content", None) or "",
        })
    elif isinstance(e, ObservationEvent):
        out({"type": "observation", "id": e.tool_call_id, "tool": e.tool_name, "text": ANSI.sub("", observation_text(e.observation))[:16000], "error": bool(getattr(e.observation, "is_error", False))})
    elif isinstance(e, MessageEvent):
        if e.source == "agent":
            t = text_of(e.llm_message.content)
            if t.strip():
                final["text"] = t
                out({"type": "message", "text": t})
    elif isinstance(e, AgentErrorEvent):
        out({"type": "error", "text": str(getattr(e, "error", "agent error"))})


def main():
    prompt = sys.stdin.read()
    llm = LLM(
        model=("anthropic/" if os.environ.get("BW_WIRE") == "messages" else "openai/") + os.environ["BW_MODEL"],
        api_key=os.environ["BW_KEY"],
        base_url=os.environ["BW_BASE"],
        num_retries=2,
        drop_params=True,
    )
    agent = Agent(llm=llm, tools=[Tool(name=TerminalTool.name), Tool(name=FileEditorTool.name), Tool(name=TaskTrackerTool.name)])
    conversation = Conversation(
        agent=agent,
        workspace=os.getcwd(),
        callbacks=[on_event],
        max_iteration_per_run=int(os.environ.get("BW_TURNS", "24")),
        visualizer=None,
    )
    conversation.send_message(prompt)
    conversation.run()
    st = getattr(conversation.state, "execution_status", "")
    status = str(getattr(st, "value", st) or "")
    out({"type": "final", "text": final["text"], "status": status})


if __name__ == "__main__":
    main()
