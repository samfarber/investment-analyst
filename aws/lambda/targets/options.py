"""options-analysis target: chains, implied volatility, Black-Scholes Greeks.

Yahoo supplies quotes and implied volatility; Greeks are computed here with
Black-Scholes (no dividends, r = 4%), which is the usual first-order approximation.
"""

import math
from datetime import date, datetime

from common import ann_vol, cached, closes, daily_returns, info, int_arg, per_symbol, per_symbol_share, symbols_arg, ticker

R = 0.04


def _ncdf(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def _npdf(x):
    return math.exp(-x * x / 2) / math.sqrt(2 * math.pi)


def greeks(kind, S, K, T, iv):
    if not (S and K and T > 0 and iv and iv > 0):
        return {}
    d1 = (math.log(S / K) + (R + iv * iv / 2) * T) / (iv * math.sqrt(T))
    d2 = d1 - iv * math.sqrt(T)
    call = kind == "call"
    return {
        "delta": _ncdf(d1) if call else _ncdf(d1) - 1,
        "gamma": _npdf(d1) / (S * iv * math.sqrt(T)),
        "theta_per_day": (-(S * _npdf(d1) * iv) / (2 * math.sqrt(T))
                          - (R * K * math.exp(-R * T) * (_ncdf(d2) if call else -_ncdf(-d2)))) / 365,
        "vega_per_1pct": S * _npdf(d1) * math.sqrt(T) / 100,
    }


def _expirations(s, rng, n):
    exps = list(cached(("opt-exp", s), lambda: ticker(s).options) or [])
    today = date.today()
    dte = [(e, (datetime.strptime(e, "%Y-%m-%d").date() - today).days) for e in exps]
    # Skip expiries under 2 days when longer ones exist: 0-1 DTE options have
    # distorted implied volatility and say little about positioning or strategy.
    usable = [x for x in dte if x[1] >= 2] or dte
    band = {"near": (0, 30), "mid": (30, 90), "far": (90, 10_000)}.get(rng)
    if band:
        return ([x for x in usable if band[0] <= x[1] < band[1]] or usable)[:n]
    # "all" (the default for analysis): spread the picks across the curve
    # (~10, 35, 75, 150 days) instead of taking the n nearest. Taking the nearest
    # gave e.g. 0 and 3 DTE on a Thursday: no term structure, poor input for
    # choosing a strategy.
    picked = []
    for target in (10, 35, 75, 150):
        if len(picked) >= n:
            break
        best = min((x for x in usable if x not in picked), key=lambda x: abs(x[1] - target), default=None)
        if best:
            picked.append(best)
    return sorted(picked, key=lambda x: x[1])

def _chain(s, args, default_range):
    spot = (info(s).get("currentPrice") or info(s).get("regularMarketPrice"))
    kinds = {"calls": ["call"], "puts": ["put"]}.get(args.get("option_type"), ["call", "put"])
    money = args.get("moneyness") or "all"
    per_exp = int_arg(args, "max_strikes_per_expiration", 5, 1, 10)
    out = []
    for exp, days in _expirations(s, args.get("expiration_range") or default_range, int_arg(args, "max_expirations", 2, 1, 4)):
        ch = cached(("chain", s, exp), lambda: ticker(s).option_chain(exp))
        T = max(days, 1) / 365
        for kind in kinds:
            df = (ch.calls if kind == "call" else ch.puts).copy()
            if spot:
                df["dist"] = (df["strike"] - spot).abs()
                itm = df["inTheMoney"]
                if money == "in_the_money":
                    df = df[itm]
                elif money == "out_of_the_money":
                    df = df[~itm]
                df = df.sort_values("dist")
            for _, row in df.head(per_exp).sort_values("strike").iterrows():
                iv = float(row.get("impliedVolatility") or 0)
                out.append({
                    "expiration": exp, "days": days, "type": kind, "strike": row["strike"],
                    "bid": row.get("bid"), "ask": row.get("ask"), "last": row.get("lastPrice"),
                    "volume": row.get("volume"), "open_interest": row.get("openInterest"),
                    "implied_volatility": iv, **greeks(kind, spot, row["strike"], T, iv),
                })
    return spot, out


def _compact(c):
    """Round contract fields: full float precision roughly doubles the payload for no analytic value."""
    out = dict(c)
    for k in ("strike", "bid", "ask", "last"):
        if isinstance(out.get(k), float):
            out[k] = round(out[k], 2)
    for k in ("implied_volatility", "delta", "gamma", "theta_per_day", "vega_per_1pct"):
        if isinstance(out.get(k), float):
            out[k] = round(out[k], 4)
    return out


def _closest(contracts, spot, n):
    """The n contracts nearest the money (the ones that matter for IV, positioning and
    strategy), returned in expiration/type/strike order."""
    if spot:
        contracts = sorted(contracts, key=lambda c: abs(c["strike"] - spot))
    keep = contracts[:n]
    return [_compact(c) for c in sorted(keep, key=lambda c: (c["days"], c["type"], c["strike"]))]


def get_options_chain(args):
    syms = symbols_arg(args)
    # ~280 chars per compact contract: up to 28 for one symbol, 7 each for four (~8K max).
    budget = per_symbol_share(len(syms), 28, lo=6, hi=28)

    def one(s):
        spot, contracts = _chain(s, args, "near")
        return {"spot": spot, "contracts_considered": len(contracts),
                "contracts": _closest(contracts, spot, budget)}
    return {"risk_free_rate_assumed": R, "contracts_per_symbol_cap": budget, "chains": per_symbol(syms, one)}

STRATEGY_NOTES = {
    "covered_call": "Long stock + short OTM call: income, caps upside.",
    "protective_put": "Long stock + long OTM put: downside insurance for a premium.",
    "iron_condor": "Short OTM put spread + short OTM call spread: profits if price stays in a range; benefits from high IV.",
    "long_straddle": "Long ATM call + put: profits from a big move either way; needs realized vol > implied.",
    "bull_call_spread": "Long lower-strike call, short higher-strike call: capped bullish bet, cheaper than a call.",
    "bear_put_spread": "Long higher-strike put, short lower-strike put: capped bearish bet.",
}


def analyze_options(args):
    syms = symbols_arg(args)
    sample_n = per_symbol_share(len(syms), 24, lo=4, hi=12)

    def one(s):
        spot, contracts = _chain(s, {**args, "moneyness": "all"}, "all")
        atm = [c for c in contracts if spot and abs(c["strike"] - spot) / spot < 0.05 and c["implied_volatility"]]
        atm_iv = sum(c["implied_volatility"] for c in atm) / len(atm) if atm else None
        px = closes([s], "3mo")
        rv = ann_vol(daily_returns(px[s])) if s in px else None
        call_oi = sum(c["open_interest"] or 0 for c in contracts if c["type"] == "call")
        put_oi = sum(c["open_interest"] or 0 for c in contracts if c["type"] == "put")
        strat = args.get("strategy") or "none"
        return {
            "spot": spot,
            "atm_implied_volatility": atm_iv,
            "realized_volatility_3mo": rv,
            "iv_minus_rv": atm_iv - rv if atm_iv and rv else None,
            "put_call_open_interest_ratio": put_oi / call_oi if call_oi else None,
            "strategy": strat,
            "strategy_note": STRATEGY_NOTES.get(strat),
            # Stats above use ALL contracts; only the illustrative sample is size-capped.
            "sample_contracts": _closest(contracts, spot, sample_n),
        }
    return {"analysis": per_symbol(syms, one)}


TOOLS = {"analyze_options": analyze_options, "get_options_chain": get_options_chain}
