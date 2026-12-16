"use client";

import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import { useEffect, useMemo, useState } from "react";
import { Streamdown } from "streamdown";
import type { ModelOption } from "@/lib/models";
import { TracePanel } from "./trace-panel";
import { useRunTrace } from "./use-run-trace";

type SpecialistMeta = { key: string; toolName: string; displayName: string };

const RUN_KEY = "investment-analyst:active-run";

// Canned prompts so reviewers can try it in one click.
const EXAMPLES = [
  "Compare NVDA and AMD: price momentum, valuation, and risk. Which looks better for a 6-month horizon?",
  "I hold 40% AAPL, 30% MSFT, 30% TLT. How risky is this, and how should I rebalance for max Sharpe given the current macro backdrop?",
  "What is the sentiment and institutional positioning on TSLA right now, and what options strategy fits a neutral view?",
  "Compare SPY, QQQ and SCHD on cost, concentration and risk for a long-term investor.",
];

type Props = {
  models: ModelOption[];
  defaults: { supervisor: string; specialist: string };
  specialists: SpecialistMeta[];
  backend: string;
};

/**
 * Client-only gate: whether to resume a run depends on localStorage, which
 * doesn't exist during server render. Mounting first avoids a hydration
 * mismatch and lets useChat get the correct `resume` flag on its first render.
 */
export function ResearchApp(props: Props) {
  const [stored, setStored] = useState<{ runId?: string } | null>(null);
  useEffect(() => setStored({ runId: localStorage.getItem(RUN_KEY) ?? undefined }), []);
  if (!stored) return null;
  return <ResearchAppInner {...props} initialRunId={stored.runId} />;
}

function ResearchAppInner({ initialRunId, ...props }: Props & { initialRunId?: string }) {
  const [supervisorModel, setSupervisorModel] = useState(props.defaults.supervisor);
  const [specialistModel, setSpecialistModel] = useState(props.defaults.specialist);
  const [input, setInput] = useState("");

  // The run attached to the UI. Seeded from localStorage so a page refresh
  // mid-run reattaches to the SAME durable run instead of starting over.
  const [runId, setRunId] = useState<string | undefined>(initialRunId);

  const transport = useMemo(
    () =>
      new WorkflowChatTransport({
        api: "/api/research",
        maxConsecutiveErrors: 5,
        onChatSendMessage: (response) => {
          const id = response.headers.get("x-workflow-run-id");
          if (id) {
            localStorage.setItem(RUN_KEY, id);
            setRunId(id);
          }
        },
        onChatEnd: () => localStorage.removeItem(RUN_KEY),
        prepareReconnectToStreamRequest: ({ api, ...rest }) => {
          const id = localStorage.getItem(RUN_KEY);
          if (!id) throw new Error("No active run to resume");
          return { ...rest, api: `/api/research/${encodeURIComponent(id)}/stream` };
        },
      }),
    [],
  );

  const { messages, sendMessage, status, error } = useChat({
    transport,
    resume: Boolean(initialRunId),
  });

  const trace = useRunTrace(runId);
  const busy = status === "submitted" || status === "streaming";
  const displayName = (toolName: string) =>
    props.specialists.find((s) => s.toolName === toolName)?.displayName ?? toolName;

  function submit(text: string) {
    if (!text.trim() || busy) return;
    sendMessage({ text }, { body: { supervisorModel, specialistModel } });
    setInput("");
  }

  return (
    <div className="grid h-dvh grid-rows-[auto_1fr] lg:grid-cols-[1fr_420px] lg:grid-rows-[auto_1fr]">
      <header className="col-span-full flex flex-wrap items-center gap-3 border-b border-neutral-800 px-5 py-3">
        <h1 className="text-base font-semibold">Investment Analyst</h1>
        <span className="rounded bg-neutral-800 px-2 py-0.5 text-xs text-neutral-300">
          AI SDK · Workflows · AI Gateway
        </span>
        <span className="rounded bg-amber-900/40 px-2 py-0.5 text-xs text-amber-200">
          data: {props.backend === "gateway" ? "AgentCore Gateway · live Yahoo Finance" : "mock (offline)"}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-3 text-xs">
          <ModelSelect label="Supervisor" value={supervisorModel} onChange={setSupervisorModel} models={props.models} />
          <ModelSelect
            label="Specialists"
            value={specialistModel}
            onChange={setSpecialistModel}
            models={props.models.filter((m) => m.tier !== "supervisor")}
          />
        </div>
      </header>

      <main className="flex min-h-0 flex-col">
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-6">
          {messages.length === 0 && (
            <div className="mx-auto max-w-2xl space-y-3">
              <p className="text-sm text-neutral-400">
                A supervisor delegates to specialist analysts in parallel. Each specialist is a durable step that calls
                financial-data services on AWS. Try one:
              </p>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex}
                  onClick={() => submit(ex)}
                  className="block w-full rounded-lg border border-neutral-800 bg-neutral-900 px-4 py-3 text-left text-sm hover:border-neutral-600"
                >
                  {ex}
                </button>
              ))}
              <p className="pt-2 text-xs text-neutral-500">Research demo, not financial advice.</p>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className="mx-auto max-w-3xl">
              <div className="mb-1 text-xs uppercase tracking-wide text-neutral-500">
                {m.role === "user" ? "You" : "Supervisor"}
              </div>
              <div className="space-y-2">
                {m.parts.map((part, i) => {
                  if (part.type === "text") {
                    return m.role === "user" ? (
                      <p key={i} className="whitespace-pre-wrap">{part.text}</p>
                    ) : (
                      <Streamdown key={i} className="text-sm leading-relaxed">{part.text}</Streamdown>
                    );
                  }
                  // Specialist delegations render as tool parts: tool-<toolName>
                  if (part.type.startsWith("tool-")) {
                    const p = part as { type: string; state: string; input?: { query?: string } };
                    const name = displayName(p.type.slice("tool-".length));
                    const done = p.state === "output-available";
                    return (
                      <div key={i} className="rounded-md border border-neutral-800 bg-neutral-900 px-3 py-2 text-xs">
                        <span className={done ? "text-emerald-400" : "text-sky-400"}>{done ? "✓" : "…"}</span>{" "}
                        <span className="font-medium">{name}</span>
                        {p.input?.query && <span className="text-neutral-400"> · {p.input.query}</span>}
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </div>
          ))}
          {error && <p className="mx-auto max-w-3xl text-sm text-red-400">{error.message}</p>}
          {trace.failed && (
            <p className="mx-auto max-w-3xl text-sm text-red-400">
              The research run failed: {trace.failed.error}
            </p>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(input);
          }}
          className="flex gap-2 border-t border-neutral-800 p-4"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask a research question…"
            className="flex-1 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-2 text-sm outline-none focus:border-neutral-500"
          />
          <button
            disabled={busy || !input.trim()}
            className="rounded-md bg-white px-4 py-2 text-sm font-medium text-black disabled:opacity-40"
          >
            {busy ? "Running…" : "Research"}
          </button>
        </form>
      </main>

      <aside className="min-h-0 overflow-y-auto border-t border-neutral-800 lg:border-l lg:border-t-0">
        <TracePanel state={trace} specialists={props.specialists} runId={runId} />
      </aside>
    </div>
  );
}

function ModelSelect(props: { label: string; value: string; onChange: (v: string) => void; models: ModelOption[] }) {
  return (
    <label className="flex items-center gap-1.5 text-neutral-400">
      {props.label}
      <select
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        className="rounded border border-neutral-700 bg-neutral-900 px-1.5 py-1 text-neutral-100"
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
