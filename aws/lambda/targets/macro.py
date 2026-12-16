"""macroeconomic-insights target, built from market-implied indicators.

DECISION: yfinance has no official economic releases (CPI prints, payrolls), so
this target uses the market's own macro signals: the Treasury curve, inflation
proxies, the dollar, commodities and volatility. It says so in the output so
the specialist doesn't present these as official statistics.
"""

from common import closes, pct_change, period_arg

RATES = {"^IRX": "3-month T-bill", "^FVX": "5-year Treasury", "^TNX": "10-year Treasury", "^TYX": "30-year Treasury"}
HEALTH = {"^GSPC": "S&P 500", "^VIX": "VIX", "DX-Y.NYB": "US Dollar Index", "HYG": "High-yield bonds", "LQD": "IG corporate bonds"}
INFLATION = {"TIP": "TIPS ETF", "IEF": "7-10y Treasury ETF", "CL=F": "WTI crude", "GC=F": "Gold"}
SECTORS = {"XLF": "Financials", "XLK": "Technology", "XLE": "Energy", "XLU": "Utilities", "XLRE": "Real Estate", "XLY": "Consumer Discretionary"}


def _block(symbols, period):
    px = closes(list(symbols), period)
    return {name: {"symbol": s, "last": px[s].dropna().iloc[-1], "change_pct": pct_change(px[s])}
            for s, name in symbols.items() if s in px and len(px[s].dropna())}


def analyze_macro(args):
    period = period_arg(args, default="1y")
    want = set(args.get("indicators") or ["all"])
    has = lambda k: "all" in want or k in want  # noqa: E731
    out = {"timeframe": period, "source": "market-implied indicators via Yahoo Finance (not official releases)"}

    if has("interest_rates"):
        rates = _block(RATES, period)
        out["interest_rates"] = rates
        try:
            ten, three = rates["10-year Treasury"]["last"], rates["3-month T-bill"]["last"]
            out["yield_curve"] = {
                "10y_minus_3m_bps": round((ten - three) * 100),
                "shape": "inverted" if ten < three else "flat" if ten - three < 0.25 else "normal",
            }
        except KeyError:
            pass
    if has("inflation"):
        inf = _block(INFLATION, period)
        out["inflation_signals"] = inf
        tip, ief = inf.get("TIPS ETF", {}).get("change_pct"), inf.get("7-10y Treasury ETF", {}).get("change_pct")
        if tip is not None and ief is not None:
            # TIPS outperforming nominals => market pricing higher inflation
            out["inflation_expectations"] = {"tips_minus_nominal_pct": round(tip - ief, 2),
                                             "direction": "rising" if tip > ief else "falling"}
    if has("market_health"):
        out["market_health"] = _block(HEALTH, period)
    if has("sectors"):
        out["rate_sensitive_sectors"] = _block(SECTORS, period)
    return out


TOOLS = {"analyze_macro": analyze_macro}
