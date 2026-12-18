"use client";

import type { ModelOption } from "@/lib/models";
import type { AgentState, AgentStatus, RunState } from "./use-run-trace";

const STATUS: Record<AgentStatus, { label: string; dot: string; text: string }> = {
  idle: { label: "Not needed", dot: "bg-neutral-300", text: "text-neutral-400" },
  running: { label: "Working", dot: "bg-blue-500 animate-pulse", text: "text-blue-700" },
  retrying: { label: "Retrying", dot: "bg-amber-500 animate-pulse", text: "text-amber-700" },
  done: { label: "Done", dot: "bg-emerald-500", text: "text-emerald-700" },
  failed: { label: "Unavailable", dot: "bg-red-500", text: "text-red-700" },
};

const usd = (n: number) => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`);
const secs = (ms?: number) => (ms === undefined ? "" : `${(ms / 1000).toFixed(1)}s`);
const shortModel = (id?: string) => id?.split("/")[1] ?? "";

type Props = {
  state: RunState;
  specialists: { key: string; displayName: string }[];
  runId?: string;
  turnIndex: number;
  turnCount: number;
  onSelectTurn: (i: number) => void;
  models: ModelOption[];
  supervisorModel: string;
  specialistModel: string;
  onSupervisorModel: (id: string) => void;
  onSpecialistModel: (id: string) => void;
  modelsLocked: boolean;
  backend: string;
  onClose?: () => void;
};

export function TracePanel(props: Props) {
  const { state } = props;
  const involved = props.specialists.filter((s) => state.agents[s.key]);
  const notNeeded = props.specialists.length - involved.length;
  const specialistCost = Object.values(state.agents).reduce((s, a) => s + a.cost, 0);
  const runStatus = state.cancelled ? "Stopped" : state.failed ? "Failed" : state.end ? "Complete" : props.runId ? "Running" : undefined;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-neutral-200 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold">Under the hood</h2>
          <p className="mt-0.5 text-xs text-neutral-500">How each answer is produced, live</p>
        </div>
        {props.onClose && (
          <button onClick={props.onClose} className="rounded-md px-2 py-1 text-xs text-neutral-500 hover:bg-neutral-100" aria-label="Close panel">
            ✕
          </button>
        )}
      </div>

      <div className="scroll-slim flex-1 space-y-5 overflow-y-auto px-5 py-4 text-sm">
        {!props.runId ? (
          <HowItWorks backend={props.backend} />
        ) : (
          <>
            {props.turnCount > 1 && (
              <div className="flex items-center justify-between rounded-lg border border-neutral-200 px-3 py-1.5 text-xs">
                <button
                  disabled={props.turnIndex === 0}
                  onClick={() => props.onSelectTurn(props.turnIndex - 1)}
                  className="rounded px-1.5 py-0.5 hover:bg-neutral-100 disabled:opacity-30"
                >
                  ← Prev
                </button>
                <span className="text-neutral-600">
                  Question {props.turnIndex + 1} of {props.turnCount}
                </span>
                <button
                  disabled={props.turnIndex >= props.turnCount - 1}
                  onClick={() => props.onSelectTurn(props.turnIndex + 1)}
                  className="rounded px-1.5 py-0.5 hover:bg-neutral-100 disabled:opacity-30"
                >
                  Next →
                </button>
              </div>
            )}

            <section className="rounded-xl border border-neutral-200 p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wide text-neutral-500">This run</span>
                {runStatus && <span className="text-xs font-medium">{runStatus}</span>}
              </div>
              <dl className="space-y-1 text-xs">
                {state.run && <Row k="Supervisor" v={shortModel(state.run.supervisorModel)} />}
                {state.run && <Row k="Specialists" v={shortModel(state.run.specialistModel)} />}
                {state.end ? (
                  <>
                    <Row k="Cost (list price)" v={<b>{usd(state.end.cost)}</b>} />
                    <Row k="Tokens in / out" v={`${state.end.usage.inputTokens.toLocaleString()} / ${state.end.usage.outputTokens.toLocaleString()}`} />
                    <Row k="Total time" v={secs(state.end.durationMs)} />
                  </>
                ) : (
                  <Row k="Specialist cost so far" v={usd(specialistCost)} />
                )}
                <Row k="Workflow run" v={<code className="font-mono text-[11px] text-neutral-500">{props.runId.slice(0, 14)}…</code>} />
              </dl>
              {state.failed && (
                <p className="mt-2 rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-700">{state.failed.error}</p>
              )}
            </section>

            <section>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
                Specialists consulted {involved.length > 0 && `(${involved.length})`}
              </h3>
              {involved.length === 0 && !state.end && !state.failed && !state.cancelled && (
                <p className="text-xs text-neutral-500">The supervisor is deciding who to ask…</p>
              )}
              <div className="space-y-2">
                {involved.map((s) => (
                  <AgentCard key={s.key} name={s.displayName} a={state.agents[s.key]} />
                ))}
              </div>
              {involved.length > 0 && notNeeded > 0 && (
                <p className="mt-2 text-xs text-neutral-400">{notNeeded} other specialists weren&apos;t needed for this question.</p>
              )}
            </section>
          </>
        )}

        <section className="rounded-xl border border-neutral-200 p-3.5">
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">Models</h3>
          <div className="space-y-2">
            <ModelSelect label="Supervisor" value={props.supervisorModel} onChange={props.onSupervisorModel} models={props.models} disabled={props.modelsLocked} />
            <ModelSelect
              label="Specialists"
              value={props.specialistModel}
              onChange={props.onSpecialistModel}
              models={props.models.filter((m) => m.tier !== "supervisor")}
              disabled={props.modelsLocked}
            />
          </div>
          <p className="mt-2 text-[11px] leading-snug text-neutral-500">
            Routed through Vercel AI Gateway, Bedrock first, using the customer&apos;s own AWS credentials (BYOK). Switch models without a code change.
          </p>
        </section>
      </div>
    </div>
  );
}

function HowItWorks({ backend }: { backend: string }) {
  const steps: [string, string][] = [
    ["Plan", "A supervisor agent reads your question and picks the specialists it needs."],
    ["Research in parallel", "Each specialist runs as a durable Vercel Workflow step: saved when it finishes, retried if it fails, resumed after a crash or refresh."],
    [
      "Live data on AWS",
      backend === "gateway"
        ? "Specialists call 44 financial-data tools on AWS (Lambda behind AgentCore Gateway, over MCP) for live Yahoo Finance data."
        : "Specialists call the same 44 financial-data tools, backed here by a deterministic offline mock.",
    ],
    ["Write the report", "The supervisor synthesizes their findings into one sourced report."],
  ];
  return (
    <section>
      <ol className="space-y-3">
        {steps.map(([title, body], i) => (
          <li key={title} className="flex gap-3">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-neutral-900 text-[11px] font-medium text-white">
              {i + 1}
            </span>
            <div>
              <p className="text-sm font-medium">{title}</p>
              <p className="text-xs leading-relaxed text-neutral-500">{body}</p>
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-4 text-xs text-neutral-500">Ask a question and this panel shows each step as it happens: which specialists ran, every tool call, timing, cost, and who paid for the model calls.</p>
    </section>
  );
}

function AgentCard({ name, a }: { name: string; a?: AgentState }) {
  const status = a?.status ?? "idle";
  const st = STATUS[status];
  return (
    <div className="rounded-xl border border-neutral-200 p-3">
      <div className="flex items-center justify-between text-xs">
        <span className="flex items-center gap-2 font-medium text-neutral-900">
          <span className={`h-2 w-2 rounded-full ${st.dot}`} />
          {name}
        </span>
        <span className={st.text}>
          {st.label}
          {a && a.attempt > 1 ? ` · attempt ${a.attempt}` : ""}
          {a?.durationMs !== undefined ? ` · ${secs(a.durationMs)}` : ""}
        </span>
      </div>
      {a && a.tools.length > 0 && (
        <ul className="mt-2 space-y-0.5 font-mono text-[11px] text-neutral-500">
          {a.tools.map((t) => (
            <li key={t.id} className="flex justify-between gap-2">
              <span className="truncate">
                <span className={t.ok === false ? "text-red-600" : t.ok ? "text-emerald-600" : "text-neutral-400"}>
                  {t.ok === undefined ? "…" : t.ok ? "✓" : "✗"}
                </span>{" "}
                {t.tool}
              </span>
              {t.latencyMs !== undefined && <span className="shrink-0">{t.latencyMs}ms</span>}
            </li>
          ))}
        </ul>
      )}
      {a?.status === "done" && (
        <div className="mt-2 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-neutral-500">
          <span>{usd(a.cost)}</span>
          <span>· {(a.inputTokens + a.outputTokens).toLocaleString()} tokens</span>
          {a.providers.length > 0 && <span>· via {a.providers.join(", ")}</span>}
          {a.billedTo.length > 0 && (
            <span className={a.billedTo.includes("vercel-credits") ? "text-amber-700" : "text-emerald-700"}>
              · billed to {a.billedTo.map((b) => (b === "aws-byok" ? "AWS (BYOK)" : "Vercel credits")).join(" + ")}
            </span>
          )}
        </div>
      )}
      {(a?.status === "retrying" || a?.status === "failed") && a.lastError && (
        <p className="mt-1.5 truncate text-[11px] text-neutral-500" title={a.lastError}>
          {a.lastError}
        </p>
      )}
    </div>
  );
}

function ModelSelect(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  models: ModelOption[];
  disabled?: boolean;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-xs text-neutral-600">
      {props.label}
      <select
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value)}
        className="w-44 rounded-md border border-neutral-200 bg-white px-2 py-1 text-xs text-neutral-900 disabled:opacity-50"
      >
        {props.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-neutral-500">{k}</dt>
      <dd className="text-right">{v}</dd>
    </div>
  );
}
