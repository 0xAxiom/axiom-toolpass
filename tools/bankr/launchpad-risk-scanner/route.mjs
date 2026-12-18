/**
 * launchpad-risk-scanner — route adapter.
 *
 * Composite risk analysis for launchpad tokens. Aggregates deployer history,
 * holder concentration, liquidity depth, and social signals into a 0-100
 * risk score with per-signal breakdown.
 *
 * x402-paid: $1.00 USDC per call. 5-minute cache per address.
 */

import { z } from "zod";
import { scanToken } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/launchpad-risk-scanner";

const ADDR_RX = /^0x[0-9a-fA-F]{40}$/;

const inputsZod = z.object({
  address: z.preprocess(
    v => (typeof v === "string" ? v.trim().toLowerCase() : v),
    z.string().regex(ADDR_RX, "must be a valid 0x token address"),
  ),
}).strict();

export const tool = {
  slug:        "launchpad-risk-scanner",
  version:     "1.0.0",
  displayName: "Launchpad Token Risk Scanner",
  description:
    "Composite research analysis for launchpad tokens (Bankr, Clanker, etc.). Aggregates deployer track record (win rate, total launches, avg mcap), holder concentration (top-10 wallet share), liquidity depth and volume-to-liquidity ratio, social signal presence, and trading activity into a 0-100 risk score with per-signal breakdown. Use the evidence to inspect a token before routing it for review; the caller's trading decision remains external to this tool.",
  category: "bankr",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["bankr", "launchpad", "risk", "token", "due-diligence", "base", "defi"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type:        "string",
        description: "Token contract address on Base (0x + 40 hex chars)",
        pattern:     "^0x[0-9a-fA-F]{40}$",
      },
    },
    required:             ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:    { type: "string" },
      name:       { type: ["string", "null"] },
      symbol:     { type: ["string", "null"] },
      riskScore:  { type: "integer", minimum: 0, maximum: 100, description: "0 = safe, 100 = maximum risk" },
      riskTier:   { type: "string", enum: ["minimal", "low", "moderate", "high", "critical"] },
      flags:      { type: "array", items: { type: "string" }, description: "Risk signals detected" },
      positives:  { type: "array", items: { type: "string" }, description: "Positive signals detected" },
      signals: {
        type: "object",
        properties: {
          deployer:  { type: "object", description: "Deployer wallet analysis" },
          holders:   { type: "object", description: "Holder concentration analysis" },
          liquidity: { type: "object", description: "DEX liquidity analysis" },
          token:     { type: "object", description: "Token metadata analysis" },
        },
      },
      fetchedAt: { type: "string", format: "date-time" },
    },
    required: ["address", "riskScore", "riskTier", "flags", "positives", "signals", "fetchedAt"],
  },

  pricing: {
    x402: {
      usdc: "1.00",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Composite launchpad token risk analysis — deployer, holders, liquidity, social",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },

  cache: {
    keyFields:  ["address"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled:  true,
  onChain: { toolId: 1078 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler(ctx) {
  const { address } = ctx.input;
  return scanToken(address);
}
