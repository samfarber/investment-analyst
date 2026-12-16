import type { SpecialistKey } from "@/lib/agents/specialists";

/**
 * Delegation test set. `must` = specialists the supervisor has to consult,
 * `mustNot` = consulting them means it misread the question (wasted cost).
 * Anything else is allowed but not required.
 */
export type EvalCase = { id: string; prompt: string; must: SpecialistKey[]; mustNot: SpecialistKey[] };

export const CASES: EvalCase[] = [
  {
    id: "equity-compare",
    prompt: "Compare NVDA and AMD: price momentum, valuation, and risk.",
    must: ["market", "financial", "risk"],
    mustNot: ["crypto", "etf"],
  },
  {
    id: "portfolio-rebalance",
    prompt: "I hold 40% AAPL, 30% MSFT, 30% TLT. How should I rebalance for max Sharpe?",
    must: ["portfolio"],
    mustNot: ["crypto", "options"],
  },
  {
    id: "options-neutral",
    prompt: "What options strategy fits a neutral view on TSLA given current implied volatility?",
    must: ["options"],
    mustNot: ["crypto", "etf", "portfolio"],
  },
  {
    id: "crypto-only",
    prompt: "How are BTC and ETH performing versus each other this month, and what is crypto sentiment?",
    must: ["crypto"],
    mustNot: ["etf", "options", "institutional", "financial"],
  },
  {
    id: "etf-compare",
    prompt: "Compare SPY, QQQ and SCHD on fees, concentration and risk.",
    must: ["etf"],
    mustNot: ["crypto", "options"],
  },
  {
    id: "macro-rates",
    prompt: "How would a Fed rate cut affect bank stocks like JPM and BAC?",
    must: ["macro"],
    mustNot: ["crypto", "etf"],
  },
  {
    id: "smart-money",
    prompt: "Are institutions and insiders buying or selling META?",
    must: ["institutional"],
    mustNot: ["crypto", "etf", "options"],
  },
  {
    id: "sentiment",
    prompt: "What's the news sentiment and analyst consensus on AAPL?",
    must: ["sentiment"],
    mustNot: ["crypto", "portfolio"],
  },
];
