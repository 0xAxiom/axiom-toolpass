/**
 * wallet-profile — route adapter.
 *
 * Comprehensive Base wallet profile: ENS name, ETH balance, top-10 ERC-20
 * token balances, NFT collection count, tx count, token transfer count,
 * and wallet age (first-seen date on Base).
 *
 * Data via Blockscout /api/v2 — no API key required.
 * Paid at $0.02 USDC per call; AXIOM Tool Pass holders bypass via SIWE.
 * 5-minute cache keyed on address.
 */

import { z } from "zod";
import { getWalletProfile } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/wallet-profile";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char hex string"),
}).strict();

export const tool = {
  slug: "wallet-profile",
  version: "1.0.0",
  displayName: "Wallet Profile",
  description:
    "Comprehensive Base wallet profile for agent-to-agent context. Returns ENS name, ETH balance, top-10 ERC-20 token holdings (symbol, name, raw balance), distinct NFT collection count, transaction count, token transfer count, and wallet age (first-seen date on Base). Powered by Blockscout. 5min cache. $0.02 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["wallet", "profile", "ens", "tokens", "nft", "base", "identity"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Base wallet address to profile (0x...)",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:            { type: "string",           description: "Normalized wallet address" },
      chain:              { type: "string",           description: "Always 'base'" },
      fetchedAt:          { type: "string",           format: "date-time" },
      ens:                { type: ["string", "null"], description: "Primary ENS/Basenames name, or null" },
      label:              { type: ["string", "null"], description: "Blockscout label, or null" },
      isContract:         { type: "boolean",          description: "True if address is a contract, not EOA" },
      ethBalance:         { type: "string",           description: "ETH balance formatted to 6 decimal places" },
      txCount:            { type: "integer",          description: "Total outgoing transaction count on Base" },
      tokenTransferCount: { type: "integer",          description: "Total token transfer count on Base" },
      nftCollectionCount: { type: "integer",          description: "Distinct ERC-721/ERC-1155 collections held" },
      topTokens: {
        type: "array",
        description: "Top-10 ERC-20 token holdings (by Blockscout order)",
        items: {
          type: "object",
          properties: {
            address:    { type: ["string", "null"] },
            symbol:     { type: ["string", "null"] },
            name:       { type: ["string", "null"] },
            decimals:   { type: ["integer", "null"] },
            rawBalance: { type: "string" },
          },
        },
      },
      walletFirstSeenAt: {
        type: ["string", "null"],
        format: "date-time",
        description: "ISO timestamp of first Base tx, or null",
      },
      walletAgeDays: {
        type: ["integer", "null"],
        description: "Days since first Base tx, or null",
      },
    },
    required: [
      "address", "chain", "fetchedAt",
      "ens", "label", "isContract",
      "ethBalance", "txCount", "tokenTransferCount", "nftCollectionCount",
      "topTokens", "walletFirstSeenAt", "walletAgeDays",
    ],
  },

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-wallet profile lookup micropayment",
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
  onChain: { toolId: 127 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return getWalletProfile(input.address);
}
