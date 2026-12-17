/**
 * The research run: supervisor + specialists as one durable workflow.
 *
 * REPLACES (from the AgentCore stack):
 *  - supervisor-agent container + AgentCore Runtime      -> WorkflowAgent below
 *  - 10 specialist containers + Runtimes                  -> runSpecialist step
 *  - Lambda Function URL streaming proxy (29s APIGW limit)-> durable run stream
 *  - IoT Core MQTT trace topics                           -> namespaced "trace" stream
 *  - AgentCore Memory "last k turns" prepended to prompt  -> full UI message
 *    history from the client, plus the run's event log as the record
 *
 * Determinism: workflow code is replayed from the event log after interruptions,
 * so everything here must be deterministic. All I/O (model calls, AWS calls,
 * stream writes) happens in steps; the running totals below are rebuilt on
 * replay from the persisted step results.
 */
import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, tool, type UIMessage } from "ai";
import { getWorkflowMetadata, getWritable } from "workflow";
import { z } from "zod";
import { SPECIALIST_LIST } from "@/lib/agents/specialists";
import { SUPERVISOR_INSTRUCTIONS } from "@/lib/agents/supervisor";
import { gatewayCallInfo, gatewayOptions } from "@/lib/models";
import { runSpecialist } from "./specialist";
import { closeTrace, emitTrace } from "./trace";

export type ResearchInput = {
  messages: UIMessage[];
  supervisorModel: string;
  specialistModel: string;
  backend: string;
  user: string;
  startedAt: number;
};

export async function researchWorkflow(input: ResearchInput) {
  "use workflow";

  const { workflowRunId: runId } = getWorkflowMetadata();

  await emitTrace({
    type: "run-start",
    at: input.startedAt,
    supervisorModel: input.supervisorModel,
    specialistModel: input.specialistModel,
    backend: input.backend,
  });

  // Accumulated from persisted step results, so it's correct after replay too.
  const totals = { inputTokens: 0, outputTokens: 0, cost: 0, specialists: 0 };

  const specialistTools = Object.fromEntries(
    SPECIALIST_LIST.map((spec) => [
      spec.toolName,
      tool({
        description: spec.description,
        inputSchema: z.object({
          query: z.string().describe("A focused, self-contained question for this specialist, including tickers"),
        }),
        // No "use step" here on purpose: this runs in the workflow and calls
        // the step. That lets us catch a specialist that exhausted its retries
        // and degrade gracefully (same behaviour as the original supervisor)
        // instead of failing the whole report.
        execute: async ({ query }, { toolCallId }) => {
          try {
            const out = await runSpecialist({
              agent: spec.key,
              query,
              model: input.specialistModel,
              runId,
              user: input.user,
              toolCallId,
              runStartedAt: input.startedAt,
            });
            totals.inputTokens += out.usage.inputTokens;
            totals.outputTokens += out.usage.outputTokens;
            totals.cost += out.cost;
            totals.specialists += 1;
            // Only the analysis goes back to the supervisor model; usage/cost
            // stays out of its context window.
            return { analysis: out.analysis };
          } catch (err) {
            await emitTrace({ type: "specialist-failed", at: Date.now(), agent: spec.key, error: String(err).slice(0, 300) });
            return { unavailable: true, reason: `${spec.displayName} unavailable after retries` };
          }
        },
      }),
    ]),
  );

  const supervisor = new WorkflowAgent({
    model: input.supervisorModel,
    instructions: SUPERVISOR_INSTRUCTIONS,
    tools: specialistTools,
    // Specialists don't need the conversation (they get a focused query), and
    // excluding it keeps each step's persisted input small.
    includeMessagesInToolExecution: false,
    providerOptions: gatewayOptions({ modelId: input.supervisorModel, runId, role: "supervisor", user: input.user }),
  });

  // A failed run must still close the trace stream; otherwise every client
  // watching it hangs until the function's maxDuration. The failure is
  // reported on the trace channel so the UI can say WHY the report is empty.
  let result: Awaited<ReturnType<typeof supervisor.stream>>;
  try {
    result = await supervisor.stream({
      messages: await convertToModelMessages(input.messages),
      writable: getWritable<ModelCallStreamPart>(),
      // delegate -> (optional follow-up delegation) -> synthesize. Hard cap so a
      // looping model can't run up cost.
      stopWhen: isStepCount(4),
    });
    // stream() can also resolve (rather than throw) with the model stream's error.
    if (result.error) throw result.error;
  } catch (err) {
    await emitTrace({ type: "run-failed", at: Date.now(), error: describeError(err) });
    await closeTrace();
    throw err; // keep the run marked failed in Workflow observability
  }

  const supervisorCost = result.steps.reduce((sum, s) => sum + gatewayCallInfo(s.providerMetadata).cost, 0);

  await emitTrace({
    type: "run-end",
    at: Date.now(),
    usage: {
      inputTokens: totals.inputTokens + (result.totalUsage.inputTokens ?? 0),
      outputTokens: totals.outputTokens + (result.totalUsage.outputTokens ?? 0),
    },
    cost: totals.cost + supervisorCost,
    durationMs: Date.now() - input.startedAt,
    specialists: totals.specialists,
  });
  await closeTrace();

  return { runId, cost: totals.cost + supervisorCost };
}

/** Short, user-safe description: first line of the message, no stack. */
function describeError(err: unknown): string {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return msg.split("\n")[0].slice(0, 300);
}
