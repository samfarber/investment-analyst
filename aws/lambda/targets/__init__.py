"""Gateway target name -> tool registry. Names match the AgentCore Gateway targets."""

from targets import crypto, etf, financial, institutional, macro, market, options, portfolio, risk, sentiment

TARGETS = {
    "market-insights": market.TOOLS,
    "risk-analysis": risk.TOOLS,
    "sentiment-analysis": sentiment.TOOLS,
    "crypto-intelligence": crypto.TOOLS,
    "portfolio-optimization": portfolio.TOOLS,
    "macroeconomic-insights": macro.TOOLS,
    "financial-statement": financial.TOOLS,
    "options-analysis": options.TOOLS,
    "institutional-ownership": institutional.TOOLS,
    "etf-analysis": etf.TOOLS,
}
