import * as cdk from "aws-cdk-lib";
import { InvestmentToolsStack } from "../lib/tools-stack";

const app = new cdk.App();

new InvestmentToolsStack(app, "InvestmentAnalystTools", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: app.node.tryGetContext("region") ?? "us-east-1",
  },
  description: "Investment Analyst: AgentCore Gateway (MCP) + yfinance Lambdas, called by the Vercel agent layer",
  tags: { app: "investment-analyst-vercel-ai" },
});
