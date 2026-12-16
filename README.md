# Investment Analyst on Vercel AI

A multi-agent investment research assistant. A supervisor delegates to up to 10 specialist analysts in parallel; specialists pull financial data from services that **stay on AWS** and the supervisor synthesizes a report.

This is a migration of the agent layer of an existing Amazon Bedrock AgentCore application to **Vercel AI SDK + Vercel Workflows + AI Gateway**, keeping the data services and Bedrock on AWS.

> Research demo, not financial advice. With `TOOLS_BACKEND=mock` all market data is simulated, and the UI labels it as simulated.

---

## 1. Problem statement

**Customer scenario.** An investment research team runs a multi-agent assistant on AWS: a Strands supervisor plus 10 specialist agents on Amazon Bedrock AgentCore, financial-data tools as Lambdas behind AgentCore Gateway (MCP), AgentCore Memory, and a React SPA on CloudFront/S3.

**Where it hurts:**

| Friction | Root cause in current stack | Business consequence |
|---|---|---|
| **Fragile long runs** | Supervisor calls each specialist with `InvokeAgentRuntime` (120s read timeout, `max_attempts=1`). No checkpoint of finished specialists. | One throttled specialist or a supervisor restart loses the report; analysts re-run it and pay for every model call twice. |
| **Operational surface** | 11 ARM64 containers, 11 runtimes, 11 memories, plus IoT Core (MQTT + Cognito Identity Pool + IoT policy) only to stream trace events, plus a Lambda Function URL only to get around API Gateway's 29s limit. | Every agent change is a container build and deploy, and there are four systems to keep working just to show progress. |
| **Single model path** | Strands `BedrockModel` straight to one Bedrock region. README already warns about throttling. | A Bedrock throttle or regional issue means an outage. Switching to another model or provider means a code change. |
| **No cost attribution** | Token usage is logged but not priced per run or per agent. | Finance can't answer "what does a research report cost?" or "which agent drives spend?" |

## 2. Architecture

**Vercel role: Augment + Connect.** Vercel takes over the application and agent layer. AWS keeps the data and the model commitment.

```
            ┌──────────────────────────── Vercel ─────────────────────────────┐
 Browser ── │ Next.js app (static shell)                                      │
  useChat + │  POST /api/research ─ start() ─▶ researchWorkflow  ("use workflow")
  Workflow  │  GET  /api/research/:run/stream  ◀─ durable report stream        │
  Chat      │  GET  /api/research/:run/trace   ◀─ durable "trace" namespace    │
  Transport │                                                                 │
            │   WorkflowAgent (supervisor) ──tool──▶ runSpecialist ("use step") × N, parallel
            │        │                                   │  generateText + AWS tools
            │        └──────── AI Gateway ◀──────────────┘  (order: bedrock → anthropic → vertex,
            │                     │                           model fallbacks, user/tags)   │
            └─────────────────────┼──────────────────────────────┬───────────────────────────┘
                                  │                              │ Vercel OIDC → STS AssumeRoleWithWebIdentity
                                  ▼                              ▼ lambda:InvokeFunction only
                       ┌──────────── AWS (stays) ──────────────────────────────┐
                       │ Amazon Bedrock (primary provider, BYOK)               │
                       │ Financial-data Lambdas (yfinance etc.), UNCHANGED      │
                       │   market-insights · risk-analysis · sentiment-analysis │
                       │   financial-statement · options-analysis · …          │
                       └────────────────────────────────────────────────────────┘
```

**What moves to Vercel and what it replaces**

| Old (AWS) | New (Vercel) |
|---|---|
| Supervisor container + AgentCore Runtime | `WorkflowAgent` in `workflows/research/workflow.ts` |
| 10 specialist containers + Runtimes | One durable step, `runSpecialist`, parameterized by `lib/agents/specialists.ts` |
| Lambda Function URL streaming proxy | Durable run stream + `WorkflowChatTransport` (resumable) |
| IoT Core MQTT trace topics + Identity Pool | Namespaced `trace` stream on the same run, served as SSE |
| Strands `BedrockModel` (one provider) | AI Gateway with Bedrock first, provider + model failover |
| AgentCore Memory (last-k turns prepended) | Client-held UI message history; the run's event log is the durable record |
| CloudFront + S3 + CodeBuild for the SPA | Next.js on Vercel (preview deployments per PR) |

**What stays on AWS, and why**

- **Financial-data Lambdas.** They hold the domain logic (yfinance, pandas, cvxopt optimization) and work. Rewriting them adds risk and no value. The tool contracts in `lib/aws/tool-contracts.ts` mirror their schemas 1:1, so they run unmodified.
- **Amazon Bedrock**, as the primary model provider behind AI Gateway (`order: ['bedrock', …]`, BYOK). This keeps spend on the existing AWS commitment and keeps the current data-placement decision.
- **AgentCore Gateway (optional).** This demo calls the Lambdas directly with IAM, which removes a hop and a Cognito client-credentials flow. If other agents rely on the gateway as the governed tool catalog, `lib/aws/tools-client.ts` can switch to an MCP client pointed at it, with the same contracts.

## 3. Vercel choices

| Primitive | Why | Trade-off accepted |
|---|---|---|
| **AI SDK** (`WorkflowAgent`, `generateText`, `useChat`) | One typed agent and tool model for supervisor and specialists. Streaming UI is built in. Specialists become config instead of containers. | Specialists share one runtime, so isolation is per tool allowlist (enforced in code), not per container. |
| **Vercel Workflows** | Each specialist is a durable step: its result persists as soon as it finishes, failures retry (`maxRetries = 2`), and a crash or deploy mid-run resumes without redoing finished specialists. Streams are durable and resumable. | Workflow code must be deterministic. Each specialist's inner tool loop re-runs as a unit on retry (fine, because it is read-only). |
| **AI Gateway** | Bedrock stays primary, with automatic provider and model failover. Models switch with a dropdown and no code change. `user`/`tags` give per-run and per-agent cost reporting, and `providerMetadata.gateway.cost` is surfaced live in the UI. | One more network hop. BYOK Bedrock credentials must be configured in the Vercel team. |
| **Fluid Compute** (default) | The workload is mostly waiting on models and Lambdas, and active-CPU pricing doesn't bill that idle time. Specialists run concurrently on shared instances. | None for this workload. |

## 4. Working demo

- **URL:** _TBD after `vercel deploy`_
- **Repo:** _TBD (public, full history)_
- **Try it:** click one of the canned prompts on the home page. No login needed.
- **Show durability live:** set `CHAOS_FAIL_SPECIALISTS=risk` in the deployment's env. The Risk Analyst's first attempt throws, the trace panel shows `retrying` → `attempt 2` → `done`, and the report still completes. You can also refresh the page mid-run: it reattaches to the same run and replays both streams.
- **Show failover:** switch the supervisor or specialist model in the header. Per-specialist cards show which provider AI Gateway actually routed to.

### Run locally

```bash
npm install
cp .env.example .env.local    # set AI_GATEWAY_API_KEY, or: vercel link && vercel env pull
npm run dev                   # http://localhost:3000
npx workflow web              # local run inspector: steps, retries, inputs/outputs
```

### Point at the real AWS Lambdas

1. In the AWS project, create an IAM OIDC identity provider for Vercel (`https://oidc.vercel.com/<team-slug>`) and a role trusting it, with `lambda:InvokeFunction` on the data functions only.
2. Set `TOOLS_BACKEND=lambda`, `AWS_ROLE_ARN`, `AWS_REGION`, `AWS_TOOL_FUNCTIONS` (see `.env.example`).
3. No code change. The event and ClientContext shape matches what AgentCore Gateway sends.

## 5. Rollout plan

1. **Preview.** Every PR gets a preview deployment with `TOOLS_BACKEND=mock` and eval checks (`npm run eval`) against the preview's model config.
2. **Validation.** Point a preview at the real Lambdas (`TOOLS_BACKEND=lambda`, staging role). Shadow-compare 20 real analyst questions against the AgentCore stack: delegation choices, report completeness, cost, and p95 latency.
3. **Canary.** Rolling Release at 10% → 50% of analysts. The AgentCore stack stays live. Watch run failure rate, retries per run, cost per run (AI Gateway reporting by `run:` and `agent:` tags), and the provider failover rate.
4. **Cutover.** 100% on Vercel. Keep the AgentCore runtimes deployed but idle for one release cycle.
5. **Rollback.** Instant rollback to the previous Vercel deployment. Full rollback means switching the DNS/proxy back to CloudFront, since nothing on AWS was changed or removed.

## 6. Success measures

| Measure | Baseline (AgentCore) | Target |
|---|---|---|
| Reports lost to a specialist or supervisor failure | Whole report fails | < 1% of runs; failed specialists retried or degraded, never the whole run |
| Re-paid model calls after a crash or deploy | All of them | Zero for finished specialists |
| Deployables to change one specialist | 1 container image + runtime | 1 config entry, preview-deployed per PR |
| Infra components for streaming and trace | Lambda URL + IoT Core + Identity Pool | 0 extra (part of the run) |
| Cost per report | Not measured | Live per run and per agent; target −30% by routing specialists to a smaller model |
| Model or provider switch | Code change + redeploy | Dropdown or config; eval gate before promotion |

## 7. Known limitations and risks

- **Mock data by default.** The public demo uses a deterministic mock with the exact Lambda contract, so there's no dependency on a live AWS deployment or yfinance rate limits.
- **No per-specialist follow-up chat yet.** The old stack let you chat with a single specialist through its own AgentCore Memory. The equivalent here is a follow-up workflow seeded from the run's persisted step output. It's not built yet.
- **No auth in the demo.** Production would sit behind the customer's IdP, plus Vercel WAF rate limits and BotID for public endpoints.
- **Bedrock Guardrails not wired in.** The old supervisor called `ApplyGuardrail` on input. It can stay on AWS and be called over the same OIDC role, or be replaced by an AI SDK middleware.
- **Data residency.** If security requires "no data leaves us-east-1", use AI Gateway `only: ['bedrock']` plus regional inference and drop cross-provider fallback. Resilience then comes only from model fallback within Bedrock.

## 8. Development tooling and AI validation

- **Built with:** Claude Code (agentic CLI) for scaffolding and research into the current SDK APIs; the code was reviewed and edited by hand.
- **Validation:**
  - `npm run eval`: 8-case delegation test set (`evals/cases.ts`). For each question it asserts which specialists must and must not be called. Run it per model before switching defaults.
  - A deterministic mock backend, so the same question gives the same data and regressions are visible.
  - Manual review with the trace panel and `npx workflow web` for retries and step I/O.

## Repo map

```
app/api/research/route.ts                 start a run, stream the report
app/api/research/[runId]/stream/route.ts  resume the report stream
app/api/research/[runId]/trace/route.ts   SSE over the durable trace stream
workflows/research/workflow.ts            supervisor (WorkflowAgent) + delegation
workflows/research/specialist.ts          specialist = durable step
workflows/research/trace.ts               trace event types + writers
lib/agents/*                              specialist + supervisor definitions
lib/aws/tool-contracts.ts                 contracts mirroring the AWS Lambdas
lib/aws/tools-client.ts                   the boundary: Lambda via OIDC, or mock
lib/models.ts                             model catalog + AI Gateway routing policy
components/*                              chat UI + live trace panel
evals/*                                   delegation eval
```
