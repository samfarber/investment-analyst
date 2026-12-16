/**
 * The boundary: where the Vercel agents get their tools from.
 *
 *  - `gateway` (production): the customer's AgentCore Gateway on AWS, over MCP.
 *    Tools and schemas are DISCOVERED from the gateway at run time. The
 *    gateway's catalog is generated from lib/aws/tool-contracts.ts at deploy
 *    time (aws/lib/gateway-schema.ts), and it fronts the yfinance Lambdas.
 *
 *  - `mock` (offline dev + evals): the same contracts with a deterministic
 *    in-process stub. No AWS, no network, reproducible numbers.
 *
 * Either way the specialist gets a plain AI SDK ToolSet keyed by short tool
 * name, so nothing downstream knows or cares which backend is in use.
 */
import { tool, type ToolSet } from "ai";
import { openGatewayTarget } from "./gateway-client";
import { mockToolCall } from "./mock-backend";
import { TOOL_CONTRACTS, type ToolTarget } from "./tool-contracts";

export type ToolBackend = "mock" | "gateway";

export function toolBackend(): ToolBackend {
  return process.env.TOOLS_BACKEND === "gateway" ? "gateway" : "mock";
}

export async function openTargetTools(target: ToolTarget): Promise<{ tools: ToolSet; close: () => Promise<void> }> {
  if (toolBackend() === "gateway") return openGatewayTarget(target);

  const contracts = TOOL_CONTRACTS[target] as Record<string, { description: string; input: any }>;
  const tools = Object.fromEntries(
    Object.entries(contracts).map(([name, c]) => [
      name,
      tool({ description: c.description, inputSchema: c.input, execute: (args) => mockToolCall(target, name, args) }),
    ]),
  ) as ToolSet;
  return { tools, close: async () => {} };
}

/** Upper bound on what we hand back to the model (matches the old 10K trace cap). */
export const MAX_RESULT_CHARS = 10_000;

/**
 * Bound a tool result before it enters the model's context. Large yfinance
 * payloads (option chains, statements) would otherwise inflate cost.
 * Handles both MCP results ({ content: [{ type: "text", text }] }) and plain objects.
 */
export function boundResult(result: unknown): { value: unknown; isError: boolean; preview: string } {
  const r = result as { content?: { type: string; text?: string }[]; isError?: boolean };
  if (r && Array.isArray(r.content)) {
    const content = r.content.map((c) =>
      c.type === "text" && c.text && c.text.length > MAX_RESULT_CHARS
        ? { ...c, text: c.text.slice(0, MAX_RESULT_CHARS) + "…[truncated]" }
        : c,
    );
    const text = content.map((c) => c.text ?? "").join("\n");
    // The Lambdas report failures as {"error": ...} payloads, which MCP
    // delivers as successful calls, so detect those too.
    return { value: { ...r, content }, isError: Boolean(r.isError) || /^\s*\{"error"/.test(text), preview: text.slice(0, 2_000) };
  }
  const json = JSON.stringify(result) ?? "null";
  const value = json.length > MAX_RESULT_CHARS ? { truncated: true, preview: json.slice(0, MAX_RESULT_CHARS) } : result;
  return { value, isError: false, preview: json.slice(0, 2_000) };
}
