/**
 * account-state — route adapter.
 *
 * The differentiator is EIP-7702. Since Pectra an EOA can carry code —
 * exactly `0xef0100 || address` — so the old "has code means contract" test
 * mislabels delegated wallets, and an agent that gets this wrong builds the
 * wrong transaction. Other nonce endpoints in the Bazaar return nonce and
 * balance and stop there.
 *
 * Priced at $0.01, the measured Bazaar median for this topic (~596 unique
 * payers across 23 hosts).
 */
import { z } from "zod";
import { getAccountState } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/account-state";

const inputsZod = z.object({
  address: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "address must be a 0x address"),
}).strict();

export const tool = {
  slug: "account-state",
  version: "1.0.0",
  displayName: "Account State",
  description:
    "Pre-transaction state for a Base address in one call: nonce, native balance in wei and ETH, whether the address carries code, and whether it is an EIP-7702 delegated EOA including the delegate address. Since Pectra an EOA can carry code, so 'has code' no longer means 'is a contract' — accountType and canSendTransactions report that distinction explicitly. Answered with eth_getTransactionCount, eth_getBalance and eth_getCode. $0.01 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["nonce", "balance", "eip7702", "account", "base", "rpc"],

  inputs: {
    type: "object",
    properties: {
      address: { type: "string", description: "Base address to inspect." },
    },
    required: ["address"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      address:             { type: "string" },
      chain:               { type: "string" },
      fetchedAt:           { type: "string", format: "date-time" },
      nonce:               { type: "integer" },
      balanceWei:          { type: "string" },
      balanceEth:          { type: ["string", "null"] },
      hasCode:             { type: "boolean" },
      codeSize:            { type: "integer" },
      accountType:         { type: "string", enum: ["eoa", "contract", "eip7702-delegated-eoa"] },
      eip7702:             { type: "object" },
      canSendTransactions: { type: "boolean" },
      evidence:            { type: "object" },
    },
    required: ["address", "chain", "fetchedAt", "nonce", "balanceWei", "hasCode", "codeSize", "accountType", "eip7702", "canSendTransactions", "evidence"],
  },

  pricing: {
    x402: {
      usdc: "0.01",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Nonce, balance and EIP-7702 delegation state",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  // Nonce changes per transaction, so this is intentionally short.
  cache: { keyFields: ["address"], ttlMs: 5_000, cdnMaxAge: 5, cdnSMaxAge: 5, swrSec: 30 },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 137 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await getAccountState(input.address);
}
