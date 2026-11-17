/**
 * erc20-balance — route adapter.
 *
 * `tokens` is a comma-separated scalar, not an array: a declared array input
 * cannot survive Vercel's GET query parsing, and the published GET example is
 * what agents copy.
 *
 * Priced at $0.003, the measured Bazaar median for this topic (~869 unique
 * payers across 28 hosts — the highest absolute demand of any chain primitive).
 */
import { z } from "zod";
import { getErc20Balances } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/erc20-balance";

const inputsZod = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "address must be a 0x address"),
  tokens: z.string().min(1, "at least one token address is required"),
}).strict();

export const tool = {
  slug: "erc20-balance",
  version: "1.0.0",
  displayName: "ERC-20 Balance",
  description:
    "ERC-20 balances for one address across up to 10 tokens on Base, with symbol, decimals, raw integer and decimal-scaled amount for each. Answered with eth_call balanceOf, so there is no indexer lag and a token added minutes ago resolves the same as one listed for years. Each token resolves independently, so one bad address cannot fail the request. $0.003 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["erc20", "balance", "wallet", "base", "rpc"],

  inputs: {
    type: "object",
    properties: {
      address: { type: "string", description: "Address whose balances to read." },
      tokens: { type: "string", description: "Comma-separated ERC-20 contract addresses, up to 10." },
    },
    required: ["address", "tokens"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:    { type: "string" },
      chain:      { type: "string" },
      fetchedAt:  { type: "string", format: "date-time" },
      tokenCount: { type: "integer" },
      balances:   { type: "array", items: { type: "object" } },
      evidence:   { type: "object" },
    },
    required: ["address", "chain", "fetchedAt", "tokenCount", "balances", "evidence"],
  },

  pricing: {
    x402: {
      usdc: "0.003",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "ERC-20 balances for an address",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["address", "tokens"], ttlMs: 15_000, cdnMaxAge: 15, cdnSMaxAge: 15, swrSec: 60 },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 136 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await getErc20Balances({ address: input.address, tokens: input.tokens });
}
