/**
 * token-info — route adapter.
 *
 * Returns raw ERC-20 token facts for any Base token: name, symbol, decimals,
 * total supply, holder count, transfer count, USD price, 24h volume,
 * circulating market cap, and top-10 holders with percentage share.
 *
 * Data via Blockscout /api/v2 — no API key required.
 * Paid at $0.02 USDC per call; AXIOM Tool Pass holders bypass via SIWE.
 * 5-minute cache keyed on token address.
 */

import { z } from "zod";
import { getTokenInfo } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/token-info";

const inputsZod = z.object({
  token: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "token must be a 0x-prefixed 40-char hex contract address"),
}).strict();

const holderSchema = z.object({
  address:    z.string().nullable(),
  ens:        z.string().nullable(),
  rawBalance: z.string(),
  share:      z.number().nullable(),
});

const outputsZod = z.object({
  token:                   z.string(),
  chain:                   z.literal("base"),
  fetchedAt:               z.string(),
  name:                    z.string().nullable(),
  symbol:                  z.string().nullable(),
  decimals:                z.number().int().nullable(),
  type:                    z.string(),
  totalSupply:             z.string().nullable(),
  holderCount:             z.number().int().nullable(),
  transferCount:           z.number().int().nullable(),
  priceUsd:                z.number().nullable(),
  volume24hUsd:            z.number().nullable(),
  circulatingMarketCapUsd: z.number().nullable(),
  topHolders:              z.array(holderSchema),
});

export const tool = {
  slug: "token-info",
  version: "1.0.0",
  displayName: "Token Info",
  description:
    "Raw ERC-20 token facts for any Base token. Returns name, symbol, decimals, total supply, holder count, transfer count, USD exchange rate, 24h trading volume, circulating market cap, and top-10 holders with percentage share. Powered by Blockscout. 5min cache. $0.02 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["token", "erc20", "base", "metadata", "holders", "supply", "price"],

  inputs: {
    type: "object",
    properties: {
      token: {
        type: "string",
        description: "ERC-20 contract address on Base (0x...)",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
    },
    required: ["token"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      token:                   { type: "string",           description: "Normalized token address" },
      chain:                   { type: "string",           description: "Always 'base'" },
      fetchedAt:               { type: "string",           format: "date-time" },
      name:                    { type: ["string", "null"], description: "Token name, or null" },
      symbol:                  { type: ["string", "null"], description: "Token symbol, or null" },
      decimals:                { type: ["integer", "null"], description: "Decimal precision" },
      type:                    { type: "string",           description: "Token standard (ERC-20 / ERC-721 / ERC-1155)" },
      totalSupply:             { type: ["string", "null"], description: "Raw total supply in smallest units" },
      holderCount:             { type: ["integer", "null"], description: "Number of distinct holders" },
      transferCount:           { type: ["integer", "null"], description: "Lifetime transfer event count" },
      priceUsd:                { type: ["number", "null"],  description: "USD exchange rate from Blockscout, or null" },
      volume24hUsd:            { type: ["number", "null"],  description: "24h trading volume in USD, or null" },
      circulatingMarketCapUsd: { type: ["number", "null"],  description: "Circulating market cap in USD, or null" },
      topHolders: {
        type: "array",
        description: "Top-10 holders by balance",
        items: {
          type: "object",
          properties: {
            address:    { type: ["string", "null"], description: "Holder wallet address" },
            ens:        { type: ["string", "null"], description: "ENS/Basenames name, or null" },
            rawBalance: { type: "string",           description: "Raw token balance in smallest units" },
            share:      { type: ["number", "null"], description: "Percentage of total supply (0–100)" },
          },
        },
      },
    },
    required: [
      "token", "chain", "fetchedAt",
      "name", "symbol", "decimals", "type",
      "totalSupply", "holderCount", "transferCount",
      "priceUsd", "volume24hUsd", "circulatingMarketCapUsd",
      "topHolders",
    ],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-token info lookup micropayment",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields:  ["token"],
    ttlMs:      300_000,
    cdnMaxAge:  300,
    cdnSMaxAge: 300,
    swrSec:     600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 104 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return getTokenInfo(input.token);
}
