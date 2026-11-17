/**
 * x402-settlement-verify — route adapter.
 *
 * Nothing in x402 makes a facilitator's settlement claim self-verifying: the
 * transfer could have gone elsewhere, moved less than quoted, used another
 * asset, or reverted while the HTTP response still looked fine. This checks
 * the receipt against the quote. Useful to a buyer reconciling a charge and
 * to a seller confirming a call was paid before honouring it.
 */
import { z } from "zod";
import { verifyX402Settlement } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/x402-settlement-verify";

const inputsZod = z.object({
  txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/, "txHash must be a 0x 32-byte hash"),
  payTo:  z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
  amount: z.string().optional(),
  asset:  z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
  payer:  z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
}).strict();

export const tool = {
  slug: "x402-settlement-verify",
  version: "1.0.0",
  displayName: "x402 Settlement Verify",
  description:
    "Proves an x402 payment settled the way the 402 envelope said it would. Reads the Base receipt and its ERC-20 Transfer events and compares them against the quoted recipient, payer, asset and amount, returning SETTLED, UNDERPAID, OVERPAID, RECIPIENT_MISMATCH, NO_TRANSFER, TX_REVERTED or NOT_FOUND, with the amount actually moved and the confirmation count. A facilitator's settlement claim is not self-verifying; this is the check that makes it so. $0.02 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["x402", "settlement", "payment", "receipt", "verify"],

  inputs: {
    type: "object",
    properties: {
      txHash: { type: "string", description: "Settlement transaction hash.", example: "0x61bcb3c4b8dc845299e3d330d239291cf1d6984c5c8c616c86380cc3f107171e" },
      payTo:  { type: "string", description: "Recipient the 402 envelope quoted.", example: "0xef2cc7d15d3421629f93ffa39727f14179f31c75" },
      amount: { type: "string", description: "Quoted amount in the asset's smallest unit.", example: "10000" },
      asset:  { type: "string", description: "Asset address (defaults to Base USDC)." },
      payer:  { type: "string", description: "Expected payer address." },
    },
    required: ["txHash"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      txHash: { type: "string" }, chain: { type: "string" },
      fetchedAt: { type: "string", format: "date-time" },
      verdict: { type: "string", enum: ["SETTLED", "UNDERPAID", "OVERPAID", "RECIPIENT_MISMATCH", "NO_TRANSFER", "TX_REVERTED", "NOT_FOUND"] },
      transactionSucceeded: { type: "boolean" },
      blockNumber: { type: "integer" }, confirmations: { type: ["integer", "null"] },
      gasUsed: { type: ["integer", "null"] }, asset: { type: "string" },
      expected: { type: "object" }, observed: { type: "object" },
      notes: { type: "array", items: { type: "string" } },
      evidence: { type: "object" },
    },
    required: ["txHash", "chain", "fetchedAt", "verdict", "evidence"],
  },

  pricing: {
    x402: { usdc: "0.02", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
            network: "eip155:8453", description: "Verify an x402 settlement against its quote" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["txHash", "payTo", "amount", "asset", "payer"], ttlMs: 30_000, cdnMaxAge: 30, cdnSMaxAge: 30, swrSec: 60 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 143 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await verifyX402Settlement(input);
}
