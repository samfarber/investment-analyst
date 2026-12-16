/**
 * Supervisor delegation eval.
 *
 *   npm run eval                     # default supervisor model
 *   npm run eval -- anthropic/claude-haiku-5.5
 *
 * DECISION: this evaluates the supervisor's ROUTING (which specialists it
 * calls), not report prose. Routing is where a model swap silently changes
 * behaviour and cost: a model that calls 8 specialists for a 2-specialist
 * question doubles spend. Specialists are stubbed, so each case is one cheap
 * model call, deterministic enough to run as a regression check on every
 * model change before promoting it.
 *
 * Needs AI_GATEWAY_API_KEY (or `vercel env pull` OIDC token) in the env.
 */
import { generateText, tool } from "ai";
import { z } from "zod";
import { SPECIALIST_LIST, type SpecialistKey } from "@/lib/agents/specialists";
import { SUPERVISOR_INSTRUCTIONS } from "@/lib/agents/supervisor";
import { DEFAULT_SUPERVISOR_MODEL, gatewayCallInfo } from "@/lib/models";
import { CASES } from "./cases";

const model = process.argv[2] ?? DEFAULT_SUPERVISOR_MODEL;

async function runCase(prompt: string) {
  const called = new Set<SpecialistKey>();
  const tools = Object.fromEntries(
    SPECIALIST_LIST.map((s) => [
      s.toolName,
      tool({
        description: s.description,
        inputSchema: z.object({ query: z.string() }),
        execute: async () => {
          called.add(s.key);
          return { analysis: `(stub) ${s.displayName} findings.` };
        },
      }),
    ]),
  );
  // One step = the delegation decision only. We don't need the synthesis.
  const res = await generateText({ model, instructions: SUPERVISOR_INSTRUCTIONS, prompt, tools });
  return { called, cost: gatewayCallInfo(res.finalStep?.providerMetadata ?? res.steps.at(-1)?.providerMetadata).cost };
}

let passed = 0;
let totalCost = 0;
for (const c of CASES) {
  const { called, cost } = await runCase(c.prompt);
  totalCost += cost;
  const missing = c.must.filter((k) => !called.has(k));
  const extra = c.mustNot.filter((k) => called.has(k));
  const ok = missing.length === 0 && extra.length === 0;
  if (ok) passed++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${c.id.padEnd(20)} called=[${[...called].join(",")}]` +
      (missing.length ? ` missing=[${missing}]` : "") +
      (extra.length ? ` unwanted=[${extra}]` : ""),
  );
}
console.log(`\n${model}: ${passed}/${CASES.length} passed, eval cost $${totalCost.toFixed(4)}`);
process.exit(passed === CASES.length ? 0 : 1);
