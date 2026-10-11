/**
 * erc20-approval-audit — route adapter.
 *
 * Finds recent Base ERC-20 Approval events for a wallet and reads live
 * allowance(owner, spender) for each discovered token/spender pair.
 */

import { z } from "zod";
import { auditErc20Approvals } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/erc20-approval-audit";

const addressZod = z.string().trim().toLowerCase().regex(/^0x[a-f0-9]{40}$/, "must be a 0x-prefixed 40-byte hex address");

const inputsZod = z.object({
  owner: addressZod.describe("Base wallet address whose ERC-20 approvals should be audited"),
  lookbackBlocks: z.preprocess(
    v => (v == null || v === "" ? 50_000 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1_000).max(250_000).default(50_000),
  ),
  maxApprovals: z.preprocess(
    v => (v == null || v === "" ? 40 : typeof v === "string" ? parseInt(v, 10) : v),
    z.number().int().min(1).max(100).default(40),
  ),
  includeRevoked: z.preprocess(
    v => (typeof v === "string" ? v === "true" : v ?? false),
    z.boolean().default(false),
  ),
}).strict();

const approvalZod = z.object({
  token: z.string(),
  tokenSymbol: z.string().nullable(),
  tokenName: z.string().nullable(),
  decimals: z.number().int().nullable(),
  spender: z.string(),
  currentAllowanceRaw: z.string(),
  infinite: z.boolean(),
  risk: z.enum(["none", "medium", "high"]),
  lastApprovalRaw: z.string(),
  lastApprovalBlock: z.number().int(),
  lastApprovalTx: z.string().nullable(),
});

const outputsZod = z.object({
  owner: z.string(),
  chain: z.literal("base"),
  latestBlock: z.number().int(),
  fromBlock: z.number().int(),
  lookbackBlocks: z.number().int(),
  approvalLogsScanned: z.number().int(),
  distinctTokenSpendersSeen: z.number().int(),
  activeApprovals: z.number().int(),
  infiniteApprovals: z.number().int(),
  riskScore: z.number().int(),
  summary: z.string(),
  approvals: z.array(approvalZod),
  fetchedAt: z.string(),
  evidence: z.object({
    rpcUrls: z.array(z.string()),
    approvalTopic: z.string(),
    scannedRanges: z.array(z.object({ fromBlock: z.number().int(), toBlock: z.number().int() })),
    note: z.string(),
  }),
});

export const tool = {
  slug: "erc20-approval-audit",
  version: "1.0.0",
  displayName: "ERC-20 Approval Audit",
  description:
    "Audit recent Base ERC-20 approvals for a wallet before an agent spends or routes funds. Scans Approval(owner,spender,value) logs, collapses by token+spender, reads live allowance() for each pair, flags infinite approvals, and returns block/tx evidence. Uses public Base RPC fallbacks. $0.03 USDC per call; AXIOM Tool Pass holders get free access.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["base", "erc20", "approval", "allowance", "wallet", "risk", "preflight"],

  inputs: {
    type: "object",
    properties: {
      owner: {
        type: "string",
        description: "Base wallet address whose ERC-20 approvals should be audited (0x...).",
        pattern: "^0x[a-fA-F0-9]{40}$",
      },
      lookbackBlocks: {
        type: "integer",
        minimum: 1000,
        maximum: 250000,
        default: 50000,
        description: "Recent Base block window to scan for Approval events. Larger windows are slower and may hit public RPC limits.",
      },
      maxApprovals: {
        type: "integer",
        minimum: 1,
        maximum: 100,
        default: 40,
        description: "Maximum discovered token+spender pairs to verify with live allowance() reads.",
      },
      includeRevoked: {
        type: "boolean",
        default: false,
        description: "Include discovered pairs whose current live allowance is zero.",
      },
    },
    required: ["owner"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      owner: { type: "string" },
      chain: { type: "string" },
      latestBlock: { type: "integer" },
      fromBlock: { type: "integer" },
      lookbackBlocks: { type: "integer" },
      approvalLogsScanned: { type: "integer" },
      distinctTokenSpendersSeen: { type: "integer" },
      activeApprovals: { type: "integer" },
      infiniteApprovals: { type: "integer" },
      riskScore: { type: "integer", description: "0-100 heuristic: infinite approvals dominate, finite live approvals add smaller risk." },
      summary: { type: "string" },
      approvals: {
        type: "array",
        items: {
          type: "object",
          properties: {
            token: { type: "string" },
            tokenSymbol: { type: ["string", "null"] },
            tokenName: { type: ["string", "null"] },
            decimals: { type: ["integer", "null"] },
            spender: { type: "string" },
            currentAllowanceRaw: { type: "string" },
            infinite: { type: "boolean" },
            risk: { type: "string", enum: ["none", "medium", "high"] },
            lastApprovalRaw: { type: "string" },
            lastApprovalBlock: { type: "integer" },
            lastApprovalTx: { type: ["string", "null"] },
          },
          required: ["token", "spender", "currentAllowanceRaw", "infinite", "risk", "lastApprovalRaw", "lastApprovalBlock", "lastApprovalTx"],
        },
      },
      fetchedAt: { type: "string", format: "date-time" },
      evidence: {
        type: "object",
        properties: {
          rpcUrls: { type: "array", items: { type: "string" } },
          approvalTopic: { type: "string" },
          scannedRanges: { type: "array", items: { type: "object" } },
          note: { type: "string" },
        },
      },
    },
    required: [
      "owner", "chain", "latestBlock", "fromBlock", "lookbackBlocks",
      "approvalLogsScanned", "distinctTokenSpendersSeen", "activeApprovals",
      "infiniteApprovals", "riskScore", "summary", "approvals", "fetchedAt", "evidence",
    ],
  },
  outputsZod,

  pricing: {
    x402: {
      usdc: "0.03",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "Recent Base ERC-20 approval audit with live allowance verification.",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 20 }, perWallet: { rpm: 200 } },
  cache: {
    keyFields: ["owner", "lookbackBlocks", "maxApprovals", "includeRevoked"],
    ttlMs: 180_000,
    cdnMaxAge: 180,
    cdnSMaxAge: 180,
    swrSec: 300,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 268 },
  allowedMethods: ["GET", "POST"],

  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return auditErc20Approvals(input);
}
