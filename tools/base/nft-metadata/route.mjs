/**
 * nft-metadata — route adapter.
 *
 * Marketplace APIs answer this from their own index, which lags a fresh mint
 * and omits collections they never ingested. tokenURI() and ownerOf() are
 * authoritative the moment the mint lands. Fully on-chain data: URIs are
 * decoded here; off-chain URIs are reported but never fetched, so the parsed
 * metadata field never reflects something unverified.
 *
 * Priced at $0.01, the measured Bazaar median for this topic (~350 unique
 * payers across only 7 hosts).
 */
import { z } from "zod";
import { getNftMetadata } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/nft-metadata";

const inputsZod = z.object({
  contract: z.string().regex(/^0x[a-fA-F0-9]{40}$/, "contract must be a 0x address"),
  tokenId: z.union([z.string(), z.number()]).transform(v => String(v)),
}).strict();

export const tool = {
  slug: "nft-metadata",
  version: "1.0.0",
  displayName: "NFT Metadata",
  description:
    "Resolve an ERC-721 token on Base from the contract itself: current owner via ownerOf, the raw tokenURI, the collection name and symbol, and — for fully on-chain tokens — the decoded JSON metadata. Storage is classified as onchain, ipfs, arweave, https or http-insecure. Because this reads the contract rather than a marketplace index, a token minted moments ago resolves immediately. Off-chain URIs are reported, never fetched. $0.01 USDC per call; AXIOM Tool Pass holders bypass via SIWE.",
  category: "base",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["nft", "erc721", "metadata", "tokenuri", "base", "rpc"],

  inputs: {
    type: "object",
    properties: {
      contract: { type: "string", description: "ERC-721 contract address on Base." },
      tokenId:  { type: "string", description: "Token id as a non-negative integer." },
    },
    required: ["contract", "tokenId"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      contract:         { type: "string" },
      tokenId:          { type: "string" },
      chain:            { type: "string" },
      fetchedAt:        { type: "string", format: "date-time" },
      collection:       { type: "object" },
      owner:            { type: ["string", "null"] },
      tokenUri:         { type: ["string", "null"] },
      storage:          { type: "string", enum: ["onchain", "ipfs", "arweave", "https", "http-insecure", "other", "none"] },
      metadata:         { type: ["object", "null"] },
      metadataResolved: { type: "boolean" },
      evidence:         { type: "object" },
    },
    required: ["contract", "tokenId", "chain", "fetchedAt", "collection", "storage", "metadataResolved", "evidence"],
  },

  pricing: {
    x402: {
      usdc: "0.01",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      network: "eip155:8453",
      description: "ERC-721 owner and metadata from the contract",
    },
    pass: { contract: "0xfc9ce3990f85fA1A3a0eE51a710642396a6Cad82", chainId: 8453 },
  },
  access: { mode: "paid" },

  rateLimits: { perIp: { rpm: 60 }, perWallet: { rpm: 600 } },
  cache: { keyFields: ["contract", "tokenId"], ttlMs: 30_000, cdnMaxAge: 30, cdnSMaxAge: 30, swrSec: 120 },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled: true,
  onChain: { toolId: 138 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler({ input }) {
  return await getNftMetadata({ contract: input.contract, tokenId: input.tokenId });
}
