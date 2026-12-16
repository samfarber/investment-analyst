/**
 * Tool contracts for the financial-data services that STAY ON AWS.
 *
 * DECISION: these schemas mirror the existing AgentCore Gateway target
 * schemas 1:1 (same target names, tool names, parameter names and enums).
 * That is what makes the migration an "augment", not a rewrite: the Python
 * Lambdas behind the gateway don't change at all, and the Vercel agent layer
 * can be pointed at them by flipping TOOLS_BACKEND from `mock` to `lambda`.
 *
 * Optional parameters are left optional (no zod defaults) on purpose: the
 * Lambdas already own their defaults, and duplicating them here would create
 * two sources of truth that drift.
 */
import { z } from "zod";

// Lookback windows the Lambdas support. Originally capped at 6mo (inherited
// from the old agent prompts), which made 12-month risk questions unanswerable
// even though yfinance and the Lambdas handle multi-year windows. 10y/max are
// left out: they add payload and latency for little research value.
const period = z.enum(["1d", "5d", "1mo", "3mo", "6mo", "1y", "2y", "5y", "ytd"]);
const symbols = z.array(z.string()).min(1).max(4).describe("Ticker symbols, max 4");
const holding = z.object({ symbol: z.string(), weight: z.number() });

export type ToolContract = {
  description: string;
  input: z.ZodType<Record<string, unknown>>;
};

/** target (Lambda / gateway target name) -> tool name -> contract */
export const TOOL_CONTRACTS = {
  "market-insights": {
    get_market_summary: {
      description: "Market summary: major indices, sector performance, trends.",
      input: z.object({
        indices: z.array(z.string()).optional(),
        sectors: z.boolean().optional(),
        timeframe: period.optional(),
      }),
    },
    get_stock_analysis: {
      description: "Technical and fundamental metrics for specific stocks.",
      input: z.object({
        symbols,
        analysis_type: z.array(z.enum(["technical", "fundamental", "price_targets", "all"])).optional(),
        timeframe: period.optional(),
      }),
    },
    get_market_movers: {
      description: "Top gainers and losers.",
      input: z.object({ count: z.number().int().optional(), market: z.string().optional() }),
    },
    get_sector_performance: {
      description: "Performance across market sectors.",
      input: z.object({ timeframe: period.optional() }),
    },
    get_historical_data: {
      description: "Historical OHLCV price data.",
      input: z.object({
        symbols,
        timeframe: period.optional(),
        interval: z.enum(["1h", "1d", "5d", "1wk", "1mo"]).optional(),
      }),
    },
  },
  "risk-analysis": {
    get_volatility_analysis: {
      description: "Historical/implied volatility patterns.",
      input: z.object({ symbols, timeframe: period.optional(), benchmark: z.string().optional() }),
    },
    get_risk_metrics: {
      description: "Beta, VaR, drawdown, Sharpe, Sortino.",
      input: z.object({
        symbols,
        timeframe: period.optional(),
        metrics: z.array(z.enum(["beta", "var", "drawdown", "sharpe", "sortino", "all"])).optional(),
        benchmark: z.string().optional(),
      }),
    },
    get_correlation_analysis: {
      description: "Pairwise correlations for diversification.",
      input: z.object({ symbols, timeframe: period.optional() }),
    },
    get_var_analysis: {
      description: "Value at Risk for stocks or portfolios.",
      input: z.object({
        symbols,
        timeframe: period.optional(),
        confidence_levels: z.array(z.number()).optional(),
        investment_amount: z.number().optional(),
      }),
    },
    get_beta_analysis: {
      description: "Beta (market sensitivity) vs a benchmark.",
      input: z.object({ symbols, timeframe: period.optional(), benchmark: z.string().optional() }),
    },
  },
  "sentiment-analysis": {
    get_news_sentiment: {
      description: "News sentiment for stocks over a period.",
      input: z.object({
        symbols,
        timeframe: period.optional(),
        sources: z.array(z.enum(["major_news", "financial_blogs", "press_releases", "all"])).optional(),
      }),
    },
    get_analyst_ratings: {
      description: "Analyst recommendations and price targets.",
      input: z.object({ symbols }),
    },
    get_overall_sentiment: {
      description: "Combined news + analyst sentiment.",
      input: z.object({ symbols, timeframe: period.optional() }),
    },
  },
  "crypto-intelligence": {
    get_crypto_market_overview: {
      description: "Crypto market cap, volume, dominance.",
      input: z.object({ timeframe: period.optional() }),
    },
    get_crypto_analysis: {
      description: "Detailed metrics for specific cryptocurrencies.",
      input: z.object({
        cryptocurrencies: z.array(z.string()).min(1),
        analysis_type: z
          .array(z.enum(["price_trends", "technical_indicators", "volume_analysis", "historical_data"]))
          .optional(),
        timeframe: period.optional(),
      }),
    },
    get_crypto_comparison: {
      description: "Compare cryptocurrencies.",
      input: z.object({ cryptocurrencies: z.array(z.string()).min(1), timeframe: period.optional() }),
    },
    get_defi_metrics: {
      description: "DeFi protocol metrics.",
      input: z.object({ cryptocurrencies: z.array(z.string()).optional() }),
    },
    get_crypto_sentiment: {
      description: "Crypto sentiment from news and price action.",
      input: z.object({ cryptocurrencies: z.array(z.string()).min(1) }),
    },
  },
  "portfolio-optimization": {
    optimize_portfolio: {
      description: "Optimize weights for an objective.",
      input: z.object({
        portfolio: z.array(z.object({ symbol: z.string(), weight: z.number().optional() })).min(1),
        optimization_goal: z
          .enum(["max_sharpe", "min_volatility", "max_return", "equal_weight", "risk_parity"])
          .optional(),
        constraints: z
          .object({
            min_weight: z.number().optional(),
            max_weight: z.number().optional(),
            target_return: z.number().optional(),
            target_volatility: z.number().optional(),
          })
          .optional(),
        historical_period: period.optional(),
      }),
    },
    get_portfolio_metrics: {
      description: "Risk/return metrics for a weighted portfolio.",
      input: z.object({
        portfolio: z.array(holding).min(1),
        timeframe: period.optional(),
        risk_free_rate: z.number().optional(),
      }),
    },
    get_rebalancing_recommendations: {
      description: "Trades to move from current to target weights.",
      input: z.object({ current_portfolio: z.array(holding).min(1), target_portfolio: z.array(holding).optional() }),
    },
    get_asset_allocation: {
      description: "Allocation by sector, asset class, geography.",
      input: z.object({ portfolio: z.array(holding).min(1) }),
    },
    get_efficient_frontier: {
      description: "Efficient frontier for a set of assets.",
      input: z.object({ symbols: z.array(z.string()).min(2), timeframe: period.optional(), points: z.number().int().optional() }),
    },
  },
  "macroeconomic-insights": {
    analyze_macro: {
      description: "Rates, inflation, market health, sector macro impact.",
      input: z.object({
        indicators: z.array(z.enum(["all", "interest_rates", "inflation", "market_health", "sectors"])).optional(),
        regions: z.array(z.string()).optional(),
        sectors: z.array(z.string()).optional(),
        timeframe: z.enum(["1mo", "3mo", "6mo", "1y", "2y", "5y", "ytd"]).optional(),
      }),
    },
  },
  "financial-statement": {
    get_financial_overview: {
      description: "Company profile, key metrics, analyst view.",
      input: z.object({ symbols, timeframe: period.optional() }),
    },
    get_income_statement: {
      description: "Revenue, expenses, profit.",
      input: z.object({ symbols, period: z.enum(["annual", "quarterly"]).optional(), limit: z.number().int().optional() }),
    },
    get_balance_sheet: {
      description: "Assets, liabilities, equity.",
      input: z.object({ symbols, period: z.enum(["annual", "quarterly"]).optional(), limit: z.number().int().optional() }),
    },
    get_cash_flow: {
      description: "Operating, investing, financing cash flows.",
      input: z.object({ symbols, period: z.enum(["annual", "quarterly"]).optional(), limit: z.number().int().optional() }),
    },
    get_financial_growth_analysis: {
      description: "Revenue/earnings growth trends.",
      input: z.object({ symbols, timeframe: z.enum(["1y", "3y", "5y"]).optional() }),
    },
    get_financial_health_analysis: {
      description: "Solvency, liquidity, leverage.",
      input: z.object({ symbols }),
    },
    get_financial_efficiency_analysis: {
      description: "Asset/inventory turnover, return metrics.",
      input: z.object({ symbols }),
    },
    get_financial_ratios: {
      description: "Valuation and profitability ratios.",
      input: z.object({ symbols, ratio_types: z.array(z.enum(["valuation", "profitability", "all"])).optional() }),
    },
  },
  "options-analysis": {
    analyze_options: {
      description: "Options pricing, IV, Greeks and strategy analysis.",
      input: z.object({
        symbols,
        expiration_range: z.enum(["near", "mid", "far", "all"]).optional(),
        option_type: z.enum(["calls", "puts", "both"]).optional(),
        max_strikes_per_expiration: z.number().int().optional(),
        max_expirations: z.number().int().optional(),
        moneyness: z.enum(["in_the_money", "at_the_money", "out_of_the_money", "all"]).optional(),
        strategy: z
          .enum(["none", "covered_call", "protective_put", "iron_condor", "long_straddle", "bull_call_spread", "bear_put_spread"])
          .optional(),
        timeframe: period.optional(),
      }),
    },
    get_options_chain: {
      description: "Options chain with pricing, volume, Greeks.",
      input: z.object({
        symbols,
        option_type: z.enum(["calls", "puts", "both"]).optional(),
        moneyness: z.enum(["in_the_money", "at_the_money", "out_of_the_money", "all"]).optional(),
        expiration_range: z.enum(["near", "mid", "far", "all"]).optional(),
        max_strikes_per_expiration: z.number().int().optional(),
        max_expirations: z.number().int().optional(),
      }),
    },
  },
  "institutional-ownership": {
    get_institutional_ownership_overview: {
      description: "Institutional % owned, holder count.",
      input: z.object({ symbols }),
    },
    get_top_institutional_holders: {
      description: "Largest institutional holders.",
      input: z.object({ symbols, top_n: z.number().int().optional() }),
    },
    get_institutional_ownership_changes: {
      description: "New/increased/decreased institutional positions.",
      input: z.object({ symbols, timeframe: z.string().optional() }),
    },
    get_insider_transactions: {
      description: "Recent insider buying and selling.",
      input: z.object({ symbols }),
    },
  },
  "etf-analysis": {
    get_etf_basic_info: { description: "ETF profile and expense ratio.", input: z.object({ symbols }) },
    get_etf_performance: {
      description: "ETF returns, volatility, risk-adjusted measures.",
      input: z.object({ symbols, timeframe: period.optional() }),
    },
    get_etf_price_history: {
      description: "ETF OHLCV history.",
      input: z.object({ symbols, timeframe: period.optional(), max_points: z.number().int().optional() }),
    },
    get_etf_top_holdings: {
      description: "Top holdings and concentration.",
      input: z.object({ symbols, top_n: z.number().int().optional() }),
    },
    get_etf_sector_breakdown: { description: "Sector/asset allocation.", input: z.object({ symbols }) },
    get_etf_risk_metrics: {
      description: "ETF beta, volatility, risk factors.",
      input: z.object({ symbols, timeframe: period.optional() }),
    },
  },
} as const satisfies Record<string, Record<string, ToolContract>>;

export type ToolTarget = keyof typeof TOOL_CONTRACTS;
