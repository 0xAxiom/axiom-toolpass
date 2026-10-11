/**
 * base-ecosystem-radar — route adapter.
 *
 * Real-time Base ecosystem intelligence: new verified contracts, trending
 * tokens by holder count, network stats (gas, tx volume, addresses), and
 * 14-day transaction trend chart. No input required — returns the current
 * state of the Base ecosystem in one call.
 *
 * Data via Blockscout /api/v2 — no API key required.
 * Paid at $0.03 USDC per call; AXIOM Tool Pass holders bypass via SIWE.
 * 5-minute cache (no key fields — same for all callers).
 */

import { z } from "zod";
import { scanEcosystem } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/base-ecosystem-radar";

const inputsZod = z.object({}).strict();

export const tool = {
  slug: "base-ecosystem-radar",
  version: "1.0.0",
  displayName: "Base Ecosystem Radar",
  description:
    "Real-time Base ecosystem intelligence. Returns new verified smart contracts (name, address, proxy status), top-15 tokens by holder count (price, volume, market cap), network stats (gas prices, total addresses, block time, TVL), and 14-day transaction trend chart. No input required. Powered by Blockscout. 5min cache. $0.03 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["base", "ecosystem", "trending", "contracts", "tokens", "tvl", "gas", "radar"],

  inputs: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      chain: { type: "string", description: "Always 'base'" },
      fetchedAt: { type: "string", format: "date-time" },
      network: {
        type: ["object", "null"],
        description: "Base network stats: blocks, txs, addresses, gas, market cap, TVL",
        properties: {
          totalBlocks: { type: ["integer", "null"] },
          totalTransactions: { type: ["integer", "null"] },
          totalAddresses: { type: ["integer", "null"] },
          avgBlockTimeMs: { type: ["number", "null"] },
          gasUsedToday: { type: ["string", "null"] },
          gasPricesGwei: {
            type: ["object", "null"],
            properties: {
              slow: { type: ["number", "null"] },
              average: { type: ["number", "null"] },
              fast: { type: ["number", "null"] },
            },
          },
          marketCap: { type: ["string", "null"] },
          tvl: { type: ["string", "null"] },
        },
      },
      newContracts: {
        type: "array",
        description: "Recently verified smart contracts on Base (newest first)",
        items: {
          type: "object",
          properties: {
            address: { type: ["string", "null"] },
            name: { type: ["string", "null"] },
            compilerVersion: { type: ["string", "null"] },
            optimizationEnabled: { type: ["boolean", "null"] },
            txCount: { type: ["integer", "null"] },
            verifiedAt: { type: ["string", "null"] },
            isProxy: { type: "boolean" },
            implementationAddress: { type: ["string", "null"] },
          },
        },
      },
      trendingTokens: {
        type: "array",
        description: "Top-15 ERC-20 tokens on Base by holder count",
        items: {
          type: "object",
          properties: {
            address: { type: ["string", "null"] },
            name: { type: ["string", "null"] },
            symbol: { type: ["string", "null"] },
            holderCount: { type: ["integer", "null"] },
            transferCount: { type: ["integer", "null"] },
            priceUsd: { type: ["number", "null"] },
            volume24hUsd: { type: ["number", "null"] },
            circulatingMarketCapUsd: { type: ["number", "null"] },
            type: { type: "string" },
          },
        },
      },
      txTrend14d: {
        type: "array",
        description: "Daily transaction counts for the last 14 days",
        items: {
          type: "object",
          properties: {
            date: { type: ["string", "null"] },
            txCount: { type: ["integer", "null"] },
          },
        },
      },
    },
    required: ["chain", "fetchedAt", "network", "newContracts", "trendingTokens", "txTrend14d"],
  },

  pricing: {
    x402: {
      usdc: "0.03",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Base ecosystem radar scan micropayment",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },

  cache: {
    keyFields: [],
    ttlMs: 300_000,
    cdnMaxAge: 300,
    cdnSMaxAge: 300,
    swrSec: 600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 193 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler() {
  return scanEcosystem();
}
