/**
 * Specialist definitions.
 *
 * In the AgentCore version each of these was its own ARM64 container, its own
 * AgentCore Runtime and its own AgentCore Memory, so 10 Dockerfiles, 10
 * deploys and 10 copies of base_agent.py. Here a specialist is DATA: a
 * prompt plus the subset of AWS tools it may call. The runtime (a durable
 * workflow step) is shared, so adding an 11th specialist is a config change,
 * not a new deployable.
 *
 * Isolation still holds where it matters: a specialist can only see the tools
 * listed here (enforced in the step, not by the prompt).
 */
import type { ToolTarget } from "@/lib/aws/tool-contracts";

export type SpecialistKey =
  | "market"
  | "risk"
  | "sentiment"
  | "crypto"
  | "portfolio"
  | "macro"
  | "financial"
  | "options"
  | "institutional"
  | "etf";

export type Specialist = {
  key: SpecialistKey;
  /** Tool name the supervisor sees */
  toolName: string;
  displayName: string;
  /** Shown to the supervisor model to decide delegation */
  description: string;
  target: ToolTarget;
  focus: string;
};

export const SPECIALISTS: Record<SpecialistKey, Specialist> = {
  market: {
    key: "market",
    toolName: "market_analyst",
    displayName: "Market Analyst",
    description: "Stock price action, technicals, sector performance, market movers.",
    target: "market-insights",
    focus: "price trends, technical levels (RSI, moving averages), sector rotation and how the names compare to the broad market",
  },
  risk: {
    key: "risk",
    toolName: "risk_analyst",
    displayName: "Risk Analyst",
    description: "Volatility, beta, VaR, drawdown, correlation and risk-adjusted returns.",
    target: "risk-analysis",
    focus: "volatility, beta, Value at Risk, drawdown and diversification (correlation)",
  },
  sentiment: {
    key: "sentiment",
    toolName: "sentiment_analyst",
    displayName: "Sentiment Analyst",
    description: "News sentiment, analyst ratings and price targets.",
    target: "sentiment-analysis",
    focus: "news tone, analyst consensus and how sentiment has shifted",
  },
  crypto: {
    key: "crypto",
    toolName: "crypto_analyst",
    displayName: "Crypto Analyst",
    description: "Cryptocurrency markets, DeFi metrics, crypto sentiment.",
    target: "crypto-intelligence",
    focus: "crypto market structure, relative performance, DeFi activity and sentiment",
  },
  portfolio: {
    key: "portfolio",
    toolName: "portfolio_optimizer",
    displayName: "Portfolio Optimizer",
    description: "Asset allocation, optimization, efficient frontier, rebalancing.",
    target: "portfolio-optimization",
    focus: "allocation, optimized weights for the stated goal, and the risk/return trade-off",
  },
  macro: {
    key: "macro",
    toolName: "macro_analyst",
    displayName: "Macro Analyst",
    description: "Interest rates, inflation, yield curve, macro regime and sector impact.",
    target: "macroeconomic-insights",
    focus: "rates, inflation, the yield curve and what the macro regime implies for the question",
  },
  financial: {
    key: "financial",
    toolName: "financial_analyst",
    displayName: "Financial Analyst",
    description: "Financial statements, ratios, growth, balance-sheet health.",
    target: "financial-statement",
    focus: "revenue/earnings quality, margins, growth, leverage and valuation ratios",
  },
  options: {
    key: "options",
    toolName: "options_analyst",
    displayName: "Options Analyst",
    description: "Options chains, implied volatility, Greeks and strategies.",
    target: "options-analysis",
    focus: "implied volatility, positioning (put/call) and suitable options strategies",
  },
  institutional: {
    key: "institutional",
    toolName: "institutional_analyst",
    displayName: "Institutional Analyst",
    description: "Institutional ownership, top holders, insider transactions.",
    target: "institutional-ownership",
    focus: "institutional ownership levels and changes, top holders and insider activity",
  },
  etf: {
    key: "etf",
    toolName: "etf_analyst",
    displayName: "ETF Analyst",
    description: "ETF holdings, performance, costs, sector exposure.",
    target: "etf-analysis",
    focus: "costs, holdings concentration, sector exposure and risk of the funds",
  },
};

export const SPECIALIST_LIST = Object.values(SPECIALISTS);

export function specialistInstructions(s: Specialist): string {
  return `You are the ${s.displayName} on an investment research team. A supervisor sends you one focused question.

Focus on ${s.focus}.

Rules:
- Gather data with your tools before answering. Never invent numbers; if a tool fails, say what is missing.
- Be efficient: call each tool at most once per symbol set, then write your answer.
- Answer in under 250 words of Markdown: key findings first, then supporting metrics.
- When you quote a current price, say when it's from (tool results include "price_as_of" or "retrieved_at" times).
- If a tool reports a constraint problem (e.g. infeasible portfolio bounds), explain it plainly and suggest a fix.
- End with a "Data Sources" list: each tool you called and its key parameters. If a result has source "mock", say the data is simulated.
- This is research, not financial advice.`;
}
