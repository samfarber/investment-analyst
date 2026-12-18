"""market-insights target: indices, stocks, movers, sectors, history."""

from datetime import datetime, timezone

import yfinance as yf

from common import (
    cached, closes, info, int_arg, pct_change, per_symbol, per_symbol_share, period_arg, pick, rsi,
    sample_keep_latest, symbols_arg, ticker,
)

INDICES = {"^GSPC": "S&P 500", "^DJI": "Dow Jones", "^IXIC": "Nasdaq Composite", "^RUT": "Russell 2000", "^VIX": "VIX"}

# SPDR sector ETFs are the standard, liquid proxy for sector performance.
SECTOR_ETFS = {
    "XLK": "Technology", "XLV": "Health Care", "XLF": "Financials", "XLE": "Energy",
    "XLY": "Consumer Discretionary", "XLP": "Consumer Staples", "XLI": "Industrials",
    "XLU": "Utilities", "XLB": "Materials", "XLRE": "Real Estate", "XLC": "Communication Services",
}


def _perf(symbols: dict[str, str], period: str) -> dict:
    px = closes(list(symbols), period)
    out = {}
    for sym, name in symbols.items():
        if sym in px:
            s = px[sym].dropna()
            if len(s):
                out[name] = {"symbol": sym, "last": s.iloc[-1], "change_pct": pct_change(s)}
    return out


def get_market_summary(args):
    period = period_arg(args, default="1d")
    # 1d of daily bars is a single point; use 5d so "today vs yesterday" works.
    window = "5d" if period == "1d" else period
    idx = {k: v for k, v in INDICES.items() if not args.get("indices") or k in args["indices"] or v in args["indices"]}
    out = {"timeframe": period, "indices": _perf(idx or INDICES, window)}
    if args.get("sectors", True):
        out["sectors"] = _perf(SECTOR_ETFS, window)
    return out


def _ts(epoch):
    try:
        return datetime.fromtimestamp(int(epoch), tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError, OSError):
        return None


def get_stock_analysis(args):
    syms = symbols_arg(args)
    period = period_arg(args)
    kinds = set(args.get("analysis_type") or ["all"])
    want = lambda k: "all" in kinds or k in kinds  # noqa: E731
    px = closes(syms, "1y")  # 1y so 50/200-day averages are meaningful

    def one(s):
        i = info(s)
        out = {"name": i.get("shortName"), "price": i.get("currentPrice") or i.get("regularMarketPrice"),
               # The live price is intraday, while change_pct and the technicals use
               # daily closes. Saying so explains why "price" can differ from the
               # latest close in a history tool.
               "price_type": "latest trade (intraday while the market is open)",
               "price_as_of": _ts(i.get("regularMarketTime")),
               "previous_close": i.get("previousClose")}
        if s in px:
            p = px[s].dropna()
            window = closes([s], period)
            out["change_pct"] = pct_change(window[s]) if s in window else None
            if want("technical"):
                out["technical"] = {
                    "rsi_14": rsi(p),
                    "sma_50": p.tail(50).mean() if len(p) >= 50 else None,
                    "sma_200": p.tail(200).mean() if len(p) >= 200 else None,
                    "high_52w": i.get("fiftyTwoWeekHigh"),
                    "low_52w": i.get("fiftyTwoWeekLow"),
                }
        if want("fundamental"):
            out["fundamental"] = pick(i, [
                "marketCap", "trailingPE", "forwardPE", "pegRatio", "priceToBook", "profitMargins",
                "revenueGrowth", "earningsGrowth", "returnOnEquity", "debtToEquity", "dividendYield", "sector",
            ])
        if want("price_targets"):
            out["price_targets"] = pick(i, [
                "targetMeanPrice", "targetHighPrice", "targetLowPrice", "recommendationKey", "numberOfAnalystOpinions",
            ])
        return out

    return {"timeframe": period, "stocks": per_symbol(syms, one)}


def get_market_movers(args):
    n = int_arg(args, "count", 5, 1, 15)

    def screen(name):
        res = cached(("screen", name, n), lambda: yf.screen(name, count=n))
        return [
            {"symbol": q.get("symbol"), "name": q.get("shortName"), "price": q.get("regularMarketPrice"),
             "change_pct": q.get("regularMarketChangePercent")}
            for q in res.get("quotes", [])
        ]

    return {"market": "US", "gainers": screen("day_gainers"), "losers": screen("day_losers"), "most_active": screen("most_actives")}


def get_sector_performance(args):
    period = period_arg(args)
    perf = _perf(SECTOR_ETFS, "5d" if period == "1d" else period)
    ranked = sorted(perf.items(), key=lambda kv: kv[1]["change_pct"] or -1e9, reverse=True)
    return {"timeframe": period, "sectors": dict(ranked)}


def get_historical_data(args):
    syms = symbols_arg(args)
    period = period_arg(args)
    interval = args.get("interval") if args.get("interval") in ("1h", "1d", "5d", "1wk", "1mo") else "1d"
    # ~30 chars per bar in the compact format: 60 bars for 1-2 symbols, 40 for 3, 30 for 4.
    max_bars = per_symbol_share(len(syms), 120, lo=20, hi=60)

    def one(s):
        h = cached(("hist", s, period, interval), lambda: ticker(s).history(period=period, interval=interval))
        h = h[["Open", "High", "Low", "Close", "Volume"]].dropna(subset=["Close"])
        if h.empty:
            return {"error": "no price data"}
        fmt = "%Y-%m-%d %H:%M" if interval == "1h" else "%Y-%m-%d"
        sampled = sample_keep_latest(h, max_bars)
        return {
            # Essentials FIRST: these must survive even if a caller truncates.
            # The change is computed over the FULL window, before sampling.
            "last_close": round(float(h["Close"].iloc[-1]), 2),
            "last_date": h.index[-1].strftime(fmt),
            "change_pct": pct_change(h["Close"]),
            "period_high": round(float(h["High"].max()), 2),
            "period_low": round(float(h["Low"].min()), 2),
            "bars_in_window": int(len(h)),
            # Compact column format (about a third the size of one object per bar).
            "series": {
                "date": [d.strftime(fmt) for d in sampled.index],
                "close": [round(float(x), 2) for x in sampled["Close"]],
                "volume": [int(x) for x in sampled["Volume"]],
            },
            **({"sampling": f"{len(sampled)} of {len(h)} bars, evenly spaced, latest kept"} if len(sampled) < len(h) else {}),
        }

    return {"timeframe": period, "interval": interval, "data": per_symbol(syms, one)}

TOOLS = {
    "get_market_summary": get_market_summary,
    "get_stock_analysis": get_stock_analysis,
    "get_market_movers": get_market_movers,
    "get_sector_performance": get_sector_performance,
    "get_historical_data": get_historical_data,
}
