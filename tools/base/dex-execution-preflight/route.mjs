/**
 * dex-execution-preflight — route adapter.
 *
 * Priced at $0.25. A measured sweep of the CDP Bazaar
 * (34,372 resources) showed sub-cent endpoints are economically dead — 4,311
 * endpoints at <=$0.001 earned $68 total in 30 days — while endpoints above
 * $0.25 clear $1/month 62.6% of the time versus 0.2% at the bottom, with no
 * volume penalty visible at any price. This answers a question worth real
 * money: whether an agent can get back out of a position it is about to open.
 */
import { z } from "zod";
import { preflightDexExecution } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/dex-execution-preflight";

const inputsZod = z.object({
  token: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "token must be a 0x address"),
  sizes: z.string().optional(),
  stable: z.union([z.boolean(), z.string()]).optional()
    .transform(v => v === true || v === "true"),
  asAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional(),
}).strict();

export const tool = {
  slug: "dex-execution-preflight",
  version: "1.0.0",
  displayName: "DEX Execution Preflight",
  description:
    "Executes a real buy and a real sell of a Base token against live Aerodrome liquidity inside one atomic simulation, and reports what actually happened: measured round-trip loss, whether the sell leg reverts, gas per leg, fee-on-transfer residue, and how per-ETH yield decays across trade sizes. Free honeypot checkers read bytecode and report what a token CLAIMS; this reports what it does at the size you intend. Pass asAddress to run the simulation from your own wallet so per-address blacklists, cooldowns and max-wallet limits are evaluated for the account that will really trade. Nothing is deployed and no key is used. $0.25 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["dex", "honeypot", "simulation", "slippage", "base", "preflight"],

  inputs: {
    type: "object",
    properties: {
      token:     { type: "string", description: "ERC-20 token address on Base.", example: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed" },
      sizes:     { type: "string", description: "Comma-separated trade sizes in ETH, up to 4 (default '0.01,0.1,1').", example: "0.01,0.1,1" },
      stable:    { type: "string", description: "Set 'true' to route through Aerodrome stable pools instead of volatile.", example: "false" },
      asAddress: { type: "string", description: "Optional: simulate as this wallet so address-specific restrictions apply." },
    },
    required: ["token"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      token:                  { type: "string" },
      chain:                  { type: "string" },
      fetchedAt:              { type: "string", format: "date-time" },
      venue:                  { type: "object" },
      simulatedAs:            { type: ["string", "null"] },
      verdict:                { type: "string", enum: ["TRADEABLE", "SIZE_LIMITED", "CANNOT_SELL", "NO_ROUTE", "NOT_A_TOKEN"] },
      sizes:                  { type: "array", items: { type: "object" } },
      depthDecayPct:          { type: ["number", "null"] },
      medianRoundTripLossPct: { type: ["number", "null"] },
      notes:                  { type: "array", items: { type: "string" } },
      evidence:               { type: "object" },
    },
    required: ["token", "chain", "fetchedAt", "verdict", "sizes", "notes", "evidence"],
  },

  pricing: {
    x402: { usdc: "0.25", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
            network: "eip155:8453", description: "Simulated buy-and-sell round trip on Base" },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 30 }, perWallet: { rpm: 300 } },
  cache: { keyFields: ["token", "sizes", "stable", "asAddress"], ttlMs: 30_000, cdnMaxAge: 30, cdnSMaxAge: 30, swrSec: 60 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 139 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await preflightDexExecution(input);
}
