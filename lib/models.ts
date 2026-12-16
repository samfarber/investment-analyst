/**
 * Model catalog + AI Gateway routing policy.
 *
 * The AgentCore version called Bedrock directly through Strands' BedrockModel,
 * so a throttled Bedrock region meant a failed report and "switch model" meant a
 * code change. Here every call goes through AI Gateway, with Bedrock FIRST:
 *
 *  - order: ['bedrock', ...]: with BYOK Bedrock credentials configured in the
 *    Vercel team (AI Gateway -> Bring Your Own Key), requests are served by
 *    the customer's own AWS account: AWS bills the tokens and data placement
 *    stays where it was.
 *
 *  - DECISION (Bedrock-first, not Bedrock-only): if a Bedrock call fails,
 *    AI Gateway may fail over to Anthropic/Vertex on Vercel's keys, billed to
 *    AI Gateway credits. That trades "100% of spend on AWS" for resilience
 *    when Bedrock throttles. The strict alternative is `only: ['bedrock']` plus
 *    "No Fallback to Vercel Keys" in team settings.
 *
 *  - models: [...]: model fallbacks, all of them served by Bedrock, so even a
 *    model-level fallback normally stays on the customer's AWS account.
 *
 *  - user / tags: per-run, per-agent cost attribution in AI Gateway's
 *    reporting, which Finance could not get from the old stack.
 */
export type ModelOption = { id: string; label: string; tier: "supervisor" | "specialist" | "both" };

export const MODELS: ModelOption[] = [
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", tier: "both" },
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", tier: "both" },
  { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5", tier: "supervisor" },
  { id: "amazon/nova-pro", label: "Amazon Nova Pro", tier: "both" },
  { id: "amazon/nova-2-lite", label: "Amazon Nova 2 Lite", tier: "specialist" },
];

export const DEFAULT_SUPERVISOR_MODEL = "anthropic/claude-sonnet-5.5";
// DECISION: specialists default to a smaller model. They do narrow,
// tool-grounded work; the supervisor does the synthesis. This is the same idea
// as the original demo's distillation page, applied as routing.
export const DEFAULT_SPECIALIST_MODEL = "anthropic/claude-haiku-5.5";

// Every model here is served by Bedrock (verified against AI Gateway's
// provider list and the AWS account's model access), so a fallback doesn't
// leave the customer's AWS account. Cross-family fallbacks (Claude -> Nova)
// cover a Claude-wide Bedrock throttle.
const FALLBACKS: Record<string, string[]> = {
  "anthropic/claude-sonnet-5.5": ["anthropic/claude-sonnet-5", "amazon/nova-pro"],
  "anthropic/claude-haiku-5.5": ["anthropic/claude-haiku-4.5", "amazon/nova-2-lite"],
  "anthropic/claude-opus-5.5": ["anthropic/claude-sonnet-5.5", "amazon/nova-pro"],
  "amazon/nova-pro": ["anthropic/claude-haiku-5.5"],
  "amazon/nova-2-lite": ["anthropic/claude-haiku-5.5"],
};

export function isKnownModel(id: unknown): id is string {
  return typeof id === "string" && MODELS.some((m) => m.id === id);
}

export function gatewayOptions(opts: { modelId: string; runId: string; role: string; user?: string }) {
  return {
    gateway: {
      order: ["bedrock", "anthropic", "vertex"], // Bedrock-first; see header
      models: FALLBACKS[opts.modelId] ?? [],
      user: opts.user ?? "demo-user",
      tags: [`run:${opts.runId}`, `agent:${opts.role}`, "app:investment-analyst"],
      // Groups all calls of one run for provider prompt-cache affinity.
      sessionId: opts.runId,
    },
  };
}

export type BilledTo = "aws-byok" | "vercel-credits";

/**
 * Pull what AI Gateway tells us about a call out of providerMetadata.
 *
 * With BYOK, AI Gateway bills nothing (`cost` = "0"): the provider bills the
 * customer directly. But `marketCost` is still populated (list price for the
 * tokens used), so that's what we report as the call's cost. `billedTo` comes
 * from the credential type of the attempt that served the call: "byok" = the
 * customer's AWS account; anything else = Vercel's keys, charged to AI
 * Gateway credits. That second case is a Bedrock-first failover becoming
 * visible on the bill.
 */
export function gatewayCallInfo(providerMetadata: unknown): {
  cost: number;
  billedTo: BilledTo;
  provider?: string;
  generationId?: string;
} {
  const gw = (providerMetadata as { gateway?: Record<string, any> } | undefined)?.gateway;
  const attempt = gw?.routing?.modelAttempts?.at(-1)?.providerAttempts?.at(-1);
  const billed = Number(gw?.cost ?? 0);
  return {
    cost: billed > 0 ? billed : Number(gw?.marketCost ?? 0),
    billedTo: attempt?.credentialType === "byok" ? "aws-byok" : "vercel-credits",
    provider: gw?.routing?.finalProvider ?? gw?.routing?.resolvedProvider,
    generationId: gw?.generationId,
  };
}
