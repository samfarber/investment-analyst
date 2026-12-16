/**
 * One specialist = one durable step.
 *
 * REPLACES: a dedicated AgentCore Runtime container per specialist, called by
 * the supervisor with InvokeAgentRuntime (120s read timeout, max_attempts=1).
 * In that design a single slow or throttled specialist failed its slice of the
 * report, and a supervisor crash lost every specialist's finished work.
 *
 * As a workflow step:
 *  - the result is persisted the moment it returns. If the run is interrupted
 *    (crash, deploy, timeout), replay reuses finished specialists instead of
 *    re-running (and re-paying for) them;
 *  - failures retry automatically (maxRetries below) with the run's state intact;
 *  - it runs on Fluid Compute, so the time spent waiting on Bedrock and on the
 *    AWS data Lambdas is not billed as active CPU.
 *
 * DECISION: the specialist's inner tool loop (model <-> AWS tools) lives INSIDE
 * this one step rather than being its own WorkflowAgent with per-tool steps.
 * The inner loop is short (a few calls, seconds) and read-only, so re-running
 * it on retry is cheap and safe. Making every inner tool call its own step would
 * multiply event-log writes ~5x per run for little gain. If a specialist ever gets
 * side-effecting tools (e.g. placing orders), promote it to a nested agent
 * with per-tool steps and idempotency keys.
 */
import { generateText, isStepCount, tool, type ToolSet } from "ai";
import { getStepMetadata } from "workflow";
import { boundResult, openTargetTools, toolBackend } from "@/lib/aws/tools-client";
import { SPECIALISTS, specialistInstructions, type SpecialistKey } from "@/lib/agents/specialists";
import { gatewayCallInfo, gatewayOptions } from "@/lib/models";
import { writeTrace, type Usage } from "./trace";

export type SpecialistInput = {
  agent: SpecialistKey;
  query: string;
  model: string;
  runId: string;
  user: string;
  toolCallId: string;
};

export type SpecialistOutput = {
  analysis: string;
  usage: Usage;
  cost: number;
};

export async function runSpecialist(input: SpecialistInput): Promise<SpecialistOutput> {
  "use step";

  const spec = SPECIALISTS[input.agent];
  const { attempt } = getStepMetadata();
  const started = Date.now();

  await writeTrace({
    type: "specialist-start",
    at: started,
    agent: spec.key,
    query: input.query,
    attempt,
    toolCallId: input.toolCallId,
  });

  try {
    // Demo control: make the first attempt fail to show a durable retry live.
    const chaos = (process.env.CHAOS_FAIL_SPECIALISTS ?? "").split(",").map((s) => s.trim());
    if (attempt === 1 && chaos.includes(spec.key)) {
      throw new Error(`Injected failure for ${spec.displayName} (CHAOS_FAIL_SPECIALISTS)`);
    }

    // Least privilege: open ONLY this specialist's target. With the gateway
    // backend this is an MCP session to AgentCore Gateway, closed in `finally`
    // so a retried attempt never leaks a session.
    const toolset = await openTargetTools(spec.target);
    const backend = toolBackend();
    try {
    const tools = traced(toolset.tools, spec.key, backend);

    const result = await generateText({
      model: input.model,
      instructions: specialistInstructions(spec),
      prompt: input.query,
      tools,
      // Bound cost: the old prompts asked for "max 10 tool calls"; this enforces it.
      stopWhen: isStepCount(6),
      providerOptions: gatewayOptions({ modelId: input.model, runId: input.runId, role: spec.key, user: input.user }),
    });

    const calls = result.steps.map((s) => gatewayCallInfo(s.providerMetadata));
    const usage = {
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
    };
    const cost = calls.reduce((sum, c) => sum + c.cost, 0);

    await writeTrace({
      type: "specialist-end",
      at: Date.now(),
      agent: spec.key,
      usage,
      cost,
      durationMs: Date.now() - started,
      models: [...new Set(result.steps.map((s) => s.response.modelId ?? s.model.modelId))],
      providers: [...new Set(calls.map((c) => c.provider).filter((p): p is string => !!p))],
      billedTo: [...new Set(calls.map((c) => c.billedTo))],
    });

    return { analysis: result.text, usage, cost };
    } finally {
      await toolset.close();
    }
  } catch (err) {
    await writeTrace({ type: "specialist-retry", at: Date.now(), agent: spec.key, attempt, error: String(err).slice(0, 300) });
    throw err; // let the workflow runtime retry
  }
}

/**
 * Wrap every tool so each call is traced (input, latency, outcome) and its
 * result is size-bounded before it reaches the model.
 */
function traced(tools: ToolSet, agent: string, backend: string): ToolSet {
  return Object.fromEntries(
    Object.entries(tools).map(([name, t]) => [
      name,
      tool({
        ...(t as any),
        execute: async (args: unknown, options: any) => {
          const id = options.toolCallId as string;
          const startedAt = Date.now();
          await writeTrace({ type: "tool-call", at: startedAt, agent, tool: name, input: args, id });
          try {
            const { value, isError, preview } = boundResult(await t.execute!(args as never, options));
            await writeTrace({ type: "tool-result", at: Date.now(), agent, tool: name, id, ok: !isError, latencyMs: Date.now() - startedAt, backend, preview });
            return value;
          } catch (err) {
            await writeTrace({ type: "tool-result", at: Date.now(), agent, tool: name, id, ok: false, latencyMs: Date.now() - startedAt, backend, preview: String(err).slice(0, 500) });
            // Rethrow: the AI SDK turns this into a tool-error the model can
            // see and work around, rather than failing the whole specialist.
            throw err;
          }
        },
      }),
    ]),
  ) as ToolSet;
}

// Two retries = three attempts total. A third retry rarely helps when the cause
// is provider-wide (AI Gateway already fails over across providers and models
// inside a single attempt) and only delays the report.
runSpecialist.maxRetries = 2;
