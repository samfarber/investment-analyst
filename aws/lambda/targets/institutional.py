"""institutional-ownership target: 13F holders, changes, insider activity."""

from common import cached, int_arg, per_symbol, symbols_arg, ticker


def _major(s):
    df = cached(("major", s), lambda: ticker(s).major_holders)
    if df is None or df.empty:
        return {}
    return {str(k): v for k, v in df.iloc[:, 0].to_dict().items()}


def _inst(s):
    return cached(("inst", s), lambda: ticker(s).institutional_holders)


def get_institutional_ownership_overview(args):
    def one(s):
        m = _major(s)
        return {
            "institutions_pct_held": m.get("institutionsPercentHeld"),
            "institutions_float_pct_held": m.get("institutionsFloatPercentHeld"),
            "insiders_pct_held": m.get("insidersPercentHeld"),
            "institution_count": m.get("institutionsCount"),
        }
    return {"ownership": per_symbol(symbols_arg(args), one)}


def get_top_institutional_holders(args):
    n = int_arg(args, "top_n", 10, 1, 10)

    def one(s):
        df = _inst(s)
        if df is None or df.empty:
            return []
        return df.head(n).rename(columns={"Date Reported": "reported", "pctHeld": "pct_held", "pctChange": "pct_change"}).to_dict("records")
    return {"note": "From 13F filings; Yahoo lists the top 10 holders.", "holders": per_symbol(symbols_arg(args), one)}


def get_institutional_ownership_changes(args):
    def one(s):
        df = _inst(s)
        if df is None or df.empty or "pctChange" not in df:
            return {"error": "no holder change data"}
        inc, dec = df[df["pctChange"] > 0], df[df["pctChange"] < 0]
        return {
            "top_holders_increasing": len(inc),
            "top_holders_decreasing": len(dec),
            "biggest_increase": inc.nlargest(1, "pctChange")[["Holder", "pctChange"]].to_dict("records"),
            "biggest_decrease": dec.nsmallest(1, "pctChange")[["Holder", "pctChange"]].to_dict("records"),
            "as_of": df["Date Reported"].max() if "Date Reported" in df else None,
        }
    return {"scope": "top 10 institutional holders, latest 13F quarter", "changes": per_symbol(symbols_arg(args), one)}


def get_insider_transactions(args):
    def one(s):
        df = cached(("insider", s), lambda: ticker(s).insider_transactions)
        if df is None or df.empty:
            return {"transactions": []}
        txt = df.get("Text", "").astype(str).str.lower()
        buys, sells = df[txt.str.contains("purchase|buy")], df[txt.str.contains("sale|sell")]
        cols = [c for c in ("Start Date", "Insider", "Position", "Text", "Shares", "Value") if c in df]
        return {
            "recent_buy_count": len(buys),
            "recent_sell_count": len(sells),
            "net_shares_bought": float(buys["Shares"].sum() - sells["Shares"].sum()) if "Shares" in df else None,
            "transactions": df[cols].head(8).to_dict("records"),
        }
    return {"note": "Grants/awards are neither buys nor sells.", "insiders": per_symbol(symbols_arg(args), one)}


TOOLS = {
    "get_institutional_ownership_overview": get_institutional_ownership_overview,
    "get_top_institutional_holders": get_top_institutional_holders,
    "get_institutional_ownership_changes": get_institutional_ownership_changes,
    "get_insider_transactions": get_insider_transactions,
}
