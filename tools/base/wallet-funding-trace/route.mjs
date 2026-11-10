import { z } from "zod";
import { getWalletFundingTrace } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/wallet-funding-trace";
const passContract = "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82";

const inputsZod = z.object({
  address: z.string().trim().toLowerCase().regex(/^0x[a-f0-9]{40}$/, "address must be a 0x-prefixed 40-char Base wallet address"),
  limit: z.preprocess(v => (v == null || v === "" ? 50 : typeof v === "string" ? parseInt(v, 10) : v), z.number().int().min(1).max(100).default(50)),
}).strict();

const transferSchema = z.object({
  hash: z.string(), timestamp: z.string().nullable(), blockNumber: z.number().int().nullable(),
  from: z.string(), fromName: z.string().nullable(), valueWei: z.string(), method: z.string(),
  transactionTypes: z.array(z.string()), blockscoutUrl: z.string(),
});

const outputsZod = z.object({
  address: z.string(), chain: z.literal("base"), fetchedAt: z.string(), requestedLimit: z.number().int(),
  scannedTransactions: z.number().int(), inboundTransferCount: z.number().int(), totalInboundValueWei: z.string(),
  earliestObservedFunder: z.object({ address: z.string(), name: z.string().nullable(), timestamp: z.string().nullable(), transactionHash: z.string(), blockscoutUrl: z.string() }).nullable(),
  topFunders: z.array(z.object({ address: z.string(), name: z.string().nullable(), transferCount: z.number().int(), totalValueWei: z.string() })),
  recentInboundTransfers: z.array(transferSchema), evidence: z.array(z.string()),
});

export const tool = {
  slug: "wallet-funding-trace",
  version: "1.0.0",
  displayName: "Wallet Funding Trace",
  description: "Read-only Base wallet funding trace. Returns recent inbound native transfers, the earliest observed funder in the scanned window, top funding sources, and Blockscout evidence links. It reports evidence for caller review, not a trust or financial recommendation. $0.01 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["base", "wallet", "funding", "provenance", "blockscout"],
  inputs: { type: "object", properties: { address: { type: "string", description: "Base wallet address to inspect (0x...)", pattern: "^0x[a-fA-F0-9]{40}$" }, limit: { type: "integer", description: "Recent transaction window, 1–100. Defaults to 50.", default: 50, minimum: 1, maximum: 100 } }, required: ["address"], additionalProperties: false },
  inputsZod,
  outputs: { type: "object", properties: { address: { type: "string" }, chain: { type: "string" }, fetchedAt: { type: "string", format: "date-time" }, requestedLimit: { type: "integer" }, scannedTransactions: { type: "integer" }, inboundTransferCount: { type: "integer" }, totalInboundValueWei: { type: "string" }, earliestObservedFunder: { type: ["object", "null"] }, topFunders: { type: "array" }, recentInboundTransfers: { type: "array" }, evidence: { type: "array" } }, required: ["address", "chain", "fetchedAt", "requestedLimit", "scannedTransactions", "inboundTransferCount", "totalInboundValueWei", "earliestObservedFunder", "topFunders", "recentInboundTransfers", "evidence"] },
  outputsZod,
  pricing: { x402: { usdc: "0.01", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75", network: "eip155:8453", description: "Per-wallet Base funding provenance lookup" }, pass: { contract: passContract, chainId: 8453 } },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 300 } },
  cache: { keyFields: ["address", "limit"], ttlMs: 300_000, cdnMaxAge: 300, cdnSMaxAge: 300, swrSec: 600 },
  permissions: { requiresOwnershipOf: null }, surfaces: { rest: true, market: true, mcp: true }, enabled: true,
  onChain: { toolId: 310 },
  allowedMethods: ["GET", "POST"], endpoint: ENDPOINT,
};

export async function handler({ input }) { return getWalletFundingTrace(input.address, { limit: input.limit }); }
