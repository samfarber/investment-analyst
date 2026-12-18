/**
 * Trace event contract shared by the workflow (writer), the SSE route and the
 * browser (readers). Kept free of "use step"/"use workflow" code so route
 * handlers and client components can import it without pulling in step code.
 */
export const TRACE_NAMESPACE = "trace";

export type Usage = { inputTokens: number; outputTokens: number };

export type TraceEvent =
  | { type: "run-start"; at: number; supervisorModel: string; specialistModel: string; backend: string }
  | { type: "specialist-start"; at: number; agent: string; query: string; attempt: number; toolCallId: string }
  | { type: "tool-call"; at: number; agent: string; tool: string; input: unknown; id: string }
  | { type: "tool-result"; at: number; agent: string; tool: string; id: string; ok: boolean; latencyMs: number; backend: string; preview: string }
  | { type: "specialist-retry"; at: number; agent: string; attempt: number; error: string }
  | { type: "specialist-end"; at: number; agent: string; usage: Usage; cost: number; durationMs: number; models: string[]; providers: string[]; billedTo: string[] }
  | { type: "specialist-failed"; at: number; agent: string; error: string }
  | { type: "run-failed"; at: number; error: string }
  | { type: "run-cancelled"; at: number }
  | { type: "run-end"; at: number; usage: Usage; cost: number; durationMs: number; specialists: number };
