"""sentiment-analysis target: news headlines + analyst ratings.

DECISION: headline sentiment is scored with a small finance word list, not an
LLM. It is deterministic, free, and fast inside the Lambda, and the score
comes with the headlines so the specialist model can judge them itself. A
production system would swap in a proper financial sentiment model.
"""

import re

from common import cached, info, per_symbol, pick, symbols_arg, ticker

POS = {"beat", "beats", "surge", "surges", "soar", "soars", "jump", "jumps", "rally", "rallies", "record", "upgrade",
       "upgrades", "upgraded", "outperform", "bullish", "growth", "strong", "raise", "raises", "raised", "gain", "gains",
       "profit", "buy", "boost", "boosts", "expands", "win", "wins", "approval", "partnership", "rebound"}
NEG = {"miss", "misses", "plunge", "plunges", "sink", "sinks", "fall", "falls", "drop", "drops", "slump", "downgrade",
       "downgrades", "downgraded", "underperform", "bearish", "weak", "cut", "cuts", "lawsuit", "probe", "investigation",
       "loss", "losses", "sell", "warning", "warns", "recall", "decline", "declines", "erases", "fears", "layoffs", "tumble"}


def _score(text: str) -> float:
    words = re.findall(r"[a-z]+", text.lower())
    p = sum(w in POS for w in words)
    n = sum(w in NEG for w in words)
    return 0.0 if p + n == 0 else (p - n) / (p + n)


def _headlines(s: str, limit: int = 10) -> list[dict]:
    items = cached(("news", s), lambda: ticker(s).news or [])
    out = []
    for n in items[:limit]:
        c = n.get("content", n) or {}
        title = c.get("title") or ""
        if not title:
            continue
        out.append({
            "title": title,
            "publisher": (c.get("provider") or {}).get("displayName"),
            "published": (c.get("pubDate") or "")[:10],
            "score": round(_score(title + " " + (c.get("summary") or "")), 2),
        })
    return out


def _label(x: float | None) -> str:
    if x is None:
        return "unknown"
    return "positive" if x > 0.15 else "negative" if x < -0.15 else "neutral"


def get_news_sentiment(args):
    syms = symbols_arg(args)

    def one(s):
        hs = _headlines(s)
        avg = sum(h["score"] for h in hs) / len(hs) if hs else None
        return {"headline_count": len(hs), "avg_score": avg, "label": _label(avg), "headlines": hs}

    return {"method": "finance lexicon on headlines (-1..1)", "sentiment": per_symbol(syms, one)}


def _ratings(s: str) -> dict:
    t = ticker(s)
    rec = cached(("recs", s), lambda: t.recommendations_summary)
    latest = rec.iloc[0].to_dict() if rec is not None and len(rec) else {}
    up = cached(("updown", s), lambda: t.upgrades_downgrades)
    recent = []
    if up is not None and len(up):
        for d, row in up.head(5).iterrows():
            recent.append({"date": d, "firm": row.get("Firm"), "action": row.get("Action"),
                           "to_grade": row.get("ToGrade"), "price_target": row.get("currentPriceTarget")})
    return {
        "counts": {k: latest.get(k) for k in ("strongBuy", "buy", "hold", "sell", "strongSell")},
        "price_targets": cached(("apt", s), lambda: t.analyst_price_targets),
        "consensus": pick(info(s), ["recommendationKey", "recommendationMean", "numberOfAnalystOpinions"]),
        "recent_actions": recent,
    }


def get_analyst_ratings(args):
    return {"ratings": per_symbol(symbols_arg(args), _ratings)}


def get_overall_sentiment(args):
    syms = symbols_arg(args)

    def one(s):
        hs = _headlines(s)
        news = sum(h["score"] for h in hs) / len(hs) if hs else None
        c = _ratings(s)["counts"]
        total = sum(v or 0 for v in c.values())
        # Map analyst counts onto -1..1: strong buy=+1 ... strong sell=-1
        analyst = None if not total else (
            (c.get("strongBuy") or 0) + 0.5 * (c.get("buy") or 0) - 0.5 * (c.get("sell") or 0) - (c.get("strongSell") or 0)
        ) / total
        parts = [x for x in (news, analyst) if x is not None]
        combined = sum(parts) / len(parts) if parts else None
        return {"news_score": news, "analyst_score": analyst, "combined": combined, "label": _label(combined)}

    return {"method": "mean of news lexicon score and analyst-count score", "sentiment": per_symbol(syms, one)}


TOOLS = {
    "get_news_sentiment": get_news_sentiment,
    "get_analyst_ratings": get_analyst_ratings,
    "get_overall_sentiment": get_overall_sentiment,
}
