/**
 * Model catalog + AI Gateway routing policy.
 *
 * The AgentCore version called Bedrock directly through Strands' BedrockModel,
 * so "switch model" meant "switch to another Bedrock model", and a throttled
 * Bedrock region meant a failed report. Here every call goes through AI
 * Gateway:
 *
 *  - order: ['bedrock', ...]: Bedrock stays the PRIMARY provider for Claude,
 *    so spend keeps landing on the customer's AWS commitment (with BYOK Bedrock
 *    credentials configured in the Vercel team) and data placement stays the same.
 *  - models: [...]: if every provider for the primary model fails, fall back
 *    to a different model instead of failing the run.
 *  - user / tags: per-run, per-feature cost attribution in AI Gateway's
 *    reporting, which Finance could not get from the old stack.
 */
export type ModelOption = { id: string; label: string; tier: "supervisor" | "specialist" | "both" };

export const MODELS: ModelOption[] = [
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", tier: "both" },
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", tier: "both" },
  { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5", tier: "supervisor" },
  { id: "amazon/nova-pro", label: "Amazon Nova Pro", tier: "both" },
  { id: "google/gemini-3-flash", label: "Gemini 3 Flash", tier: "both" },
];

export const DEFAULT_SUPERVISOR_MODEL = "anthropic/claude-sonnet-5.5";
// DECISION: specialists default to a smaller model. They do narrow,
// tool-grounded work; the supervisor does the synthesis. This is the same idea
// as the original demo's distillation page, applied as routing.
export const DEFAULT_SPECIALIST_MODEL = "anthropic/claude-haiku-5.5";

const FALLBACKS: Record<string, string[]> = {
  "anthropic/claude-sonnet-5.5": ["anthropic/claude-sonnet-5", "google/gemini-3-flash"],
  "anthropic/claude-haiku-5.5": ["anthropic/claude-haiku-4.5", "google/gemini-3-flash"],
  "anthropic/claude-opus-5.5": ["anthropic/claude-sonnet-5.5"],
  "amazon/nova-pro": ["anthropic/claude-haiku-5.5"],
  "google/gemini-3-flash": ["anthropic/claude-haiku-5.5"],
};

export function isKnownModel(id: unknown): id is string {
  return typeof id === "string" && MODELS.some((m) => m.id === id);
}

export function gatewayOptions(opts: { modelId: string; runId: string; role: string; user?: string }) {
  return {
    gateway: {
      order: ["bedrock", "anthropic", "vertex"],
      models: FALLBACKS[opts.modelId] ?? [],
      user: opts.user ?? "demo-user",
      tags: [`run:${opts.runId}`, `agent:${opts.role}`, "app:investment-analyst"],
      // Groups all calls of one run for provider prompt-cache affinity.
      sessionId: opts.runId,
    },
  };
}

/** Pull what AI Gateway tells us about a call out of providerMetadata. */
export function gatewayCallInfo(providerMetadata: unknown): { cost: number; provider?: string; generationId?: string } {
  const gw = (providerMetadata as { gateway?: Record<string, any> } | undefined)?.gateway;
  return {
    cost: gw?.cost ? Number(gw.cost) : 0,
    provider: gw?.routing?.finalProvider ?? gw?.routing?.resolvedProvider,
    generationId: gw?.generationId,
  };
}
