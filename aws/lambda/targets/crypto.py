"""crypto-intelligence target. Yahoo quotes crypto as e.g. BTC-USD."""

from common import ann_vol, closes, daily_returns, info, pct_change, period_arg, pick, rsi, symbols_arg
from targets.sentiment import _headlines, _label

MAJORS = ["BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "BNB-USD", "DOGE-USD", "ADA-USD"]
# Yahoo disambiguates some tickers with an id suffix (Uniswap is UNI7083-USD).
# MKR omitted: Maker migrated tokens and Yahoo reports a stale market cap of 0.
DEFI = ["UNI7083-USD", "AAVE-USD", "LINK-USD", "LDO-USD"]


def _pairs(args, key="cryptocurrencies", required=True):
    syms = symbols_arg(args, key, max_n=6, required=required)
    return [s if "-" in s else f"{s}-USD" for s in syms]


def get_crypto_market_overview(args):
    period = period_arg(args, default="5d")
    px = closes(MAJORS, period)
    assets = {}
    for s in MAJORS:
        if s in px:
            i = info(s)
            assets[s] = {"price": px[s].dropna().iloc[-1], "change_pct": pct_change(px[s]),
                         "market_cap": i.get("marketCap"), "volume_24h": i.get("volume24Hr") or i.get("volume")}
    caps = {k: v["market_cap"] for k, v in assets.items() if v.get("market_cap")}
    total = sum(caps.values())
    return {
        "timeframe": period,
        "assets": assets,
        "top_assets_market_cap": total or None,
        "btc_share_of_top_assets_pct": caps.get("BTC-USD", 0) / total * 100 if total else None,
        "note": "Dominance is computed over the listed major assets, not the whole crypto market.",
    }


def get_crypto_analysis(args):
    syms = _pairs(args)
    period = period_arg(args)
    px = closes(syms, period)
    r = daily_returns(px)
    out = {}
    for s in syms:
        if s not in px:
            out[s] = {"error": "no data (check symbol, e.g. BTC-USD)"}
            continue
        p = px[s].dropna()
        out[s] = {"price": p.iloc[-1], "change_pct": pct_change(p), "annualized_volatility": ann_vol(r[s]),
                  "rsi_14": rsi(p), "period_high": p.max(), "period_low": p.min()}
    return {"timeframe": period, "analysis": out}


def get_crypto_comparison(args):
    a = get_crypto_analysis(args)
    ranked = sorted(a["analysis"].items(), key=lambda kv: kv[1].get("change_pct") or -1e9, reverse=True)
    return {"timeframe": a["timeframe"], "ranked_by_return": [{"symbol": k, **v} for k, v in ranked]}


def get_defi_metrics(args):
    syms = _pairs(args, required=False) or DEFI
    px = closes(syms, "1mo")
    out = {}
    for s in syms:
        i = info(s)
        out[s] = {**pick(i, ["marketCap", "volume24Hr", "circulatingSupply"]),
                  "change_1mo_pct": pct_change(px[s]) if s in px else None}
    return {"tokens": out, "note": "Protocol TVL is not available from Yahoo Finance; token market data only."}


def get_crypto_sentiment(args):
    out = {}
    for s in _pairs(args):
        hs = _headlines(s, 8)
        avg = sum(h["score"] for h in hs) / len(hs) if hs else None
        out[s] = {"news_score": avg, "label": _label(avg), "headlines": [h["title"] for h in hs[:5]]}
    return {"sentiment": out}


TOOLS = {
    "get_crypto_market_overview": get_crypto_market_overview,
    "get_crypto_analysis": get_crypto_analysis,
    "get_crypto_comparison": get_crypto_comparison,
    "get_defi_metrics": get_defi_metrics,
    "get_crypto_sentiment": get_crypto_sentiment,
}
