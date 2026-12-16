"""risk-analysis target: volatility, beta, VaR, drawdown, correlation."""

import math

from common import (
    ann_vol, beta, closes, daily_returns, hist_var, max_drawdown, period_arg, sharpe, sortino,
    stats_period, symbols_arg,
)


def _bench(args):
    b = str(args.get("benchmark") or "^GSPC").upper()
    return b if len(b) <= 15 else "^GSPC"


def _prices(syms, args, extra=()):
    period = stats_period(period_arg(args))
    px = closes(list(dict.fromkeys([*syms, *extra])), period)
    return period, px, daily_returns(px)


def get_volatility_analysis(args):
    syms = symbols_arg(args)
    period, px, r = _prices(syms, args)
    out = {}
    for s in syms:
        if s not in r:
            out[s] = {"error": "no price data"}
            continue
        rs = r[s].dropna()
        out[s] = {
            "annualized_volatility": ann_vol(rs),
            "recent_10d_volatility": ann_vol(rs.tail(10)),
            "worst_day_pct": rs.min() * 100 if len(rs) else None,
            "best_day_pct": rs.max() * 100 if len(rs) else None,
        }
    return {"lookback": period, "volatility": out}


def get_risk_metrics(args):
    syms = symbols_arg(args)
    bench = _bench(args)
    period, px, r = _prices(syms, args, [bench])
    out = {}
    for s in syms:
        if s not in r:
            out[s] = {"error": "no price data"}
            continue
        b, r2 = beta(r[s], r[bench]) if bench in r else (None, None)
        out[s] = {
            "beta": b,
            "r_squared": r2,
            "annualized_volatility": ann_vol(r[s]),
            "var_95_daily_pct": hist_var(r[s], 0.95),
            "max_drawdown_pct": max_drawdown(px[s]),
            "sharpe": sharpe(r[s]),
            "sortino": sortino(r[s]),
        }
    return {"lookback": period, "benchmark": bench, "risk_free_rate_assumed": 0.04, "metrics": out}


def get_correlation_analysis(args):
    syms = symbols_arg(args)
    if len(syms) < 2:
        return {"error": "need at least 2 symbols"}
    period, px, r = _prices(syms, args)
    corr = r[[s for s in syms if s in r]].corr()
    pairs = [
        {"pair": f"{a}/{b}", "correlation": corr.loc[a, b]}
        for i, a in enumerate(corr.columns)
        for b in corr.columns[i + 1:]
    ]
    return {"lookback": period, "matrix": corr.round(3).to_dict(), "pairs": sorted(pairs, key=lambda p: p["correlation"])}


def get_var_analysis(args):
    syms = symbols_arg(args)
    period, px, r = _prices(syms, args)
    amount = float(args.get("investment_amount") or 100_000)
    levels = [c for c in (args.get("confidence_levels") or [0.95, 0.99]) if 0.5 < float(c) < 1][:3]
    out = {}
    for s in syms:
        if s not in r:
            out[s] = {"error": "no price data"}
            continue
        rs = r[s].dropna()
        out[s] = {}
        for c in levels:
            v1 = hist_var(rs, float(c))
            out[s][f"var_{int(float(c) * 100)}"] = {
                "one_day_pct": v1,
                "one_day_usd": amount * v1 / 100 if v1 is not None else None,
                # square-root-of-time scaling: a standard, assumption-laden approximation
                "ten_day_usd": amount * v1 / 100 * math.sqrt(10) if v1 is not None else None,
            }
    return {"lookback": period, "method": "historical simulation", "investment_amount": amount, "var": out}


def get_beta_analysis(args):
    syms = symbols_arg(args)
    bench = _bench(args)
    period, px, r = _prices(syms, args, [bench])
    out = {}
    for s in syms:
        b, r2 = beta(r[s], r[bench]) if s in r and bench in r else (None, None)
        out[s] = {"beta": b, "r_squared": r2, "interpretation": None if b is None else (
            "more volatile than benchmark" if b > 1.1 else "less volatile than benchmark" if b < 0.9 else "moves with benchmark")}
    return {"lookback": period, "benchmark": bench, "beta": out}


TOOLS = {
    "get_volatility_analysis": get_volatility_analysis,
    "get_risk_metrics": get_risk_metrics,
    "get_correlation_analysis": get_correlation_analysis,
    "get_var_analysis": get_var_analysis,
    "get_beta_analysis": get_beta_analysis,
}
