import { z } from "zod";
import { checkAgentOutput } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/agent-output-check";
const jsonValue = z.lazy(() => z.union([
  z.null(), z.boolean(), z.string().max(16_384), z.number().finite(),
  z.array(jsonValue).max(256), z.record(z.string(), jsonValue),
]));
const schemaValue = z.record(z.string(), jsonValue);

const inputsZod = z.object({
  schema: schemaValue.describe("Bounded JSON Schema subset: type, properties, required, items, enum, numeric/string bounds, and additionalProperties."),
  output: jsonValue.describe("The candidate tool output to validate."),
}).strict();

const errorZod = z.object({ path: z.string(), code: z.string(), message: z.string() });
const outputsZod = z.object({
  valid: z.boolean(),
  errors: z.array(errorZod).max(50),
  checkedAt: z.string(),
  schemaSummary: z.object({ type: z.string(), propertyCount: z.number().int(), properties: z.array(z.string()) }),
  evidence: z.object({
    validator: z.literal("agent-output-check-v1"),
    maxDepth: z.number().int(),
    maxErrors: z.number().int(),
    errorCount: z.number().int(),
    inputType: z.string(),
  }),
});

export const tool = {
  slug: "agent-output-check",
  version: "1.0.0",
  displayName: "Agent Output Check",
  description: "Validate a candidate agent-tool result against a bounded JSON Schema subset and return structured field-level errors. This is a read-only schema check for builder and verifier workflows, not a claim that the upstream tool or data is correct.",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["agent", "builders", "output", "schema", "verification", "receipts"],
  inputs: {
    type: "object",
    properties: {
      schema: {
        type: "object",
        description: "Bounded JSON Schema subset; supports type, properties, required, items, enum, min/max, pattern, and additionalProperties.",
        example: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
      },
      output: { description: "Candidate JSON output to check.", example: { ok: true } },
    },
    required: ["schema", "output"],
    additionalProperties: false,
  },
  inputsZod,
  outputs: {
    type: "object",
    properties: {
      valid: { type: "boolean" },
      errors: { type: "array", description: "At most 50 structured validation errors with JSON paths." },
      checkedAt: { type: "string", format: "date-time" },
      schemaSummary: { type: "object" },
      evidence: { type: "object", description: "Validator version and bounded-check limits." },
    },
    required: ["valid", "errors", "checkedAt", "schemaSummary", "evidence"],
  },
  outputsZod,
  pricing: {
    x402: { usdc: "0.01", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75", network: "eip155:8453", description: "Bounded agent output schema validation receipt." },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  onChain: { toolId: 902 },
  rateLimits: { perIp: { rpm: 120 }, perWallet: { rpm: 1200 } },
  cache: { keyFields: ["schema", "output"], ttlMs: 300_000, cdnMaxAge: 300, cdnSMaxAge: 300, swrSec: 600 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  allowedMethods: ["POST"],
  endpoint: ENDPOINT,

};

export async function handler({ input }) {
  return checkAgentOutput(input);
}
