/**
 * Vercel -> AgentCore Gateway, over MCP.
 *
 * Auth: OAuth2 client_credentials against the customer's Cognito user pool
 * (the same identity layer the original AgentCore deployment used). The access
 * token is cached per function instance until shortly before it expires.
 * Fluid Compute reuses instances across many requests, so in steady state this
 * is roughly one token request per instance per hour, not one per tool call.
 */
import { createMCPClient } from "@ai-sdk/mcp";
import type { ToolSet } from "ai";

const TOOL_DELIMITER = "___"; // gateway names tools "<target>___<tool>"

type Token = { value: string; expiresAt: number };
let token: Token | undefined;
let inflight: Promise<Token> | undefined;

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`TOOLS_BACKEND=gateway requires ${name}`);
  return v;
}

async function fetchToken(): Promise<Token> {
  const basic = Buffer.from(`${env("COGNITO_CLIENT_ID")}:${env("COGNITO_CLIENT_SECRET")}`).toString("base64");
  const res = await fetch(env("COGNITO_TOKEN_URL"), {
    method: "POST",
    headers: { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: env("COGNITO_SCOPE") }),
    redirect: "error",
  });
  if (!res.ok) throw new Error(`Cognito token request failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  // Refresh 2 minutes early so a token never expires mid-run.
  return { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 120) * 1000 };
}

async function accessToken(): Promise<string> {
  if (token && Date.now() < token.expiresAt) return token.value;
  // Coalesce concurrent refreshes: 4 specialists starting together share one request.
  inflight ??= fetchToken().finally(() => (inflight = undefined));
  token = await inflight;
  return token.value;
}

/**
 * Open an MCP session to the gateway and return ONLY the tools of one gateway
 * target, renamed to their short names.
 *
 * Same least-privilege idea as the original `filter_tools_by_names()`: every
 * specialist sees the full catalog on discovery but is handed only its own
 * domain's tools.
 */
export async function openGatewayTarget(target: string): Promise<{ tools: ToolSet; close: () => Promise<void> }> {
  const client = await createMCPClient({
    transport: {
      type: "http",
      url: env("AGENTCORE_GATEWAY_URL"),
      headers: { Authorization: `Bearer ${await accessToken()}` },
      // The URL is our own config, but credentials must never follow a redirect.
      redirect: "error",
    },
  });
  try {
    const all = await client.tools();
    const prefix = `${target}${TOOL_DELIMITER}`;
    const tools = Object.fromEntries(
      Object.entries(all)
        .filter(([name]) => name.startsWith(prefix))
        .map(([name, t]) => [name.slice(prefix.length), t]),
    ) as ToolSet;
    if (Object.keys(tools).length === 0) throw new Error(`Gateway exposes no tools for target "${target}"`);
    return { tools, close: () => client.close() };
  } catch (err) {
    await client.close();
    throw err;
  }
}
