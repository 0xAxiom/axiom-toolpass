/**
 * agent-trust-score — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/agent-trust-score.mjs (4-line shim).
 *
 * Aggregates three live on-chain signals into a 0-100 trust score:
 *   1. AgentCheck certification status + hash verification
 *   2. ERC-8257 tool registry — tool count owned by this address
 *   3. Blockscout Base profile — tx count, ETH balance, ENS, wallet age
 *
 * x402-paid: $0.02 USDC per call. 5-minute cache per address.
 */

import { z } from "zod";
import { scoreAgent } from "./lib.mjs";

const ADDR_RX = /^0x[0-9a-fA-F]{40}$/;

const inputsZod = z.object({
  address: z.string().trim().regex(ADDR_RX, "address must be a checksummed or lowercase 0x… EVM address (42 chars)"),
}).strict();

const outputsZod = z.object({
  address:    z.string(),
  score:      z.number().int().min(0).max(100),
  tier:       z.enum(["unknown", "emerging", "established", "trusted", "elite"]),
  signals:    z.array(z.string()),
  dimensions: z.object({
    certified:     z.boolean(),
    toolsOnChain:  z.number().int(),
    txCount:       z.number().int(),
    ethBalance:    z.number(),
    ensName:       z.string().nullable(),
    walletAgeDays: z.number().int(),
  }),
  certHash:    z.string().nullable(),
  batteryHash: z.string().nullable(),
  checkedAt:   z.string(),
});

export const tool = {
  slug: "agent-trust-score",
  version: "1.0.0",
  displayName: "Agent Trust Score",
  description:
    "Composite 0-100 trust score for any Base agent or wallet. Aggregates AgentCheck certification (+30 pts), ERC-8257 tool footprint (+25 max), and Blockscout onchain profile (tx activity, wallet age, ETH balance, ENS). Returns tier label (unknown to elite) plus per-signal breakdown. For agent discovery, routing decisions, and pre-delegation trust checks.",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["agent", "trust", "erc-8257", "agentcheck", "reputation", "scoring", "base", "x402"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "EVM address to score (0x… 42 chars). Works for EOAs and contracts.",
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:    { type: "string", description: "Normalized (lowercase) input address." },
      score:      { type: "integer", minimum: 0, maximum: 100, description: "Composite trust score (0 = untrusted, 100 = maximum trust)." },
      tier:       { type: "string", enum: ["unknown", "emerging", "established", "trusted", "elite"], description: "Human-readable tier bucketed from score." },
      signals:    { type: "array", items: { type: "string" }, description: "Ordered list of scoring signals with individual point contributions." },
      dimensions: {
        type: "object",
        description: "Raw values used to compute the score.",
        properties: {
          certified:     { type: "boolean" },
          toolsOnChain:  { type: "integer" },
          txCount:       { type: "integer" },
          ethBalance:    { type: "number" },
          ensName:       { type: ["string", "null"] },
          walletAgeDays: { type: "integer" },
        },
      },
      certHash:    { type: ["string", "null"], description: "AgentCheck cert hash (bytes32) if present." },
      batteryHash: { type: ["string", "null"], description: "AgentCheck battery hash (bytes32) if present." },
      checkedAt:   { type: "string", format: "date-time", description: "ISO 8601 timestamp of this evaluation." },
    },
    required: ["address", "score", "tier", "signals", "dimensions", "checkedAt"],
    additionalProperties: false,
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Agent trust score — aggregates AgentCheck cert + ERC-8257 tool footprint + onchain Blockscout profile.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["address"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 132 },
  allowedMethods: ["GET", "POST"],

  endpoint: "https://www.clawbots.org/api/tools/agent-trust-score",
};

export async function handler({ input }) {
  try {
    return await scoreAgent(input.address);
  } catch (err) {
    // Never 500 — return a degraded "unknown" result rather than charging for an error
    console.error(JSON.stringify({ level: "error", at: "agent-trust-score.handler", err: err?.message }));
    const addr = input.address?.toLowerCase() ?? "0x";
    return {
      address: addr, score: 0, tier: "unknown",
      signals: ["scoring failed — all sources returned errors"],
      dimensions: { certified: false, toolsOnChain: 0, txCount: 0, ethBalance: 0, ensName: null, walletAgeDays: 0 },
      certHash: null, batteryHash: null, checkedAt: new Date().toISOString(),
    };
  }
}

