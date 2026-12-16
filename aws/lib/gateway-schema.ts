/**
 * zod tool contracts -> AgentCore Gateway inline tool schemas.
 *
 * DECISION: lib/aws/tool-contracts.ts is the single source of truth for the tool
 * interface. The gateway's schemas are GENERATED from it at deploy time, and
 * the Vercel agents discover them back from the gateway over MCP. Nothing is
 * hand-copied, so the gateway catalog and the offline mock can't drift apart.
 *
 * The gateway's SchemaDefinition supports only
 * type / description / properties / required / items: no enum, min/max or
 * defaults. Allowed values are therefore folded into the description, where
 * the model still sees them, and the Lambdas validate inputs themselves.
 */
import { z } from "zod";
import { TOOL_CONTRACTS } from "../../lib/aws/tool-contracts";

type Json = Record<string, any>;
export type SchemaDefinition = {
  type: "string" | "number" | "integer" | "boolean" | "object" | "array";
  description?: string;
  properties?: Record<string, SchemaDefinition>;
  required?: string[];
  items?: SchemaDefinition;
};

function convert(node: Json): SchemaDefinition {
  // Optional fields can surface as anyOf/oneOf wrappers; take the non-null branch.
  const branch = node.anyOf ?? node.oneOf;
  if (branch) return convert(branch.find((b: Json) => b.type !== "null") ?? branch[0]);

  const notes: string[] = [];
  if (node.description) notes.push(node.description);
  if (Array.isArray(node.enum)) notes.push(`One of: ${node.enum.join(", ")}`);
  if (node.minItems !== undefined || node.maxItems !== undefined) {
    notes.push(`${node.minItems ?? 0}-${node.maxItems ?? "any"} items`);
  }

  const type = (node.enum && !node.type ? "string" : node.type) as SchemaDefinition["type"];
  const out: SchemaDefinition = { type };
  if (notes.length) out.description = notes.join(". ");
  if (type === "object") {
    out.properties = Object.fromEntries(Object.entries(node.properties ?? {}).map(([k, v]) => [k, convert(v as Json)]));
    if (node.required?.length) out.required = node.required;
  }
  if (type === "array" && node.items) out.items = convert(node.items);
  return out;
}

export function gatewayToolSchemas(target: keyof typeof TOOL_CONTRACTS) {
  return Object.entries(TOOL_CONTRACTS[target]).map(([name, c]) => ({
    name,
    description: c.description,
    inputSchema: convert(z.toJSONSchema(c.input as z.ZodType, { target: "draft-7", io: "input" }) as Json),
  }));
}
