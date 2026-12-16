"use client";

import type { AgentState, AgentStatus, RunState } from "./use-run-trace";

const STATUS_STYLE: Record<AgentStatus, string> = {
  idle: "border-neutral-800 text-neutral-500",
  running: "border-sky-700 text-sky-300",
  retrying: "border-amber-600 text-amber-300",
  done: "border-emerald-800 text-emerald-300",
  failed: "border-red-800 text-red-300",
};

const usd = (n: number) => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`);
const secs = (ms?: number) => (ms === undefined ? "" : `${(ms / 1000).toFixed(1)}s`);

export function TracePanel(props: {
  state: RunState;
  specialists: { key: string; displayName: string }[];
  runId?: string;
}) {
  const { state } = props;
  const specialistCost = Object.values(state.agents).reduce((s, a) => s + a.cost, 0);

  return (
    <div className="space-y-4 p-4 text-sm">
      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">Run</h2>
        {props.runId ? (
          <div className="space-y-1 rounded-md border border-neutral-800 bg-neutral-900 p-3 text-xs">
            <Row k="Workflow run" v={<code className="text-neutral-300">{props.runId.slice(0, 18)}…</code>} />
            {state.run && <Row k="Supervisor" v={state.run.supervisorModel} />}
            {state.run && <Row k="Specialists" v={state.run.specialistModel} />}
            {state.failed && (
              <div className="rounded border border-red-900 bg-red-950/40 p-2 text-red-300">
                Run failed: {state.failed.error}
              </div>
            )}
            {state.end ? (
              <>
                <Row k="Total cost (list price)" v={<b>{usd(state.end.cost)}</b>} />
                <Row k="Tokens in / out" v={`${state.end.usage.inputTokens.toLocaleString()} / ${state.end.usage.outputTokens.toLocaleString()}`} />
                <Row k="Wall clock" v={secs(state.end.durationMs)} />
              </>
            ) : (
              <Row k="Specialist cost so far" v={usd(specialistCost)} />
            )}
          </div>
        ) : (
          <p className="text-xs text-neutral-500">Start a research question to see the live agent trace.</p>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-400">Specialists</h2>
        <div className="space-y-2">
          {props.specialists.map((s) => (
            <AgentCard key={s.key} name={s.displayName} a={state.agents[s.key]} />
          ))}
        </div>
      </section>
    </div>
  );
}

function AgentCard({ name, a }: { name: string; a?: AgentState }) {
  const status = a?.status ?? "idle";
  return (
    <div className={`rounded-md border bg-neutral-900 p-2.5 ${STATUS_STYLE[status]}`}>
      <div className="flex items-center justify-between text-xs">
        <span className="font-medium text-neutral-100">{name}</span>
        <span>
          {status}
          {a && a.attempt > 1 ? ` · attempt ${a.attempt}` : ""}
          {a?.durationMs !== undefined ? ` · ${secs(a.durationMs)}` : ""}
        </span>
      </div>
      {a && a.tools.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[11px] text-neutral-400">
          {a.tools.map((t) => (
            <li key={t.id} className="flex justify-between">
              <span>
                {t.ok === undefined ? "…" : t.ok ? "✓" : "✗"} {t.tool}
              </span>
              {t.latencyMs !== undefined && (
                <span>
                  {t.backend} · {t.latencyMs}ms
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {a?.status === "done" && (
        <div className="mt-1.5 text-[11px] text-neutral-500">
          {usd(a.cost)} · {a.inputTokens + a.outputTokens} tok
          {a.providers.length > 0 && ` · via ${a.providers.join(", ")}`}
          {a.billedTo.length > 0 && (
            <span className={a.billedTo.includes("vercel-credits") ? "text-amber-400" : "text-emerald-500"}>
              {" · billed to "}
              {a.billedTo.map((b) => (b === "aws-byok" ? "AWS (BYOK)" : "Vercel credits")).join(" + ")}
            </span>
          )}
        </div>
      )}
      {(a?.status === "retrying" || a?.status === "failed") && a.lastError && (
        <div className="mt-1.5 truncate text-[11px]" title={a.lastError}>
          {a.lastError}
        </div>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-neutral-500">{k}</span>
      <span className="text-right">{v}</span>
    </div>
  );
}
