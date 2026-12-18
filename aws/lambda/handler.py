"""
Lambda entry point for one AgentCore Gateway target.

Invocation contract (same as the original gateway targets):
  event   = the tool arguments, exactly as the agent sent them
  context.client_context.custom["bedrockAgentCoreToolName"] = "<target>___<tool>"

One code package is deployed as 10 functions (one per gateway target, like
the original). TARGET pins each function to its own tools, so a function can
never serve another target's tools even if the gateway is misconfigured.
"""

import json
import logging
import os
import time
from datetime import datetime, timezone

from common import ToolInputError, clean
from targets import TARGETS

log = logging.getLogger()
log.setLevel(logging.INFO)

TARGET = os.environ.get("TARGET", "")
DELIMITER = "___"


def _tool_name(context) -> str:
    custom = {}
    cc = getattr(context, "client_context", None)
    if cc is not None:
        custom = getattr(cc, "custom", None) or (cc.get("custom", {}) if isinstance(cc, dict) else {})
    raw = (custom or {}).get("bedrockAgentCoreToolName", "")
    return raw.split(DELIMITER, 1)[1] if DELIMITER in raw else raw


def handler(event, context):
    tool = _tool_name(context)
    tools = TARGETS.get(TARGET, {})
    started = time.time()

    if tool not in tools:
        return {"error": f"unknown tool '{tool}' for target '{TARGET}'", "available": sorted(tools)}

    args = event if isinstance(event, dict) else {}
    try:
        result = clean(tools[tool](args))
        status = "ok"
    except ToolInputError as e:
        result, status = {"error": f"invalid input: {e}"}, "bad_input"
    except Exception as e:  # noqa: BLE001
        # Yahoo throttling surfaces here (e.g. YFRateLimitError). Return it as
        # a tool error the model can see and work around, instead of failing
        # the gateway call.
        log.exception("tool failed")
        result, status = {"error": f"{type(e).__name__}: {str(e)[:300]}", "retryable": "RateLimit" in type(e).__name__}, "error"

    # One structured log line per call: CloudWatch Logs Insights can then
    # chart latency and error rate per tool.
    log.info(json.dumps({"target": TARGET, "tool": tool, "status": status, "ms": int((time.time() - started) * 1000)}))
    if isinstance(result, dict):
        result.setdefault("source", "yahoo-finance via yfinance")
        result.setdefault("tool", tool)
        # When this data was fetched (UTC). Specialists run in different Lambdas,
        # with separate 5-minute caches, so two of them can see different prices
        # for the same fast-moving stock. Timestamps let the supervisor reconcile
        # them ("use the latest") instead of reporting the price as unconfirmed.
        result.setdefault("retrieved_at", datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    return result
