/**
 * tx-decoder — route adapter.
 *
 * Exports `tool` (descriptor) + `handler` (pure async ctx → result).
 * The HTTP entrypoint is api/tools/tx-decoder.mjs (4-line shim).
 *
 * Given a Base transaction hash, returns decoded function call, token transfers,
 * ETH value flow, gas used, and a plain-English summary. Free.
 * Cache: 60s per tx hash.
 */

import { z } from "zod";
import { decodeTx } from "./lib.mjs";

const ENDPOINT = "https://www.clawbots.org/api/tools/tx-decoder";

const TX_HASH_RX = /^0x[0-9a-fA-F]{64}$/;

const inputsZod = z.object({
  hash: z.string().regex(TX_HASH_RX, "Must be a valid 32-byte transaction hash (0x + 64 hex chars)"),
}).strict();

export const tool = {
  slug:        "tx-decoder",
  version:     "1.0.0",
  displayName: "TX Decoder",
  description:
    "Decode any Base transaction by hash. Returns the decoded function call (method name + parameters), token transfers (ERC-20/ERC-721/ERC-1155), ETH value sent, gas used, and a plain-English summary of what happened. Free. 60s cache.",
  category: "blockchain",
  owner: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
  tags: ["base", "transaction", "decoder", "evm", "token-transfers", "debug"],

  inputs: {
    type: "object",
    properties: {
      hash: {
        type:        "string",
        description: "Base transaction hash (0x + 64 hex chars)",
        pattern:     "^0x[0-9a-fA-F]{64}$",
      },
    },
    required:             ["hash"],
    additionalProperties: false,
  },
  inputsZod,

  outputs: {
    type: "object",
    properties: {
      txHash:     { type: "string" },
      status:     { type: "string", enum: ["success", "reverted", "unknown"] },
      block:      { type: ["integer", "null"] },
      timestamp:  { type: ["string", "null"], format: "date-time" },
      from:       { type: ["string", "null"] },
      to:         { type: ["string", "null"] },
      isContract: { type: "boolean" },
      toLabel:    { type: ["string", "null"] },
      valueEth:   { type: "string" },
      feeEth:     { type: "string" },
      gasPriceGwei: { type: ["number", "null"] },
      gasUsed:    { type: ["string", "null"] },
      gasLimit:   { type: ["string", "null"] },
      txType:     { type: ["integer", "null"] },
      txTypes:    { type: "array", items: { type: "string" } },
      decodedInput: {
        type: ["object", "null"],
        properties: {
          methodCall:  { type: "string" },
          methodId:    { type: "string" },
          parameters:  {
            type: "array",
            items: {
              type: "object",
              properties: {
                name:  { type: "string" },
                type:  { type: "string" },
                value: { type: "string" },
              },
              required: ["name", "type", "value"],
            },
          },
        },
        required: ["methodCall", "methodId", "parameters"],
      },
      tokenTransfers: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type:     { type: "string" },
            from:     { type: ["string", "null"] },
            to:       { type: ["string", "null"] },
            token:    { type: ["string", "null"] },
            symbol:   { type: ["string", "null"] },
            decimals: { type: ["integer", "null"] },
            amount:   { type: ["string", "null"] },
          },
          required: ["type"],
        },
      },
      summary:   { type: "string" },
      chain:     { type: "string" },
      fetchedAt: { type: "string", format: "date-time" },
    },
    required: ["txHash", "status", "from", "to", "valueEth", "summary", "chain", "fetchedAt"],
  },

  pricing: null,
  access:  { mode: "free" },

  rateLimits: { perIp: { rpm: 120 }, perWallet: { rpm: 1200 } },

  cache: {
    keyFields:  ["hash"],
    ttlMs:      60_000,
    cdnMaxAge:  60,
    cdnSMaxAge: 60,
    swrSec:     300,
  },

  permissions: { requiresOwnershipOf: null },
  surfaces: { rest: true, market: true, mcp: true },
  enabled:  true,
  onChain:  { toolId: 42 },
  allowedMethods: ["GET", "POST"],
  endpoint: ENDPOINT,
};

export async function handler(ctx) {
  const { hash } = ctx.input;

  let result;
  try {
    result = await decodeTx(hash);
  } catch (e) {
    if (e.name === "TimeoutError" || e.name === "AbortError") {
      const err = new Error("Blockscout API timed out — try again shortly");
      err.httpStatus = 504;
      throw err;
    }
    throw e;
  }

  if (!result) {
    const err = new Error(`Transaction not found: ${hash}`);
    err.httpStatus = 404;
    throw err;
  }

  return result;
}
