"use client";

import { useEffect, useReducer } from "react";
import type { TraceEvent } from "@/workflows/research/trace-types";

export type AgentStatus = "idle" | "running" | "retrying" | "done" | "failed";

export type AgentState = {
  status: AgentStatus;
  attempt: number;
  query?: string;
  tools: { id: string; tool: string; ok?: boolean; latencyMs?: number; backend?: string }[];
  inputTokens: number;
  outputTokens: number;
  cost: number;
  durationMs?: number;
  providers: string[];
  billedTo: string[];
  models: string[];
  lastError?: string;
};

export type RunState = {
  agents: Record<string, AgentState>;
  run?: Extract<TraceEvent, { type: "run-start" }>;
  end?: Extract<TraceEvent, { type: "run-end" }>;
  failed?: Extract<TraceEvent, { type: "run-failed" }>;
  cancelled?: Extract<TraceEvent, { type: "run-cancelled" }>;
  events: TraceEvent[];
};

const emptyAgent = (): AgentState => ({
  status: "idle",
  attempt: 0,
  tools: [],
  inputTokens: 0,
  outputTokens: 0,
  cost: 0,
  providers: [],
  billedTo: [],
  models: [],
});

function reduce(state: RunState, action: TraceEvent | { type: "reset" }): RunState {
  if (action.type === "reset") return { agents: {}, events: [] };
  const e = action;
  const agents = { ...state.agents };
  const get = (k: string) => (agents[k] = { ...(agents[k] ?? emptyAgent()) });

  switch (e.type) {
    case "run-start":
      return { ...state, run: e, events: [...state.events, e] };
    case "run-end":
      return { ...state, end: e, events: [...state.events, e] };
    case "run-failed":
      return { ...state, failed: e, events: [...state.events, e] };
    case "run-cancelled": {
      // Anything still running was stopped with the run.
      for (const [k, a] of Object.entries(agents)) {
        if (a.status === "running" || a.status === "retrying") agents[k] = { ...a, status: "failed", lastError: "Stopped" };
      }
      return { ...state, agents, cancelled: e, events: [...state.events, e] };
    }
    case "specialist-start": {
      const a = get(e.agent);
      a.status = "running";
      a.attempt = e.attempt;
      a.query = e.query;
      a.tools = []; // a retry starts its tool loop from scratch
      break;
    }
    case "tool-call": {
      // Take ONE copy. (Calling get() twice here made two copies: the new tool
      // list was written to the first while the second replaced it in `agents`,
      // so tool calls never showed on the cards.)
      const a = get(e.agent);
      a.tools = [...a.tools, { id: e.id, tool: e.tool }];
      break;
    }
    case "tool-result": {
      const a = get(e.agent);
      a.tools = a.tools.map((t) => (t.id === e.id ? { ...t, ok: e.ok, latencyMs: e.latencyMs, backend: e.backend } : t));
      break;
    }
    case "specialist-retry": {
      const a = get(e.agent);
      a.status = "retrying";
      a.lastError = e.error;
      break;
    }
    case "specialist-end": {
      const a = get(e.agent);
      a.status = "done";
      a.inputTokens = e.usage.inputTokens;
      a.outputTokens = e.usage.outputTokens;
      a.cost = e.cost;
      a.durationMs = e.durationMs;
      a.providers = e.providers;
      a.billedTo = e.billedTo ?? [];
      a.models = e.models;
      break;
    }
    case "specialist-failed": {
      const a = get(e.agent);
      a.status = "failed";
      a.lastError = e.error;
      break;
    }
  }
  return { ...state, agents, events: [...state.events, e] };
}

/**
 * Subscribes to /api/research/[runId]/trace and folds events into run state.
 *
 * The trace is a durable stream, so switching to an earlier turn simply
 * replays that run's full trace from the start; nothing is kept client-side.
 */
export function useRunTrace(runId: string | undefined) {
  const [state, dispatch] = useReducer(reduce, { agents: {}, events: [] });

  useEffect(() => {
    dispatch({ type: "reset" });
    if (!runId) return;
    // EventSource reconnects on its own and sends Last-Event-ID, which the
    // route uses to resume exactly where we left off.
    const es = new EventSource(`/api/research/${encodeURIComponent(runId)}/trace`);
    es.onmessage = (m) => {
      const event = JSON.parse(m.data) as TraceEvent;
      dispatch(event);
      if (event.type === "run-cancelled") es.close();
    };
    es.addEventListener("done", () => es.close());
    return () => es.close();
  }, [runId]);

  return state;
}
