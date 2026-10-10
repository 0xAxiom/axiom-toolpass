/**
 * wallet-action-ledger — route adapter.
 *
 * Returns a compact recent-action receipt for a Base wallet: in/out/self
 * direction counts, failed transaction count, contract-call and token-transfer
 * counts, top methods/counterparties, fees/value totals, and the latest tx
 * evidence links. Useful before an agent trusts a signer or explains what a
 * wallet just did.
 */

import { z } from "zod";
import { getWalletActionLedger } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/wallet-action-ledger";

const inputsZod = z.object({
  address: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char Base wallet address"),
  limit: z.preprocess(
    v => (v == null || v === "" ? 25 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1).max(50).default(25),
  ),
}).strict();

const countSchema = z.object({
  address: z.string(),
  count: z.number().int(),
});

const methodSchema = z.object({
  method: z.string(),
  count: z.number().int(),
});

const actionSchema = z.object({
  hash: z.string(),
  timestamp: z.string().nullable().optional(),
  blockNumber: z.number().int().nullable(),
  status: z.string().nullable(),
  method: z.string(),
  direction: z.enum(["in", "out", "self", "related"]),
  from: z.string().nullable(),
  to: z.string().nullable(),
  toName: z.string().nullable(),
  valueWei: z.string(),
  feeWei: z.string(),
  gasUsed: z.string().nullable(),
  transactionTypes: z.array(z.string()),
  blockscoutUrl: z.string(),
});

const outputsZod = z.object({
  address: z.string(),
  chain: z.literal("base"),
  fetchedAt: z.string(),
  requestedLimit: z.number().int(),
  returnedCount: z.number().int(),
  blockscoutUrl: z.string(),
  summary: z.object({
    byDirection: z.object({
      in: z.number().int(),
      out: z.number().int(),
      self: z.number().int(),
      related: z.number().int(),
    }),
    failedCount: z.number().int(),
    contractCallCount: z.number().int(),
    tokenTransferTxCount: z.number().int(),
    uniqueContractsTouched: z.number().int(),
    nativeValueWeiTotal: z.string(),
    feeWeiTotal: z.string(),
    topMethods: z.array(methodSchema),
    topCounterparties: z.array(countSchema),
  }),
  latestActions: z.array(actionSchema),
  evidence: z.array(z.string()),
});

export const tool = {
  slug: "wallet-action-ledger",
  version: "1.0.0",
  displayName: "Wallet Action Ledger",
  description:
    "Recent Base wallet action receipt for agents. Summarizes the latest transactions by direction, failed count, contract calls, token-transfer transactions, top methods and counterparties, gas/value totals, and per-transaction Blockscout evidence links. Powered by Blockscout. 5min cache. $0.02 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["base", "wallet", "transactions", "receipt", "activity", "preflight", "blockscout"],

  inputs: {
    type: "object",
    properties: {
      address: {
        type: "string",
        description: "Base wallet address to summarize (0x...).",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
      limit: {
        type: "integer",
        description: "Number of recent transactions to inspect, 1–50. Defaults to 25.",
        default: 25,
        minimum: 1,
        maximum: 50,
      },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address: { type: "string", description: "Normalized Base wallet address." },
      chain: { type: "string", description: "Always 'base'." },
      fetchedAt: { type: "string", format: "date-time" },
      requestedLimit: { type: "integer", description: "Capped transaction limit used for the lookup." },
      returnedCount: { type: "integer", description: "Number of recent transactions returned by Blockscout." },
      blockscoutUrl: { type: "string", description: "Human-readable Base Blockscout wallet page." },
      summary: { type: "object", description: "Direction, failure, method, counterparty, value, and fee summary." },
      latestActions: { type: "array", items: { type: "object" }, description: "Recent transaction receipts with Blockscout URLs." },
      evidence: { type: "array", items: { type: "string" }, description: "Upstream URLs used for this lookup." },
    },
    required: [
      "address", "chain", "fetchedAt", "requestedLimit", "returnedCount",
      "blockscoutUrl", "summary", "latestActions", "evidence",
    ],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.02",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Per-wallet recent Base action ledger lookup",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },

  cache: {
    keyFields: ["address", "limit"],
    ttlMs: 300_000,
    cdnMaxAge: 300,
    cdnSMaxAge: 300,
    swrSec: 600,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 309 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return getWalletActionLedger(input.address, { limit: input.limit });
}
