/**
 * What STAYS on AWS: the customer's governed tool layer.
 *
 *   Vercel agent ──MCP (HTTPS + Cognito JWT)──▶ AgentCore Gateway ──IAM──▶ 10 data Lambdas ──▶ Yahoo Finance
 *
 * This is deliberately the same shape as the original AgentCore deployment
 * (gateway + one Lambda target per data domain + Cognito-issued JWTs), so the
 * migration only changes WHO calls the gateway: the agents moved to Vercel,
 * the tool layer did not move.
 */
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as agentcore from "aws-cdk-lib/aws-bedrockagentcore";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";
import { TOOL_CONTRACTS } from "../../lib/aws/tool-contracts";
import { gatewayToolSchemas } from "./gateway-schema";

const TARGETS = Object.keys(TOOL_CONTRACTS) as (keyof typeof TOOL_CONTRACTS)[];
const SCOPE_NAME = "invoke";

export class InvestmentToolsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ---------------------------------------------------------------------
    // Inbound auth: Cognito machine-to-machine (OAuth client_credentials).
    // The Vercel app is a CONFIDENTIAL client: it exchanges its id/secret for
    // a 1-hour access token, and the gateway validates that JWT.
    // ---------------------------------------------------------------------
    const pool = new cognito.UserPool(this, "ToolsUserPool", {
      userPoolName: "investment-analyst-tools",
      selfSignUpEnabled: false, // no human users: this pool only issues M2M tokens
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    pool.addDomain("Domain", {
      // Domain prefixes are global; the account id keeps this one unique.
      cognitoDomain: { domainPrefix: `invest-analyst-tools-${this.account}` },
    });
    const resourceServer = pool.addResourceServer("ToolsApi", {
      identifier: "investment-analyst-tools",
      scopes: [{ scopeName: SCOPE_NAME, scopeDescription: "Invoke research tools through AgentCore Gateway" }],
    });
    const invokeScope = cognito.OAuthScope.resourceServer(resourceServer, { scopeName: SCOPE_NAME, scopeDescription: "" });
    const client = pool.addClient("VercelAgentClient", {
      userPoolClientName: "vercel-investment-analyst",
      generateSecret: true,
      oAuth: { flows: { clientCredentials: true }, scopes: [invokeScope] },
      accessTokenValidity: cdk.Duration.hours(1),
      authFlows: {}, // no user-password flows
    });

    // ---------------------------------------------------------------------
    // Data Lambdas: one function per gateway target (same layout as the
    // original), all from one code package + one yfinance layer.
    // ---------------------------------------------------------------------
    const layer = new lambda.LayerVersion(this, "YFinanceLayer", {
      code: lambda.Code.fromAsset(path.join(__dirname, "../build/layer")),
      compatibleRuntimes: [lambda.Runtime.PYTHON_3_13],
      compatibleArchitectures: [lambda.Architecture.X86_64],
      description: "yfinance 1.8 + pandas + numpy",
    });
    const code = lambda.Code.fromAsset(path.join(__dirname, "../lambda"), {
      exclude: ["**/__pycache__/**", "requirements.txt"],
    });

    const functions = TARGETS.map((target) => {
      const fn = new lambda.Function(this, `Fn-${target}`, {
        functionName: `invest-tools-${target}`,
        runtime: lambda.Runtime.PYTHON_3_13,
        // x86_64 because some yfinance dependencies (curl_cffi, lxml) are
        // most reliably published as x86_64 manylinux wheels.
        architecture: lambda.Architecture.X86_64,
        handler: "handler.handler",
        code,
        layers: [layer],
        // pandas + numpy import takes ~1-2s on a cold start; 1 GB also buys
        // proportionally more CPU for that import.
        memorySize: 1024,
        timeout: cdk.Duration.seconds(30),
        environment: { TARGET: target, CACHE_TTL_S: "300" },
        logGroup: new logs.LogGroup(this, `Logs-${target}`, {
          logGroupName: `/aws/lambda/invest-tools-${target}`,
          retention: logs.RetentionDays.TWO_WEEKS,
          removalPolicy: cdk.RemovalPolicy.DESTROY,
        }),
      });
      return { target, fn };
    });

    // ---------------------------------------------------------------------
    // Gateway service role: may invoke exactly these 10 functions, nothing
    // else. Trust is pinned to this account's gateways (confused-deputy guard).
    // ---------------------------------------------------------------------
    const gatewayRole = new iam.Role(this, "GatewayRole", {
      assumedBy: new iam.ServicePrincipal("bedrock-agentcore.amazonaws.com", {
        conditions: {
          StringEquals: { "aws:SourceAccount": this.account },
          ArnLike: { "aws:SourceArn": `arn:aws:bedrock-agentcore:${this.region}:${this.account}:gateway/*` },
        },
      }),
      description: "AgentCore Gateway -> investment data Lambdas",
    });
    const invokePolicy = new iam.Policy(this, "GatewayInvokePolicy", {
      roles: [gatewayRole],
      statements: [
        new iam.PolicyStatement({
          actions: ["lambda:InvokeFunction"],
          resources: functions.map(({ fn }) => fn.functionArn),
        }),
      ],
    });

    const gateway = new agentcore.CfnGateway(this, "Gateway", {
      name: "investment-analyst-tools",
      description: "MCP tool catalog for the investment research agents",
      protocolType: "MCP",
      authorizerType: "CUSTOM_JWT",
      authorizerConfiguration: {
        customJwtAuthorizer: {
          discoveryUrl: `https://cognito-idp.${this.region}.amazonaws.com/${pool.userPoolId}/.well-known/openid-configuration`,
          // Cognito client_credentials tokens carry client_id (no aud), so
          // the gateway authorizes by client id.
          allowedClients: [client.userPoolClientId],
        },
      },
      roleArn: gatewayRole.roleArn,
    });

    for (const { target, fn } of functions) {
      const t = new agentcore.CfnGatewayTarget(this, `Target-${target}`, {
        gatewayIdentifier: gateway.attrGatewayIdentifier,
        name: target, // becomes the MCP tool prefix: "<target>___<tool>"
        description: `Financial data tools: ${target}`,
        targetConfiguration: {
          mcp: {
            lambda: {
              lambdaArn: fn.functionArn,
              toolSchema: { inlinePayload: gatewayToolSchemas(target) },
            },
          },
        },
        credentialProviderConfigurations: [{ credentialProviderType: "GATEWAY_IAM_ROLE" }],
      });
      // The gateway checks it can reach the target at creation time, so the
      // invoke permission must exist first.
      t.node.addDependency(invokePolicy);
    }

    // ---------------------------------------------------------------------
    // Outputs = what the Vercel project needs. The client SECRET is
    // intentionally NOT an output (outputs are visible in the console and
    // in CloudFormation APIs); read it with describe-user-pool-client.
    // ---------------------------------------------------------------------
    new cdk.CfnOutput(this, "GatewayUrl", { value: gateway.attrGatewayUrl });
    new cdk.CfnOutput(this, "TokenUrl", {
      value: `https://invest-analyst-tools-${this.account}.auth.${this.region}.amazoncognito.com/oauth2/token`,
    });
    new cdk.CfnOutput(this, "ClientId", { value: client.userPoolClientId });
    new cdk.CfnOutput(this, "UserPoolId", { value: pool.userPoolId });
    new cdk.CfnOutput(this, "Scope", { value: `investment-analyst-tools/${SCOPE_NAME}` });
  }
}
