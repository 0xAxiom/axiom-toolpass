import { z } from "zod";
import { profileReceipt } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/receipt-canonicalization-profile";

const jsonValue = z.lazy(() => z.union([
  z.null(), z.boolean(), z.string().max(16_384), z.number().finite(),
  z.array(jsonValue).max(256), z.record(z.string(), jsonValue),
]));

const inputsZod = z.object({
  receipt: jsonValue.describe("The machine-readable receipt to normalize and classify."),
}).strict();

const outputsZod = z.object({
  profileId: z.literal("axiom-receipt-v1"),
  verifierVersion: z.string(),
  canonicalJson: z.string(),
  sha256: z.string().regex(/^0x[0-9a-f]{64}$/),
  amountEncoding: z.string(),
  staleAtRule: z.string(),
  failureClass: z.enum(["none", "not-stated", "economic-side-effect-failed", "upstream-transient", "policy-or-input-refusal", "other"]),
  retry: z.object({ legal: z.boolean(), rule: z.string() }),
  bounds: z.object({ maxDepth: z.number().int(), maxKeysPerObject: z.number().int(), maxArrayItems: z.number().int(), maxStringBytes: z.number().int() }),
  evidence: z.object({ inputKeys: z.array(z.string()), canonicalByteLength: z.number().int(), hashAlgorithm: z.literal("SHA-256"), normalizedObjectKeys: z.literal(true) }),
});

export const tool = {
  slug: "receipt-canonicalization-profile",
  version: "1.0.0",
  displayName: "Receipt Canonicalization Profile",
  description: "Normalize an agent or payment receipt into a bounded deterministic JSON form, return a replayable SHA-256 digest, classify failure state, and state whether an automatic retry is permitted. This is a verification aid, not a settlement or signing service.",
  category: "agent",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["agent", "receipts", "canonicalization", "replay", "verification", "x402"],
  inputs: {
    type: "object",
    properties: {
      receipt: { type: "object", description: "Machine-readable receipt. Nested values are bounded; use decimal strings for atomic payment amounts." },
    },
    required: ["receipt"],
    additionalProperties: false,
  },
  inputsZod,
  outputs: {
    type: "object",
    properties: {
      profileId: { type: "string" }, verifierVersion: { type: "string" }, canonicalJson: { type: "string" }, sha256: { type: "string" },
      amountEncoding: { type: "string" }, staleAtRule: { type: "string" }, failureClass: { type: "string" }, retry: { type: "object" },
      bounds: { type: "object" }, evidence: { type: "object" },
    },
    required: ["profileId", "verifierVersion", "canonicalJson", "sha256", "amountEncoding", "staleAtRule", "failureClass", "retry", "bounds", "evidence"],
  },
  outputsZod,
  pricing: {
    x402: { usdc: "0.01", payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75", network: "eip155:8453", description: "Deterministic receipt normalization and retry-boundary profile." },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },
  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["receipt"], ttlMs: 300_000, cdnMaxAge: 300, cdnSMaxAge: 300, swrSec: 600 },
  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: false, mcp: true },
  enabled: true,
  allowedMethods: ["POST"],
  endpoint: ENDPOINT,
  onChain: { toolId: 901 },
};

export async function handler({ input }) {
  return profileReceipt(input);
}
