# Investment Analyst on Vercel AI

A multi-agent investment research assistant. A supervisor agent breaks a research question into parts, delegates them **in parallel** to specialist analysts (market, risk, sentiment, financials, options, ETFs, and others), and synthesizes a report from **live market data**.

The agent layer runs on **Vercel**: AI SDK, Workflows and AI Gateway. The data tools, the tool gateway and the models **stay on AWS**: AgentCore Gateway, Lambda and Amazon Bedrock.

- **Live demo:** https://investment-analyst-nu.vercel.app. No login; click one of the example prompts.
- **Repo:** https://github.com/samfarber/investment-analyst

> Research demo, not financial advice. Market data comes from Yahoo Finance via the open-source `yfinance` library, which is intended for personal and research use.

---

## 1. Problem statement

**Customer scenario.** An investment research team runs a multi-agent research assistant on AWS. A Strands supervisor and 10 specialist agents each run in their own **Amazon Bedrock AgentCore Runtime**. The specialists reach financial-data Lambdas through **AgentCore Gateway (MCP)**, the trace UI is fed by **AWS IoT Core**, and responses stream through a **Lambda Function URL** to get around API Gateway's 29s limit.

**Where it hurts**

| Friction | Root cause | Business consequence |
|---|---|---|
| **Fragile long runs** | A run's progress exists only in the memory of a single supervisor invocation; finished specialists' results aren't checkpointed anywhere. The supervisor calls each specialist synchronously with `InvokeAgentRuntime`, using a client timeout the app sets to 120s and at most one SDK-level retry, which re-runs that specialist from scratch. Raising the timeout doesn't help: AgentCore caps a synchronous request at 15 minutes, and there's still nothing to resume from. | A specialist that times out or is throttled drops out of the report (it's marked "unavailable"). A supervisor crash, redeploy or timeout loses the **whole** report. The analyst re-runs it, and every model call is paid for again. |
| **Operational surface** | 11 ARM64 containers, 11 runtimes, 11 memory stores. On top of that: IoT Core with a Cognito Identity Pool and IoT policies just for progress events, and a Lambda URL just for streaming. | Changing one specialist means a container build and deploy, and there are four systems to keep healthy just to show progress on screen. |
| **Single model path** | Strands `BedrockModel` calls Bedrock directly, in one Region. | A Bedrock throttle is an outage. Switching to a different model is a code change. |
| **No cost attribution** | Tokens are logged, not priced per run or per agent. | Finance can't answer "what does one report cost?" or "which agent drives spend?" |

## 2. Architecture

**Vercel's role: Augment + Connect.** Vercel takes over the application and agent layer. The customer's tool layer, identity and model commitment stay on AWS, and the Vercel agents connect to them over MCP.
![Architecture](docs/architecture.drawio.png)

```
 Browser ─── useChat + WorkflowChatTransport (resumable)   EventSource (trace, resumable)
   │                                                         │
┌──┼──────────────────────────── Vercel (iad1) ─────────────┼─────────────────────────────┐
│  ▼                                                         ▼                             │
│  POST /api/research ──start()──▶ researchWorkflow        GET /api/research/:run/trace     │
│  GET  /api/research/:run/stream   ("use workflow")         (namespaced durable stream)    │
│                                     │                                                     │
│   WorkflowAgent (supervisor) ──tool──▶ runSpecialist ("use step") × N, in parallel        │
│          │                               │ generateText + this target's MCP tools only    │
│          └──────────── AI Gateway ◀──────┘                                                │
│                  order: bedrock → anthropic → vertex · Bedrock-served model fallbacks      │
│                  BYOK Bedrock credentials · user/run/agent tags                            │
└──────────────────────────┼──────────────────────────────────┼───────────────────────────────┘
                           │ BYOK (customer's AWS key)        │ MCP over HTTPS
                           ▼                                  │ Bearer JWT (Cognito client_credentials)
┌──────────────────────────────── AWS, us-east-1 (stays) ──────┼───────────────────────────────┐
│  Amazon Bedrock (Claude, Nova) ── billed to this account      ▼                               │
│                                                   AgentCore Gateway (MCP, CUSTOM_JWT)        │
│  Amazon Cognito (M2M token issuer) ◀── validates ──┘   │ 10 targets · 44 tools               │
│                                                        ▼ IAM role: invoke these 10 only       │
│                                     10 Lambdas (Python 3.13, yfinance) ──▶ Yahoo Finance     │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### What moves to Vercel

| Before (AWS) | Now (Vercel) |
|---|---|
| Supervisor container + AgentCore Runtime | `WorkflowAgent` in [`workflows/research/workflow.ts`](workflows/research/workflow.ts) |
| 10 specialist containers + Runtimes | One durable step, `runSpecialist`, configured by [`lib/agents/specialists.ts`](lib/agents/specialists.ts). A new specialist is a config entry, not a deployable. |
| Lambda Function URL streaming proxy | The run's durable stream + `WorkflowChatTransport`. Survives refreshes, network drops and function timeouts. |
| IoT Core MQTT topics + Identity Pool + IoT policy | A namespaced `trace` stream on the **same run**, served as SSE. A late or reconnecting client replays it with `Last-Event-ID`. |
| Strands `BedrockModel` (one provider, one Region) | AI Gateway: Bedrock-first, provider and model failover, per-run cost |
| React SPA on CloudFront + S3 + CodeBuild | Next.js on Vercel, with Git-driven preview and production deploys |

### What stays on AWS, and why

| Component | Why it stays |
|---|---|
| **AgentCore Gateway (MCP)** | It's the customer's governed tool catalog, and other agents can use it too. Keeping it means the migration only changes *who calls the gateway*. The agents moved; the tools didn't. Same layout as the original: one target per data domain. |
| **Lambda data tools** | They hold the domain logic: yfinance, pandas, risk math, portfolio optimization. Rewriting them on another platform adds risk and no value. |
| **Amazon Cognito** | The existing identity layer. It issues machine-to-machine (client_credentials) JWTs that the gateway validates. |
| **Amazon Bedrock** | Primary model provider, called with the **customer's own credentials via AI Gateway BYOK**, so token spend lands on the AWS bill and the existing commitment. The run below shows `billedTo: aws-byok` for every call. |

The stack is defined in [`aws/`](aws/) as CDK. The gateway's tool schemas are **generated** from [`lib/aws/tool-contracts.ts`](lib/aws/tool-contracts.ts), the same contracts the offline mock uses, so the catalog and the mock can't drift apart.

## 3. Vercel choices

| Primitive | What it does here | Trade-off accepted |
|---|---|---|
| **AI SDK** (`WorkflowAgent`, `generateText`, `@ai-sdk/mcp`, `useChat`) | One typed agent and tool model for the supervisor and the specialists. The MCP client discovers the gateway's tools, and each specialist is handed only its own target's tools (the same least-privilege filter the original `filter_tools_by_names()` applied). | Specialists share one runtime, so isolation is a per-target tool allowlist enforced in code plus per-function IAM, not a container boundary. |
| **Vercel Workflows** | Each specialist is a **durable step**: its result is persisted when it returns, it retries on failure (`maxRetries = 2`), and a crash or deploy mid-run resumes without re-running (or re-paying for) finished specialists. The report stream and the trace stream are durable and resumable. | Workflow code must be deterministic. A specialist's inner tool loop re-runs as a unit on retry, which is acceptable because its tools are read-only. |
| **AI Gateway** | One endpoint for every model. **Bedrock first, with the customer's BYOK credentials.** Model fallbacks use models Bedrock also serves (Sonnet 5.5 → Sonnet 5 → Nova Pro), and models switch from a dropdown. `user`/`tags` attribute cost per run and per agent. | **Bedrock-first, not Bedrock-only.** If Bedrock fails, a request may fail over to Anthropic or Vertex on Vercel's keys. That's billed to AI Gateway credits, and the data leaves AWS (see §7). |
| **Fluid Compute** (default) | Specialists spend most of their time waiting on Bedrock and on the gateway. Active-CPU billing doesn't charge for that wait, and concurrent steps share instances. | None for this workload. |

## 4. Working demo

**Try it:** open https://investment-analyst-nu.vercel.app and click an example prompt. The right-hand panel shows, live for each specialist: its status and retry attempt, every tool call with its latency, tokens, cost, the provider that served it, and **who was billed** (AWS via BYOK, or Vercel credits).

**A measured production-equivalent run** (5 specialists, live gateway, BYOK Bedrock):

| | |
|---|---|
| Wall clock | 49.5s for the full report |
| Specialists | 5 in parallel, 0 retries |
| Tool calls through AgentCore Gateway | 21/21 succeeded; up to 5 concurrent within one specialist |
| Tokens | 69.9K in / 15.9K out |
| **Cost** | **$0.068**: supervisor (Claude Sonnet 5.5) $0.056, five specialists (Claude Haiku 5.5) $0.012 |
| Served by / billed to | `bedrock` / `aws-byok` for every call |

**Durability, tested on Vercel preview deployments** (each chaos control is set per-deployment with `vercel deploy -e`, never in production):

| Test | How | Result |
|---|---|---|
| Specialist step throws | `CHAOS_FAIL_SPECIALISTS=risk` | Attempt 1 failed at +3.7s; the workflow retried it at +5.2s; attempt 2 finished; report completed in 24s. Specialists running in parallel weren't affected. |
| Client disconnects mid-run | Cut the connection at 8s, before any specialist finished; reconnect 60s later | The run carried on with no client connected (4 specialists finished at 9–15s, report done at 27s). The reconnect replayed the full report and trace. |
| Function process killed mid-step | `CHAOS_CRASH_SPECIALISTS=market` calls `process.exit(1)` 4s into the step, killing every step on that instance | 3 specialists were in flight. The workflow queue **redelivered all 3 at +306s** (attempt 2); they finished and the run completed at +330s. A reconnecting client got the complete report. |

The crash test shows recovery works but **isn't fast**: a step whose process dies is only redelivered after its queue lease expires, about 5 minutes here. Thrown errors retry in seconds; hard crashes take minutes. See §7.

**Show a model switch:** change the supervisor to Amazon Nova Pro in the header. No code changes, and in the eval below it makes the same delegation decisions at about a quarter of the cost.

### Run locally

```bash
npm install
npx vercel link && npx vercel env pull .env.local   # AI Gateway auth (OIDC)
npm run dev                                          # http://localhost:3000
npx workflow web                                     # inspect runs, steps, retries
```

Without the gateway variables, `TOOLS_BACKEND` defaults to `mock`: a deterministic in-process stub with the same tool contracts, needing no AWS and giving reproducible numbers.

### Deploy the AWS side

```bash
cd aws && npm install
npm run build:layer        # yfinance/pandas/numpy layer, built without Docker
npx cdk deploy             # Cognito + 10 Lambdas + AgentCore Gateway (48 resources)
```

Then set these in the Vercel project (from the stack outputs): `TOOLS_BACKEND=gateway`, `AGENTCORE_GATEWAY_URL`, `COGNITO_TOKEN_URL`, `COGNITO_CLIENT_ID`, `COGNITO_SCOPE`, and `COGNITO_CLIENT_SECRET` (Sensitive; read it with `aws cognito-idp describe-user-pool-client`). For Bedrock billing on AWS, add a Bedrock access key under **AI Gateway → Bring Your Own Key**. BYOK requires purchased AI Gateway credits.

## 5. Rollout plan

1. **Preview.** Every branch and PR gets a preview deployment. Previews run `TOOLS_BACKEND=mock`, so they never touch production AWS. The delegation eval runs against the preview's model config.
2. **Validation.** Point a preview at a staging gateway stack, run 20 real analyst questions against the AgentCore stack, and compare delegation choices, report completeness, cost per run, and p95 latency.
3. **Canary.** Use Rolling Releases to send a small share of traffic to the new deployment (check that your plan supports it), with the AgentCore stack still live. Watch the run failure rate, retries per run, cost per run (AI Gateway reporting by the `run:` and `agent:` tags), and the share of calls billed to Vercel credits, which is the failover signal.
4. **Cutover.** 100% on Vercel. Keep the AgentCore runtimes deployed but idle for one release cycle.
5. **Rollback.** Instant rollback to the previous Vercel deployment. The AWS tool stack is versioned on its own. **Order of operations for tool changes:** make schema changes backward-compatible and deploy AWS first. Vercel discovers schemas from the gateway at run time, so it picks them up without a redeploy, as happened when the lookback windows were widened.

## 6. Success measures

| Measure | Before (AgentCore) | Target | Demo, measured |
|---|---|---|---|
| Impact of a failure mid-run | Specialist failure: section missing, no retry from a checkpoint. Supervisor failure: whole report lost | < 1% of runs lose any section | Tested: a thrown error retried in 1.5s; a killed process recovered via queue redelivery in ~5 min; the run completed both times |
| Model calls re-paid after a crash or deploy | All of them | 0 for finished specialists | Step results persisted by Workflows |
| Deployables to change one specialist | Container image + runtime | 1 config entry | 1 entry in `specialists.ts` |
| Extra infrastructure for streaming and trace | Lambda URL + IoT Core + Identity Pool | 0 | 0 (streams are part of the run) |
| Cost per report | Not measured | Visible per run and per agent | $0.068 for a 5-specialist report, split by agent in the UI |
| Model switch | Code change + redeploy | Config change, eval-gated | Dropdown; Nova Pro passes 8/8 at 0.23× the cost |
| Where model spend lands | AWS | AWS | AWS (BYOK) for every call in the measured run |

## 7. Known limitations and risks

- **Bedrock-first failover leaves AWS.** If Bedrock fails, AI Gateway can serve a request through Anthropic or Vertex on Vercel's keys. That's billed to Vercel credits, and the prompt, including tool data, leaves the AWS account. **If security requires "no data leaves AWS / us-east-1",** switch to `only: ['bedrock']` in [`lib/models.ts`](lib/models.ts) and turn on **No Fallback to Vercel Keys** ($0.20 per 1,000 requests). Resilience then comes only from model fallback within Bedrock.
- **Market data source.** yfinance scrapes Yahoo Finance, which has no SLA and is meant for personal and research use. A production deployment would license a market-data feed. The Lambdas are the only place that would change.
- **Cold starts.** The first call to each Lambda loads pandas and numpy (about 4–5s); warm calls take 0.4–1.5s. Provisioned concurrency would fix it, at a fixed monthly cost.
- **No auth on the demo.** Production would sit behind the customer's IdP, with Vercel WAF rate limiting and BotID on public endpoints.
- **Hobby plan limits:** runtime logs are retained for about 30 minutes, and the free AI Gateway tier excludes Claude models (purchased credits are required, and are also a prerequisite for BYOK).

## 8. Development tooling and AI validation

**Built with** Claude Code (an agentic CLI) for scaffolding, researching, and implementation and Amazon Kiro for IDE. I reviewed, tested and directed the changes.

**How the AI behaviour was validated**

| Check | What it covers | Result |
|---|---|---|
| **Delegation eval** (`npm run eval [model]`, [`evals/cases.ts`](evals/cases.ts)) | 8 questions, each with specialists the supervisor *must* call and *must not* call. Specialists are stubbed, so it's one cheap call per case and suitable as a gate before any model change. | Claude Sonnet 5.5: **8/8**, $0.058 · Amazon Nova Pro: **8/8**, $0.013 |
| **Tool harness** | All 44 tools run through the real Lambda handler against live Yahoo data, plus JSON-safety, cross-target isolation and malicious-input checks. | 44/44 |
| **Gateway smoke test** | Cognito token → MCP discovery (44 tools, each matching its contract) → live calls through Gateway → Lambda → Yahoo | Pass |
| **Chaos tests on preview deployments** | A thrown step error, a client disconnect, and a hard process kill (see §4) | All three pass; crash recovery took ~5 min |
| **Run traces + `npx workflow inspect`** | Per-run review of delegations, tool calls, retries, providers and billing | Used to find the bugs below |

**Bugs found by testing, and fixed:**
- **Parallel tool calls failed with `WritableStream is locked`.** Concurrent tool wrappers each grabbed the trace stream's writer. Specialists silently lost data, and the runs still showed `completed`. Fix: serialized, best-effort trace writes.
- **A 1-year price change was reported as −45.3% instead of −27.6%.** The historical tool computed the change after keeping only the last 60 bars. Fix: compute over the full window, then sample bars evenly.
- **VIX silently missing from macro data.** Parallel yfinance downloads contended on its SQLite cache and dropped symbols. Fix: sequential downloads with a TTL cache.
- **Every cost showed $0 under BYOK**, because AI Gateway bills $0 when the provider bills you directly. Fix: report `marketCost` (list price) and show who was billed for each call.
- **A failed run left the trace stream open**, so clients would hang until `maxDuration`, and `EventSource` would then reconnect in a loop. Fix: failed runs emit `run-failed` and close the stream.
- **12-month questions were unanswerable.** Lookbacks were capped at 6 months by a contract inherited from the old prompts. Fix: allow `1y`–`5y` and `ytd`; deployed AWS-first, with no Vercel redeploy needed.

## Repo map

```
app/api/research/route.ts                 start a run, stream the report
app/api/research/[runId]/stream/route.ts  resume the report stream
app/api/research/[runId]/trace/route.ts   SSE over the durable trace stream
workflows/research/workflow.ts            supervisor (WorkflowAgent) + delegation
workflows/research/specialist.ts          specialist = durable step; MCP tools + tracing
workflows/research/trace.ts               trace writers (serialized, best-effort)
lib/agents/*                              specialist + supervisor definitions
lib/aws/tool-contracts.ts                 tool contracts: source of truth for gateway + mock
lib/aws/gateway-client.ts                 Cognito M2M token + MCP client to AgentCore Gateway
lib/aws/tools-client.ts                   backend switch (gateway | mock), result bounding
lib/models.ts                             model catalog, AI Gateway routing, cost + billing info
components/*                              chat UI + live trace panel
evals/*                                   supervisor delegation eval
aws/lib/tools-stack.ts                    CDK: Cognito, Lambdas, AgentCore Gateway + targets
aws/lib/gateway-schema.ts                 zod contracts → gateway tool schemas
aws/lambda/                               yfinance tool implementations (10 targets, 44 tools)
```
