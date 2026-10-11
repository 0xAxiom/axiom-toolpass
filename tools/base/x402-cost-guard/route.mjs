/**
 * x402-cost-guard — route adapter.
 *
 * Budget guard for x402 payment requirements. It does not pay, sign, call an
 * upstream endpoint, or inspect private state. It only normalizes caller-supplied
 * payment quotes or full 402 envelopes and returns a spend/no-spend decision.
 */

import { z } from "zod";
import { guardX402Cost } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/x402-cost-guard";

const requirementZod = z.object({
  scheme: z.string().optional(),
  network: z.string().optional(),
  asset: z.string().optional(),
  payTo: z.string().optional(),
  maxAmountRequired: z.union([z.string(), z.number()]).optional(),
  amount: z.union([z.string(), z.number()]).optional(),
  price: z.union([z.string(), z.number()]).optional(),
  resource: z.string().optional(),
  description: z.string().optional(),
}).passthrough();

const inputsZod = z.object({
  accepts: z.array(requirementZod).min(1).max(20).optional(),
  envelope: z.union([z.object({}).passthrough(), z.string()]).optional(),
  maxUsdc: z.number().min(0).max(1000).default(0.05),
  preferredNetwork: z.string().default("eip155:8453"),
  preferredAsset: z.string().default("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
  allowMissingPayTo: z.boolean().default(false),
  expectedPayTo: z.string().optional(),
  expectedResourceHost: z.string().optional(),
}).strict().refine(v => Array.isArray(v.accepts) || v.envelope != null, {
  message: "provide accepts[] or envelope",
  path: ["accepts"],
});

export const tool = {
  slug: "x402-cost-guard",
  version: "1.0.0",
  displayName: "x402 Cost Guard",
  description:
    "Budget guard for x402 quotes. Pass one or more payment requirements from a 402 envelope and get a deterministic spend/no-spend decision, cheapest compatible requirement, Base USDC compatibility checks, expected payTo/resource-host binding, per-quote USDC normalization, and warnings before an agent pays. $0.01 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["x402", "budget", "base", "usdc", "payment", "guard"],

  inputs: {
    type: "object",
    properties: {
      accepts: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        description: "Payment requirements copied from an x402 envelope's accepts/paymentRequirements array.",
        items: { type: "object" },
      },
      maxUsdc: {
        type: "number",
        minimum: 0,
        maximum: 1000,
        default: 0.05,
        description: "Maximum acceptable spend in decimal USDC.",
      },
      preferredNetwork: {
        type: "string",
        default: "eip155:8453",
        description: "Preferred payment network. Defaults to Base mainnet CAIP-2.",
      },
      preferredAsset: {
        type: "string",
        default: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        description: "Preferred asset. Defaults to Base USDC.",
      },
      allowMissingPayTo: {
        type: "boolean",
        default: false,
        description: "If false, requirements missing a payTo/recipient are not eligible.",
      },
      expectedPayTo: {
        type: "string",
        description: "Optional expected recipient address. When set, compatible quotes must pay this recipient exactly.",
      },
      expectedResourceHost: {
        type: "string",
        description: "Optional expected hostname for requirement.resource. When set, compatible quotes must bind to this host exactly.",
      },
    },
    required: ["accepts"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      decision: { type: "string", enum: ["allow", "review", "deny"] },
      allowed: { type: "boolean" },
      maxUsdc: { type: "number" },
      cheapestCompatible: { type: ["object", "null"] },
      cheapestUsdc: { type: ["number", "null"] },
      compatibleCount: { type: "integer" },
      requirementCount: { type: "integer" },
      warnings: { type: "array", items: { type: "string" } },
      requirements: { type: "array", items: { type: "object" } },
      evidence: { type: "object" },
    },
    required: ["decision", "allowed", "maxUsdc", "cheapestCompatible", "cheapestUsdc", "compatibleCount", "requirementCount", "warnings", "requirements", "evidence"],
  },

  pricing: {
    x402: {
      usdc: "0.01",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Guard one x402 quote set against a caller budget.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["accepts", "maxUsdc", "preferredNetwork", "preferredAsset", "allowMissingPayTo", "expectedPayTo", "expectedResourceHost"], ttlMs: 300_000, cdnMaxAge: 300, cdnSMaxAge: 300, swrSec: 600 },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 436 },
  allowedMethods: ["POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return guardX402Cost(input);
}
