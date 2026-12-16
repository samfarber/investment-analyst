/**
 * Deterministic stand-in for the AWS financial-data Lambdas.
 *
 * DECISION: the mock is seeded by (tool, args) so the same question always
 * produces the same numbers. That makes evals reproducible and lets a demo be
 * re-run (or resumed after a crash) without the data changing underneath it.
 * Every payload is labelled `source: "mock"` so the agents can say so in the
 * Data Sources section of the report instead of presenting it as live data.
 */
import type { ToolTarget } from "./tool-contracts";

// Mulberry32: tiny, fast, deterministic PRNG.
function rng(seedText: string) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) {
    h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const pick = <T,>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];

const SECTORS = ["Technology", "Healthcare", "Financials", "Energy", "Consumer Discretionary", "Industrials", "Utilities"];
const INSTITUTIONS = ["Vanguard Group", "BlackRock", "State Street", "Fidelity", "Geode Capital", "T. Rowe Price", "Capital Research"];

function priceSeries(r: () => number, start: number, n: number) {
  const out: { date: string; close: number; volume: number }[] = [];
  let p = start;
  const day = 86_400_000;
  const base = Date.UTC(2026, 11, 14);
  for (let i = n - 1; i >= 0; i--) {
    p = p * (1 + (r() - 0.48) * 0.03);
    out.push({
      date: new Date(base - i * day).toISOString().slice(0, 10),
      close: round(p),
      volume: Math.floor(5e6 + r() * 4e7),
    });
  }
  return out;
}

function perSymbol(symbols: unknown, fn: (sym: string, r: () => number) => Record<string, unknown>) {
  const list = (Array.isArray(symbols) ? symbols : ["SPY"]).map(String).slice(0, 4);
  return Object.fromEntries(list.map((s) => [s.toUpperCase(), fn(s.toUpperCase(), rng(s.toUpperCase()))]));
}

function stockCore(sym: string, r: () => number) {
  const price = round(40 + r() * 460);
  return {
    symbol: sym,
    price,
    change_pct_1mo: round((r() - 0.45) * 18),
    pe_ratio: round(12 + r() * 40),
    market_cap_b: round(20 + r() * 2800, 1),
    rsi_14: round(30 + r() * 45),
    sma_50: round(price * (0.92 + r() * 0.12)),
    sma_200: round(price * (0.85 + r() * 0.2)),
    analyst_target: round(price * (1 + (r() - 0.3) * 0.4)),
  };
}

type Handler = (args: Record<string, any>) => unknown;

const HANDLERS: Record<ToolTarget, Record<string, Handler>> = {
  "market-insights": {
    get_market_summary: (a) => {
      const r = rng("summary" + (a.timeframe ?? "1d"));
      return {
        indices: Object.fromEntries(
          ["S&P 500", "Dow Jones", "Nasdaq", "Russell 2000"].map((n) => [n, { change_pct: round((r() - 0.45) * 4) }]),
        ),
        vix: round(12 + r() * 14),
        breadth_advancers_pct: round(35 + r() * 35),
      };
    },
    get_stock_analysis: (a) => perSymbol(a.symbols, stockCore),
    get_market_movers: (a) => {
      const r = rng("movers");
      const n = Math.min(Number(a.count ?? 5), 10);
      const syms = ["NVDA", "TSLA", "AMD", "PLTR", "SMCI", "COIN", "SNOW", "SHOP", "UBER", "INTC", "PYPL", "BA"];
      return {
        gainers: syms.slice(0, n).map((s) => ({ symbol: s, change_pct: round(3 + r() * 9) })),
        losers: syms.slice(-n).map((s) => ({ symbol: s, change_pct: round(-3 - r() * 9) })),
      };
    },
    get_sector_performance: (a) => {
      const r = rng("sectors" + (a.timeframe ?? "1mo"));
      return Object.fromEntries(SECTORS.map((s) => [s, { change_pct: round((r() - 0.45) * 10) }]));
    },
    get_historical_data: (a) => perSymbol(a.symbols, (s, r) => ({ series: priceSeries(r, 50 + r() * 400, 20) })),
  },
  "risk-analysis": {
    get_volatility_analysis: (a) =>
      perSymbol(a.symbols, (s, r) => ({ hist_vol_annual: round(0.15 + r() * 0.45, 3), implied_vol: round(0.18 + r() * 0.5, 3) })),
    get_risk_metrics: (a) =>
      perSymbol(a.symbols, (s, r) => ({
        beta: round(0.6 + r() * 1.2),
        var_95_daily_pct: round(1.2 + r() * 3.5),
        max_drawdown_pct: round(-5 - r() * 30),
        sharpe: round(-0.2 + r() * 2.2),
        sortino: round(0 + r() * 2.8),
        benchmark: a.benchmark ?? "^GSPC",
      })),
    get_correlation_analysis: (a) => {
      const syms = (a.symbols ?? []).map((s: string) => s.toUpperCase());
      const r = rng("corr" + syms.join());
      const m: Record<string, Record<string, number>> = {};
      for (const x of syms) for (const y of syms) (m[x] ??= {})[y] = x === y ? 1 : (m[y]?.[x] ?? round(0.1 + r() * 0.8));
      return { matrix: m };
    },
    get_var_analysis: (a) =>
      perSymbol(a.symbols, (s, r) => {
        const amt = Number(a.investment_amount ?? 100_000);
        const v = 0.012 + r() * 0.03;
        return { investment: amt, var_95_1d: round(amt * v), var_99_1d: round(amt * v * 1.42) };
      }),
    get_beta_analysis: (a) => perSymbol(a.symbols, (s, r) => ({ beta: round(0.6 + r() * 1.2), r_squared: round(0.3 + r() * 0.6) })),
  },
  "sentiment-analysis": {
    get_news_sentiment: (a) =>
      perSymbol(a.symbols, (s, r) => ({
        articles: Math.floor(8 + r() * 60),
        avg_sentiment: round(-0.4 + r() * 0.9),
        top_headline: `${s} ${pick(r, ["beats estimates", "faces regulatory probe", "announces buyback", "cuts guidance", "expands AI partnership"])}`,
      })),
    get_analyst_ratings: (a) =>
      perSymbol(a.symbols, (s, r) => {
        const buy = Math.floor(5 + r() * 30);
        return { buy, hold: Math.floor(2 + r() * 15), sell: Math.floor(r() * 6), consensus: buy > 20 ? "Buy" : "Hold" };
      }),
    get_overall_sentiment: (a) =>
      perSymbol(a.symbols, (s, r) => ({ score: round(-1 + r() * 2), label: pick(r, ["bullish", "neutral", "bearish"]) })),
  },
  "crypto-intelligence": {
    get_crypto_market_overview: () => {
      const r = rng("crypto-overview");
      return { total_market_cap_t: round(2 + r() * 2.5), btc_dominance_pct: round(48 + r() * 12), volume_24h_b: round(60 + r() * 90) };
    },
    get_crypto_analysis: (a) =>
      perSymbol(a.cryptocurrencies, (s, r) => ({ price: round(s.startsWith("BTC") ? 60_000 + r() * 50_000 : 1 + r() * 4000), change_pct_30d: round((r() - 0.45) * 40) })),
    get_crypto_comparison: (a) => perSymbol(a.cryptocurrencies, (s, r) => ({ return_pct: round((r() - 0.4) * 50), volatility: round(0.4 + r() * 0.8) })),
    get_defi_metrics: (a) => perSymbol(a.cryptocurrencies ?? ["ETH"], (s, r) => ({ tvl_b: round(1 + r() * 60) })),
    get_crypto_sentiment: (a) => perSymbol(a.cryptocurrencies, (s, r) => ({ fear_greed: Math.floor(10 + r() * 80) })),
  },
  "portfolio-optimization": {
    optimize_portfolio: (a) => {
      const syms = (a.portfolio ?? []).map((p: { symbol: string }) => p.symbol.toUpperCase());
      const r = rng("opt" + syms.join() + (a.optimization_goal ?? ""));
      const raw = syms.map(() => 0.2 + r());
      const sum = raw.reduce((x: number, y: number) => x + y, 0);
      return {
        goal: a.optimization_goal ?? "max_sharpe",
        weights: Object.fromEntries(syms.map((s: string, i: number) => [s, round(raw[i] / sum, 3)])),
        expected_return: round(0.06 + r() * 0.12, 3),
        expected_vol: round(0.1 + r() * 0.15, 3),
      };
    },
    get_portfolio_metrics: (a) => {
      const r = rng("pm" + JSON.stringify(a.portfolio));
      return { annual_return: round(0.04 + r() * 0.16, 3), annual_vol: round(0.1 + r() * 0.2, 3), sharpe: round(0.3 + r() * 1.5) };
    },
    get_rebalancing_recommendations: (a) => ({
      trades: (a.target_portfolio ?? a.current_portfolio ?? []).map((t: { symbol: string; weight: number }) => {
        const cur = (a.current_portfolio ?? []).find((c: { symbol: string }) => c.symbol === t.symbol)?.weight ?? 0;
        return { symbol: t.symbol, from: cur, to: t.weight, action: t.weight > cur ? "buy" : t.weight < cur ? "sell" : "hold" };
      }),
    }),
    get_asset_allocation: (a) => {
      const r = rng("alloc" + JSON.stringify(a.portfolio));
      return { by_sector: Object.fromEntries((a.portfolio ?? []).map((p: { symbol: string; weight: number }) => [p.symbol, { sector: pick(r, SECTORS), weight: p.weight }])) };
    },
    get_efficient_frontier: (a) => {
      const r = rng("ef" + (a.symbols ?? []).join());
      const pts = Math.min(Number(a.points ?? 10), 20);
      return { points: Array.from({ length: pts }, (_, i) => ({ vol: round(0.08 + i * 0.01, 3), ret: round(0.03 + Math.sqrt(i) * 0.025 + r() * 0.005, 3) })) };
    },
  },
  "macroeconomic-insights": {
    analyze_macro: () => {
      const r = rng("macro");
      return {
        fed_funds_rate: round(3.25 + r() * 1.25),
        cpi_yoy: round(2 + r() * 1.6),
        ten_year_yield: round(3.6 + r() * 1.1),
        yield_curve_2s10s_bps: Math.floor(-40 + r() * 100),
        unemployment: round(3.8 + r() * 0.9, 1),
        regime: pick(r, ["late-cycle expansion", "soft landing", "slowdown"]),
      };
    },
  },
  "financial-statement": {
    get_financial_overview: (a) => perSymbol(a.symbols, (s, r) => ({ ...stockCore(s, r), sector: pick(r, SECTORS) })),
    get_income_statement: (a) =>
      perSymbol(a.symbols, (s, r) => {
        const rev = 10 + r() * 380;
        return { revenue_b: round(rev, 1), gross_margin: round(0.3 + r() * 0.45, 3), net_income_b: round(rev * (0.05 + r() * 0.25), 1) };
      }),
    get_balance_sheet: (a) => perSymbol(a.symbols, (s, r) => ({ total_assets_b: round(30 + r() * 500, 1), total_debt_b: round(5 + r() * 120, 1), cash_b: round(5 + r() * 90, 1) })),
    get_cash_flow: (a) => perSymbol(a.symbols, (s, r) => ({ operating_cf_b: round(5 + r() * 120, 1), capex_b: round(1 + r() * 40, 1) })),
    get_financial_growth_analysis: (a) => perSymbol(a.symbols, (s, r) => ({ revenue_cagr: round(-0.02 + r() * 0.3, 3), eps_cagr: round(-0.05 + r() * 0.35, 3) })),
    get_financial_health_analysis: (a) => perSymbol(a.symbols, (s, r) => ({ current_ratio: round(0.8 + r() * 2.2), debt_to_equity: round(0.1 + r() * 2), interest_coverage: round(3 + r() * 40, 1) })),
    get_financial_efficiency_analysis: (a) => perSymbol(a.symbols, (s, r) => ({ roe: round(0.05 + r() * 0.4, 3), roic: round(0.04 + r() * 0.3, 3), asset_turnover: round(0.3 + r() * 1.2) })),
    get_financial_ratios: (a) => perSymbol(a.symbols, (s, r) => ({ pe: round(12 + r() * 40), ps: round(1 + r() * 15), ev_ebitda: round(6 + r() * 30), net_margin: round(0.03 + r() * 0.3, 3) })),
  },
  "options-analysis": {
    analyze_options: (a) =>
      perSymbol(a.symbols, (s, r) => ({ atm_iv: round(0.2 + r() * 0.5, 3), put_call_ratio: round(0.5 + r() * 0.9), iv_rank: Math.floor(r() * 100), strategy: a.strategy ?? "none" })),
    get_options_chain: (a) =>
      perSymbol(a.symbols, (s, r) => {
        const spot = 40 + r() * 460;
        return {
          spot: round(spot),
          calls: [0.95, 1, 1.05].map((k) => ({ strike: round(spot * k), mid: round(spot * (0.02 + r() * 0.05)), delta: round(0.3 + r() * 0.4) })),
        };
      }),
  },
  "institutional-ownership": {
    get_institutional_ownership_overview: (a) => perSymbol(a.symbols, (s, r) => ({ institutional_pct: round(0.45 + r() * 0.4, 3), holders: Math.floor(800 + r() * 4000) })),
    get_top_institutional_holders: (a) =>
      perSymbol(a.symbols, (s, r) => ({ holders: INSTITUTIONS.slice(0, Math.min(Number(a.top_n ?? 5), 7)).map((n) => ({ name: n, pct: round(1 + r() * 8) })) })),
    get_institutional_ownership_changes: (a) => perSymbol(a.symbols, (s, r) => ({ new_positions: Math.floor(r() * 200), increased: Math.floor(r() * 900), decreased: Math.floor(r() * 900) })),
    get_insider_transactions: (a) => perSymbol(a.symbols, (s, r) => ({ net_shares_90d: Math.floor((r() - 0.7) * 2e6), transactions: Math.floor(r() * 25) })),
  },
  "etf-analysis": {
    get_etf_basic_info: (a) => perSymbol(a.symbols, (s, r) => ({ expense_ratio: round(0.03 + r() * 0.6, 3), aum_b: round(1 + r() * 500, 1), asset_class: "Equity" })),
    get_etf_performance: (a) => perSymbol(a.symbols, (s, r) => ({ return_pct: round((r() - 0.4) * 20), volatility: round(0.1 + r() * 0.2, 3) })),
    get_etf_price_history: (a) => perSymbol(a.symbols, (s, r) => ({ series: priceSeries(r, 80 + r() * 400, 15) })),
    get_etf_top_holdings: (a) => perSymbol(a.symbols, (s, r) => ({ holdings: ["AAPL", "MSFT", "NVDA", "AMZN", "META", "GOOGL"].map((h) => ({ symbol: h, weight: round(2 + r() * 6) })) })),
    get_etf_sector_breakdown: (a) => perSymbol(a.symbols, (s, r) => Object.fromEntries(SECTORS.map((x) => [x, round(r() * 30)]))),
    get_etf_risk_metrics: (a) => perSymbol(a.symbols, (s, r) => ({ beta: round(0.7 + r() * 0.6), max_drawdown_pct: round(-5 - r() * 20) })),
  },
};

export async function mockToolCall(target: ToolTarget, tool: string, args: Record<string, unknown>) {
  const handler = HANDLERS[target]?.[tool];
  if (!handler) throw new Error(`Unknown tool ${target}/${tool}`);
  // Simulate Lambda + yfinance latency so the trace/timing UI is realistic.
  const r = rng(tool + JSON.stringify(args));
  await new Promise((res) => setTimeout(res, 250 + Math.floor(r() * 650)));
  return { source: "mock", as_of: "2026-12-14", tool, result: handler(args) };
}
