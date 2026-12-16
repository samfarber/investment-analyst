"""financial-statement target: statements, growth, health, efficiency, ratios."""

import pandas as pd

from common import cached, info, int_arg, per_symbol, pick, symbols_arg, ticker

# Curated line items: full yfinance statements have 40-80 rows, most of which
# the model doesn't need. Keeping them small saves tokens (cost) on every call.
INCOME = ["Total Revenue", "Gross Profit", "Operating Income", "EBITDA", "Net Income", "Diluted EPS", "Research And Development"]
BALANCE = ["Total Assets", "Total Liabilities Net Minority Interest", "Stockholders Equity", "Cash And Cash Equivalents",
           "Total Debt", "Net Debt", "Current Assets", "Current Liabilities", "Inventory"]
CASHFLOW = ["Operating Cash Flow", "Capital Expenditure", "Free Cash Flow", "Repurchase Of Capital Stock", "Cash Dividends Paid"]


def _statement(s: str, kind: str, quarterly: bool) -> pd.DataFrame:
    attr = {"income": "income_stmt", "balance": "balance_sheet", "cashflow": "cashflow"}[kind]
    attr = f"quarterly_{attr}" if quarterly else attr
    return cached(("stmt", s, attr), lambda: getattr(ticker(s), attr))


def _rows(df: pd.DataFrame, rows: list[str], limit: int) -> list[dict]:
    if df is None or df.empty:
        return []
    df = df.iloc[:, :limit]
    out = []
    for col in df.columns:
        period = {"period_end": col}
        for r in rows:
            if r in df.index:
                period[r] = df.at[r, col]
        out.append(period)
    return out


def _stmt_tool(kind, rows):
    def tool(args):
        quarterly = args.get("period") == "quarterly"
        limit = int_arg(args, "limit", 4, 1, 8)
        return {
            "period": "quarterly" if quarterly else "annual",
            "statements": per_symbol(symbols_arg(args), lambda s: _rows(_statement(s, kind, quarterly), rows, limit)),
        }
    return tool


def get_financial_overview(args):
    def one(s):
        i = info(s)
        return pick(i, ["shortName", "sector", "industry", "country", "fullTimeEmployees", "marketCap", "enterpriseValue",
                        "totalRevenue", "revenueGrowth", "grossMargins", "operatingMargins", "profitMargins",
                        "trailingEps", "forwardEps", "trailingPE", "forwardPE", "recommendationKey", "targetMeanPrice"])
    return {"overview": per_symbol(symbols_arg(args), one)}


def get_financial_growth_analysis(args):
    years = {"1y": 2, "3y": 4, "5y": 5}.get(args.get("timeframe") or "3y", 4)

    def one(s):
        df = _statement(s, "income", False)
        out = {}
        for item in ("Total Revenue", "Net Income", "Diluted EPS", "Operating Income"):
            if df is None or item not in df.index:
                continue
            series = df.loc[item].dropna().iloc[:years][::-1]  # oldest -> newest
            if len(series) >= 2 and series.iloc[0] > 0:
                n = len(series) - 1
                out[item] = {
                    "values": dict(zip([str(c)[:10] for c in series.index], series.values)),
                    "cagr": (series.iloc[-1] / series.iloc[0]) ** (1 / n) - 1 if series.iloc[-1] > 0 else None,
                    "latest_yoy": series.iloc[-1] / series.iloc[-2] - 1 if series.iloc[-2] else None,
                }
        return out

    return {"note": "Yahoo provides up to ~4 annual periods", "growth": per_symbol(symbols_arg(args), one)}


def get_financial_health_analysis(args):
    def one(s):
        i = info(s)
        bs = _rows(_statement(s, "balance", False), BALANCE, 1)
        return {**pick(i, ["currentRatio", "quickRatio", "debtToEquity", "totalCash", "totalDebt", "freeCashflow"]),
                "latest_balance_sheet": bs[0] if bs else None}
    return {"health": per_symbol(symbols_arg(args), one)}


def get_financial_efficiency_analysis(args):
    def one(s):
        i = info(s)
        out = pick(i, ["returnOnAssets", "returnOnEquity", "grossMargins", "operatingMargins"])
        inc, bal = _statement(s, "income", False), _statement(s, "balance", False)
        try:
            rev = inc.loc["Total Revenue"].iloc[0]
            out["asset_turnover"] = rev / bal.loc["Total Assets"].iloc[0]
            if "Inventory" in bal.index and bal.loc["Inventory"].iloc[0]:
                cogs = inc.loc["Cost Of Revenue"].iloc[0] if "Cost Of Revenue" in inc.index else None
                out["inventory_turnover"] = cogs / bal.loc["Inventory"].iloc[0] if cogs else None
        except (KeyError, IndexError, TypeError, ZeroDivisionError):
            pass
        return out
    return {"efficiency": per_symbol(symbols_arg(args), one)}


def get_financial_ratios(args):
    kinds = set(args.get("ratio_types") or ["all"])
    val = ["trailingPE", "forwardPE", "pegRatio", "priceToBook", "priceToSalesTrailing12Months", "enterpriseToEbitda",
           "enterpriseToRevenue", "dividendYield"]
    prof = ["grossMargins", "operatingMargins", "profitMargins", "returnOnEquity", "returnOnAssets"]

    def one(s):
        i = info(s)
        out = {}
        if "all" in kinds or "valuation" in kinds:
            out["valuation"] = pick(i, val)
        if "all" in kinds or "profitability" in kinds:
            out["profitability"] = pick(i, prof)
        return out
    return {"ratios": per_symbol(symbols_arg(args), one)}


TOOLS = {
    "get_financial_overview": get_financial_overview,
    "get_income_statement": _stmt_tool("income", INCOME),
    "get_balance_sheet": _stmt_tool("balance", BALANCE),
    "get_cash_flow": _stmt_tool("cashflow", CASHFLOW),
    "get_financial_growth_analysis": get_financial_growth_analysis,
    "get_financial_health_analysis": get_financial_health_analysis,
    "get_financial_efficiency_analysis": get_financial_efficiency_analysis,
    "get_financial_ratios": get_financial_ratios,
}
