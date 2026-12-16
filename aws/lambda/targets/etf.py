"""etf-analysis target: profile, performance, holdings, sectors, risk."""

from common import (
    ann_vol, beta, cached, closes, daily_returns, info, int_arg, max_drawdown, pct_change, per_symbol, period_arg,
    pick, sharpe, symbols_arg, ticker,
)


def _funds(s):
    return ticker(s).funds_data


def get_etf_basic_info(args):
    def one(s):
        i = info(s)
        f = _funds(s)
        ops = cached(("fops", s), lambda: f.fund_operations)
        expense = None
        if ops is not None and not ops.empty and "Annual Report Expense Ratio" in ops.index:
            expense = ops.loc["Annual Report Expense Ratio"].iloc[0]
        return {**pick(i, ["longName", "fundFamily", "category", "totalAssets", "yield", "navPrice", "fundInceptionDate"]),
                **cached(("fov", s), lambda: f.fund_overview or {}), "expense_ratio": expense}
    return {"etfs": per_symbol(symbols_arg(args), one)}


def get_etf_performance(args):
    syms = symbols_arg(args)
    period = period_arg(args, default="3mo")
    px = closes(syms, period)
    r = daily_returns(px)
    return {"timeframe": period, "performance": {
        s: {"return_pct": pct_change(px[s]), "annualized_volatility": ann_vol(r[s]), "sharpe": sharpe(r[s]),
            "max_drawdown_pct": max_drawdown(px[s])} if s in px else {"error": "no data"}
        for s in syms}}


def get_etf_price_history(args):
    syms = symbols_arg(args)
    period = period_arg(args, default="3mo")
    n = int_arg(args, "max_points", 30, 5, 60) or 30
    px = closes(syms, period)
    out = {}
    for s in syms:
        if s in px:
            p = px[s].dropna()
            step = max(1, len(p) // n)
            out[s] = [{"date": d, "close": v} for d, v in p.iloc[::step].items()]
    return {"timeframe": period, "history": out}


def get_etf_top_holdings(args):
    n = int_arg(args, "top_n", 10, 1, 25)

    def one(s):
        df = cached(("fth", s), lambda: _funds(s).top_holdings)
        if df is None or df.empty:
            return {"holdings": []}
        top = df.head(n).reset_index()
        return {"holdings": top.to_dict("records"), "top_n_weight": float(top["Holding Percent"].sum())}
    return {"etfs": per_symbol(symbols_arg(args), one)}


def get_etf_sector_breakdown(args):
    def one(s):
        sectors = cached(("fsw", s), lambda: _funds(s).sector_weightings) or {}
        return {"sectors": dict(sorted(sectors.items(), key=lambda kv: kv[1], reverse=True)),
                "asset_classes": cached(("fac", s), lambda: _funds(s).asset_classes) or {}}
    return {"etfs": per_symbol(symbols_arg(args), one)}


def get_etf_risk_metrics(args):
    syms = symbols_arg(args)
    period = period_arg(args, default="3mo")
    px = closes([*syms, "SPY"], period)
    r = daily_returns(px)
    out = {}
    for s in syms:
        if s not in r:
            out[s] = {"error": "no data"}
            continue
        b, r2 = beta(r[s], r["SPY"]) if "SPY" in r else (None, None)
        out[s] = {"beta_vs_spy": b, "r_squared": r2, "annualized_volatility": ann_vol(r[s]),
                  "max_drawdown_pct": max_drawdown(px[s]), "beta_3y_reported": info(s).get("beta3Year")}
    return {"timeframe": period, "risk": out}


TOOLS = {
    "get_etf_basic_info": get_etf_basic_info,
    "get_etf_performance": get_etf_performance,
    "get_etf_price_history": get_etf_price_history,
    "get_etf_top_holdings": get_etf_top_holdings,
    "get_etf_sector_breakdown": get_etf_sector_breakdown,
    "get_etf_risk_metrics": get_etf_risk_metrics,
}
