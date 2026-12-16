import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse, type UIMessage } from "ai";
import { start } from "workflow/api";
import { toolBackend } from "@/lib/aws/tools-client";
import { DEFAULT_SPECIALIST_MODEL, DEFAULT_SUPERVISOR_MODEL, isKnownModel } from "@/lib/models";
import { researchWorkflow } from "@/workflows/research/workflow";

// This route only starts the run and relays its stream; the work itself runs
// in workflow steps. If this function dies, the run continues and the client
// reconnects through /api/research/[runId]/stream.
export const maxDuration = 300;

const MAX_MESSAGES = 20;
const MAX_CHARS = 4_000;

export async function POST(req: Request) {
  const body = (await req.json()) as {
    messages?: UIMessage[];
    supervisorModel?: string;
    specialistModel?: string;
  };

  // Basic abuse limits for a public demo; production would sit behind Vercel
  // WAF rate limiting + BotID and real auth.
  const messages = (body.messages ?? []).slice(-MAX_MESSAGES);
  const last = messages.at(-1);
  const lastText = last?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
  if (!last || last.role !== "user" || !lastText.trim()) {
    return Response.json({ error: "Send a user message" }, { status: 400 });
  }
  if (lastText.length > MAX_CHARS) {
    return Response.json({ error: `Message too long (max ${MAX_CHARS} chars)` }, { status: 400 });
  }

  // Allowlist models: the client must not be able to route to arbitrary
  // (expensive) models through our gateway credentials.
  const supervisorModel = isKnownModel(body.supervisorModel) ? body.supervisorModel : DEFAULT_SUPERVISOR_MODEL;
  const specialistModel = isKnownModel(body.specialistModel) ? body.specialistModel : DEFAULT_SPECIALIST_MODEL;

  const run = await start(researchWorkflow, [
    {
      messages,
      supervisorModel,
      specialistModel,
      backend: toolBackend(),
      user: "demo-user",
      startedAt: Date.now(),
    },
  ]);

  return createUIMessageStreamResponse({
    stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()),
    headers: { "x-workflow-run-id": run.runId },
  });
}
