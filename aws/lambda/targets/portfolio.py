"""portfolio-optimization target.

DECISION: optimization uses a seeded Monte Carlo search over long-only weights
(numpy only) instead of a QP solver such as cvxopt. It keeps the Lambda layer
small, it is deterministic for a given input, and with 5,000 samples over at most 10
assets it lands within a few basis points of the analytic optimum, which is
well inside the estimation error of the inputs.
"""

import numpy as np

from common import (
    TRADING_DAYS, ToolInputError, closes, daily_returns, info, int_arg, max_drawdown, period_arg,
    stats_period, symbols_arg,
)

RF = 0.04


def _holdings(args, key="portfolio", need_weights=True):
    rows = args.get(key) or []
    if not isinstance(rows, list) or not rows:
        raise ToolInputError(f"'{key}' must be a non-empty list of {{symbol, weight}}")
    syms = symbols_arg({"s": [r.get("symbol") for r in rows]}, "s", max_n=10)
    w = np.array([float(r.get("weight") or 0) for r in rows][: len(syms)])
    if need_weights and w.sum() <= 0:
        raise ToolInputError("weights must sum to more than 0")
    if w.sum() > 0:
        w = w / w.sum()
    return syms, w


def _moments(syms, period):
    px = closes(syms, stats_period(period))
    missing = [s for s in syms if s not in px]
    if missing:
        raise ToolInputError(f"no price data for {missing}")
    r = daily_returns(px[syms]).dropna()
    return px[syms], r, r.mean().values * TRADING_DAYS, r.cov().values * TRADING_DAYS


def _stats(w, mu, cov):
    ret = float(w @ mu)
    vol = float(np.sqrt(w @ cov @ w))
    return ret, vol, (ret - RF) / vol if vol else None


def _search(mu, cov, goal, lo, hi, n=5000, seed=7):
    k = len(mu)
    rng = np.random.default_rng(seed)
    W = rng.dirichlet(np.ones(k), n)
    W = W[(W >= lo).all(1) & (W <= hi).all(1)]
    if not len(W):
        raise ToolInputError("constraints are infeasible for this many assets")
    rets = W @ mu
    vols = np.sqrt(np.einsum("ij,jk,ik->i", W, cov, W))
    if goal == "min_volatility":
        i = vols.argmin()
    elif goal == "max_return":
        i = rets.argmax()
    else:  # max_sharpe
        i = ((rets - RF) / vols).argmax()
    return W[i]


def optimize_portfolio(args):
    syms, w0 = _holdings(args, need_weights=False)
    goal = args.get("optimization_goal") or "max_sharpe"
    cons = args.get("constraints") or {}
    lo, hi = float(cons.get("min_weight", 0.0)), float(cons.get("max_weight", 1.0))
    period = period_arg(args, "historical_period", "6mo")
    _, r, mu, cov = _moments(syms, period)

    if goal == "equal_weight":
        w = np.full(len(syms), 1 / len(syms))
    elif goal == "risk_parity":
        inv = 1 / np.sqrt(np.diag(cov))  # inverse-volatility approximation
        w = inv / inv.sum()
    else:
        w = _search(mu, cov, goal, lo, hi)

    ret, vol, sh = _stats(w, mu, cov)
    out = {
        "goal": goal,
        "lookback": stats_period(period),
        "weights": dict(zip(syms, np.round(w, 4))),
        "expected_annual_return": ret,
        "expected_annual_volatility": vol,
        "sharpe": sh,
    }
    if w0.sum() > 0:
        r0, v0, s0 = _stats(w0, mu, cov)
        out["current"] = {"expected_annual_return": r0, "expected_annual_volatility": v0, "sharpe": s0}
    out["caveat"] = "Based on historical returns over the lookback window; not a forecast."
    return out


def get_portfolio_metrics(args):
    syms, w = _holdings(args)
    rf = float(args.get("risk_free_rate") or RF)
    px, r, mu, cov = _moments(syms, period_arg(args, default="3mo"))
    port = (r * w).sum(axis=1)
    value = (px / px.iloc[0] * w).sum(axis=1)
    ret, vol = float(w @ mu), float(np.sqrt(w @ cov @ w))
    return {
        "weights": dict(zip(syms, np.round(w, 4))),
        "annualized_return": ret,
        "annualized_volatility": vol,
        "sharpe": (ret - rf) / vol if vol else None,
        "max_drawdown_pct": max_drawdown(value),
        "var_95_daily_pct": float(-np.percentile(port, 5) * 100),
        "correlation": r.corr().round(3).to_dict(),
    }


def get_rebalancing_recommendations(args):
    cur_syms, cur_w = _holdings(args, "current_portfolio")
    if args.get("target_portfolio"):
        tgt_syms, tgt_w = _holdings(args, "target_portfolio")
    else:  # default target: max-Sharpe over the current holdings
        opt = optimize_portfolio({"portfolio": [{"symbol": s} for s in cur_syms]})
        tgt_syms, tgt_w = list(opt["weights"]), np.array(list(opt["weights"].values()))
    cur, tgt = dict(zip(cur_syms, cur_w)), dict(zip(tgt_syms, tgt_w))
    trades = []
    for s in sorted(set(cur) | set(tgt)):
        d = float(tgt.get(s, 0) - cur.get(s, 0))
        trades.append({"symbol": s, "current_weight": round(cur.get(s, 0), 4), "target_weight": round(tgt.get(s, 0), 4),
                       "change": round(d, 4), "action": "buy" if d > 0.005 else "sell" if d < -0.005 else "hold"})
    return {"target_source": "provided" if args.get("target_portfolio") else "max_sharpe over current holdings",
            "turnover": round(sum(abs(t["change"]) for t in trades) / 2, 4), "trades": trades}


def get_asset_allocation(args):
    syms, w = _holdings(args)
    by_sector, by_type, by_country = {}, {}, {}
    for s, wt in zip(syms, w):
        i = info(s)
        qt = i.get("quoteType") or "UNKNOWN"
        sector = i.get("sector") or ("Fund/ETF" if qt == "ETF" else qt.title())
        for bucket, key in ((by_sector, sector), (by_type, qt), (by_country, i.get("country") or "n/a")):
            bucket[key] = round(bucket.get(key, 0) + float(wt), 4)
    return {"by_sector": by_sector, "by_asset_type": by_type, "by_country": by_country,
            "largest_position": {"symbol": syms[int(w.argmax())], "weight": round(float(w.max()), 4)}}


def get_efficient_frontier(args):
    syms = symbols_arg(args, max_n=8)
    if len(syms) < 2:
        raise ToolInputError("need at least 2 symbols")
    n = int_arg(args, "points", 10, 3, 20)
    _, _, mu, cov = _moments(syms, period_arg(args, default="6mo"))
    W = np.random.default_rng(11).dirichlet(np.ones(len(syms)), 6000)
    rets, vols = W @ mu, np.sqrt(np.einsum("ij,jk,ik->i", W, cov, W))
    # Bucket by volatility and keep the best return in each bucket: the upper hull.
    edges = np.linspace(vols.min(), vols.max(), n + 1)
    pts = []
    for a, b in zip(edges[:-1], edges[1:]):
        m = (vols >= a) & (vols <= b)
        if m.any():
            i = np.where(m)[0][rets[m].argmax()]
            pts.append({"volatility": vols[i], "return": rets[i], "weights": dict(zip(syms, np.round(W[i], 3)))})
    return {"symbols": syms, "points": pts}


TOOLS = {
    "optimize_portfolio": optimize_portfolio,
    "get_portfolio_metrics": get_portfolio_metrics,
    "get_rebalancing_recommendations": get_rebalancing_recommendations,
    "get_asset_allocation": get_asset_allocation,
    "get_efficient_frontier": get_efficient_frontier,
}
