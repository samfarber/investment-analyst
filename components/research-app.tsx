"use client";

import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import type { UIMessage } from "ai";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Streamdown } from "streamdown";
import { activeRun, clearChat, loadChat, newChatId, saveChat, type StoredChat, type Turn } from "@/lib/chat-storage";
import type { ModelOption } from "@/lib/models";
import { TracePanel } from "./trace-panel";
import { useRunTrace } from "./use-run-trace";

type SpecialistMeta = { key: string; toolName: string; displayName: string };

type Props = {
  models: ModelOption[];
  defaults: { supervisor: string; specialist: string };
  specialists: SpecialistMeta[];
  backend: string;
};

// Example questions, framed by what the analyst gets, so a first-time visitor
// can try the product in one click without reading anything first.
const EXAMPLES = [
  {
    title: "Head-to-head stock comparison",
    blurb: "Momentum, valuation and risk, side by side",
    prompt: "Compare NVDA and AMD: price momentum, valuation, and risk. Which looks better for a 6-month horizon?",
  },
  {
    title: "Portfolio health check",
    blurb: "Risk, diversification and a rebalance plan",
    prompt:
      "I hold 40% AAPL, 30% MSFT, 30% TLT. How risky is this, and how should I rebalance for max Sharpe given the current macro backdrop?",
  },
  {
    title: "Positioning and an options idea",
    blurb: "Sentiment, institutions and a strategy",
    prompt: "What is the sentiment and institutional positioning on TSLA right now, and what options strategy fits a neutral view?",
  },
  {
    title: "ETF shortlist",
    blurb: "Cost, concentration and risk compared",
    prompt: "Compare SPY, QQQ and SCHD on cost, concentration and risk for a long-term investor.",
  },
];

/**
 * Client-only bootstrap: the saved conversation and the active run live in
 * localStorage, which doesn't exist during server render. Mounting first avoids
 * a hydration mismatch. `key` remounts the chat for "New chat".
 */
export function ResearchApp(props: Props) {
  const [boot, setBoot] = useState<{ chat: StoredChat; resumeRunId?: string; key: number } | null>(null);

  useEffect(() => {
    const chat = loadChat();
    let resumeRunId = activeRun.get();
    // Only resume if the last saved message is the user's question; if the answer
    // was already saved, the run finished and resuming would duplicate it.
    if (resumeRunId && chat.messages.at(-1)?.role !== "user") {
      activeRun.clear();
      resumeRunId = undefined;
    }
    setBoot({ chat, resumeRunId, key: 0 });
  }, []);

  const newChat = useCallback(() => {
    clearChat();
    setBoot((b) => ({ chat: { id: newChatId(), messages: [], turns: [] }, resumeRunId: undefined, key: (b?.key ?? 0) + 1 }));
  }, []);

  if (!boot) return null;
  return <Chat key={boot.key} {...props} initial={boot.chat} resumeRunId={boot.resumeRunId} onNewChat={newChat} />;
}

function Chat({
  initial,
  resumeRunId,
  onNewChat,
  ...props
}: Props & { initial: StoredChat; resumeRunId?: string; onNewChat: () => void }) {
  const [supervisorModel, setSupervisorModel] = useState(props.defaults.supervisor);
  const [specialistModel, setSpecialistModel] = useState(props.defaults.specialist);
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>(initial.turns);
  const [selectedTurn, setSelectedTurn] = useState(Math.max(0, initial.turns.length - 1));
  const [panelOpen, setPanelOpen] = useState(false);
  const [stopped, setStopped] = useState<Set<string>>(new Set());

  // The panel starts open on wide screens and closed on small ones.
  useEffect(() => setPanelOpen(window.matchMedia("(min-width: 1024px)").matches), []);

  const transport = useMemo(
    () =>
      new WorkflowChatTransport({
        api: "/api/research",
        maxConsecutiveErrors: 5,
        onChatSendMessage: (response) => {
          const id = response.headers.get("x-workflow-run-id");
          if (!id) return;
          activeRun.set(id);
          // The new question is the next turn: record its run (an effect selects it).
          setTurns((t) => [...t, { runId: id }]);
        },
        onChatEnd: () => activeRun.clear(),
        prepareReconnectToStreamRequest: ({ api, ...rest }) => {
          const id = activeRun.get();
          if (!id) throw new Error("No active run to resume");
          return { ...rest, api: `/api/research/${encodeURIComponent(id)}/stream` };
        },
      }),
    [],
  );

  const { messages, sendMessage, status, error, stop } = useChat({
    id: initial.id,
    messages: initial.messages,
    transport,
    resume: Boolean(resumeRunId),
  });

  const busy = status === "submitted" || status === "streaming";

  // Persist the conversation. While a run is in flight, save everything EXCEPT
  // the half-written answer: the user's question survives a refresh, and the
  // answer comes back by resuming the run instead of being duplicated.
  useEffect(() => {
    const last = messages.at(-1);
    const toSave = busy && last?.role === "assistant" ? messages.slice(0, -1) : messages;
    saveChat({ id: initial.id, messages: toSave, turns });
  }, [messages, busy, turns, initial.id]);

  // When a new turn starts, show its trace.
  const turnCount = useRef(turns.length);
  useEffect(() => {
    if (turns.length > turnCount.current) setSelectedTurn(turns.length - 1);
    turnCount.current = turns.length;
  }, [turns.length]);

  const selectedRunId = turns[selectedTurn]?.runId;
  const trace = useRunTrace(selectedRunId);

  // --- auto-scroll: jump to each new question, then follow the answer while it
  // streams, unless the user has scrolled up to read something.
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const scrollToBottom = (smooth = true) =>
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  useEffect(() => {
    if (stickToBottom.current) scrollToBottom(status !== "streaming");
  }, [messages, status]);

  function submit(text: string) {
    if (!text.trim() || busy) return;
    stickToBottom.current = true;
    sendMessage({ text }, { body: { supervisorModel, specialistModel } });
    setInput("");
  }

  function onStop() {
    // Stop the browser stream AND the server-side run (see the cancel route):
    // the run is durable and would otherwise keep running and costing money.
    const runId = activeRun.get() ?? turns.at(-1)?.runId;
    stop();
    activeRun.clear();
    if (runId) {
      setStopped((s) => new Set(s).add(runId));
      void fetch(`/api/research/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
    }
  }

  const displayName = (toolName: string) => props.specialists.find((s) => s.toolName === toolName)?.displayName ?? toolName;

  // Assistant message -> its turn index (the number of questions asked before it, minus one).
  const turnOf = (index: number) => messages.slice(0, index).filter((m) => m.role === "user").length - 1;

  const showTraceFor = (turn: number) => {
    setSelectedTurn(turn);
    setPanelOpen(true);
  };

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center gap-3 border-b border-neutral-200 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-neutral-900 text-xs font-bold text-white">IA</div>
          <div className="leading-tight">
            <h1 className="text-sm font-semibold">Investment Analyst</h1>
            <p className="hidden text-xs text-neutral-500 sm:block">Research reports from a team of AI analysts</p>
          </div>
        </div>
        <div className="ml-auto flex items-center gap-2">
          {messages.length > 0 && (
            <button
              onClick={onNewChat}
              disabled={busy}
              className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium hover:bg-neutral-50 disabled:opacity-40"
            >
              New chat
            </button>
          )}
          <button
            onClick={() => setPanelOpen((o) => !o)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
              panelOpen ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-200 hover:bg-neutral-50"
            }`}
          >
            Under the hood
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
            }}
            className="scroll-slim flex-1 overflow-y-auto"
          >
            <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
              {messages.length === 0 ? (
                <Landing onPick={submit} />
              ) : (
                <div className="space-y-8">
                  {messages.map((m, i) =>
                    m.role === "user" ? (
                      <UserBubble key={m.id} message={m} />
                    ) : (
                      <Answer
                        key={m.id}
                        message={m}
                        displayName={displayName}
                        streaming={busy && i === messages.length - 1}
                        stopped={stopped.has(turns[turnOf(i)]?.runId ?? "")}
                        onShowTrace={turns[turnOf(i)] ? () => showTraceFor(turnOf(i)) : undefined}
                      />
                    ),
                  )}
                  {status === "submitted" && messages.at(-1)?.role === "user" && <Thinking />}
                  {error && (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error.message}</p>
                  )}
                  {trace.failed && selectedTurn === turns.length - 1 && (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                      The research run failed: {trace.failed.error}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          <Composer value={input} onChange={setInput} onSubmit={() => submit(input)} onStop={onStop} busy={busy} />
        </main>

        {panelOpen && (
          <aside className="fixed inset-0 z-20 bg-white lg:static lg:z-auto lg:w-[400px] lg:shrink-0 lg:border-l lg:border-neutral-200">
            <TracePanel
              state={trace}
              specialists={props.specialists}
              runId={selectedRunId}
              turnIndex={selectedTurn}
              turnCount={turns.length}
              onSelectTurn={setSelectedTurn}
              models={props.models}
              supervisorModel={supervisorModel}
              specialistModel={specialistModel}
              onSupervisorModel={setSupervisorModel}
              onSpecialistModel={setSpecialistModel}
              modelsLocked={busy}
              backend={props.backend}
              onClose={() => setPanelOpen(false)}
            />
          </aside>
        )}
      </div>
    </div>
  );
}

function Landing({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="pt-4 sm:pt-10">
      <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">Research a market question in under a minute.</h2>
      <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-neutral-600">
        Ask about a stock, a portfolio or an ETF. A team of AI analysts covering markets, risk, fundamentals, sentiment,
        options, ETFs and more pulls <strong className="font-medium text-neutral-900">live market data</strong> and writes
        you one sourced report.
      </p>

      <ul className="mt-6 grid gap-3 text-sm sm:grid-cols-3">
        {[
          ["A report you can use", "A summary first, then each analyst's findings and the risks, with the data sources listed."],
          ["Specialists in parallel", "Only the analysts your question needs, all working at once, so answers take seconds, not days."],
          ["Nothing hidden", "Open “Under the hood” to see every data call, timing and cost as it happens."],
        ].map(([t, d]) => (
          <li key={t} className="rounded-xl border border-neutral-200 p-3.5">
            <p className="font-medium">{t}</p>
            <p className="mt-1 text-xs leading-relaxed text-neutral-500">{d}</p>
          </li>
        ))}
      </ul>

      <h3 className="mt-10 text-xs font-medium uppercase tracking-wide text-neutral-500">Try an example</h3>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {EXAMPLES.map((ex) => (
          <button
            key={ex.title}
            onClick={() => onPick(ex.prompt)}
            className="group rounded-xl border border-neutral-200 p-4 text-left transition hover:border-neutral-400 hover:shadow-sm"
          >
            <p className="text-sm font-medium">{ex.title}</p>
            <p className="mt-0.5 text-xs text-neutral-500">{ex.blurb}</p>
            <p className="mt-3 line-clamp-2 text-xs text-neutral-400 group-hover:text-neutral-600">“{ex.prompt}”</p>
          </button>
        ))}
      </div>
      <p className="mt-8 text-xs text-neutral-400">Research tool, not financial advice. Data from Yahoo Finance may be delayed.</p>
    </div>
  );
}

function UserBubble({ message }: { message: UIMessage }) {
  const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-neutral-100 px-4 py-2.5 text-[15px]">{text}</p>
    </div>
  );
}

function Answer({
  message,
  displayName,
  streaming,
  stopped,
  onShowTrace,
}: {
  message: UIMessage;
  displayName: (toolName: string) => string;
  streaming: boolean;
  stopped: boolean;
  onShowTrace?: () => void;
}) {
  // Specialist delegations arrive as tool parts (tool-<toolName>); show them as a
  // compact "consulting" row above the report instead of inline noise.
  const delegations = message.parts.filter((p) => p.type.startsWith("tool-")) as unknown as {
    type: string;
    toolCallId: string;
    state: string;
  }[];
  const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");

  return (
    <div>
      {delegations.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-neutral-500">Consulted</span>
          {delegations.map((d) => {
            const done = d.state === "output-available";
            return (
              <span
                key={d.toolCallId}
                className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 px-2.5 py-0.5 text-xs"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${done ? "bg-emerald-500" : "animate-pulse bg-blue-500"}`} />
                {displayName(d.type.slice("tool-".length))}
              </span>
            );
          })}
        </div>
      )}
      {text ? (
        <Streamdown className="report text-[15px] text-neutral-800">{text}</Streamdown>
      ) : (
        streaming && <p className="text-sm text-neutral-500">The analysts are gathering data…</p>
      )}
      <div className="mt-3 flex items-center gap-3 text-xs text-neutral-400">
        {stopped && <span className="rounded bg-neutral-100 px-1.5 py-0.5 text-neutral-600">Stopped</span>}
        {onShowTrace && (
          <button onClick={onShowTrace} className="hover:text-neutral-700 hover:underline">
            How this answer was made →
          </button>
        )}
      </div>
    </div>
  );
}

function Thinking() {
  return (
    <div className="flex items-center gap-2 text-sm text-neutral-500">
      <span className="h-2 w-2 animate-pulse rounded-full bg-neutral-400" />
      Planning which analysts to consult…
    </div>
  );
}

function Composer(props: { value: string; onChange: (v: string) => void; onSubmit: () => void; onStop: () => void; busy: boolean }) {
  return (
    <div className="border-t border-neutral-200 bg-white px-4 py-3 sm:px-6">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          props.onSubmit();
        }}
        className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-2xl border border-neutral-300 bg-white p-2 shadow-sm focus-within:border-neutral-500"
      >
        <textarea
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              props.onSubmit();
            }
          }}
          rows={1}
          placeholder="Ask about a stock, portfolio or ETF…"
          className="max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] outline-none placeholder:text-neutral-400"
        />
        {props.busy ? (
          <button
            type="button"
            onClick={props.onStop}
            className="flex h-9 items-center gap-1.5 rounded-xl bg-neutral-900 px-3 text-xs font-medium text-white hover:bg-neutral-700"
          >
            <span className="h-2.5 w-2.5 rounded-[2px] bg-white" /> Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={!props.value.trim()}
            className="h-9 rounded-xl bg-neutral-900 px-4 text-xs font-medium text-white hover:bg-neutral-700 disabled:opacity-30"
          >
            Research
          </button>
        )}
      </form>
      <p className="mx-auto mt-1.5 max-w-3xl text-center text-[11px] text-neutral-400">
        Enter to send · Shift+Enter for a new line · Research, not financial advice
      </p>
    </div>
  );
}
