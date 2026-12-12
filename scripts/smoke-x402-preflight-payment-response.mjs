import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  const encoded = Buffer.from(JSON.stringify({ status: "settled", transaction: "0xabc", network: "base" }), "utf8").toString("base64url");
  globalThis.fetch = async () => new Response(JSON.stringify({ x402Version: 2, accepts: [] }), {
    status: 200,
    headers: { "content-type": "application/json", "payment-response": encoded },
  });
  const result = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.deepEqual(result.evidence.paymentResponse, {
    present: true,
    parseable: true,
    raw: null,
    payload: {
      success: true,
      status: "settled",
      transaction: "0xabc",
      network: "eip155:8453",
      error: null,
      paymentFlow: "settled",
      rawKeys: ["network", "status", "transaction"],
    },
  });

  globalThis.fetch = async () => new Response("ok", { status: 200, headers: {
    "payment-response": Buffer.from(JSON.stringify({ settlement: { status: "settled", transaction: "0xnested", network: "base" } }), "utf8").toString("base64url"),
  } });
  const nested = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.equal(nested.evidence.paymentResponse.payload.paymentFlow, "settled");
  assert.equal(nested.evidence.paymentResponse.payload.transaction, "0xnested");
  assert.equal(nested.evidence.paymentResponse.payload.network, "eip155:8453");

  globalThis.fetch = async () => new Response("ok", { status: 200, headers: { "payment-response": "not-json" } });
  const malformed = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.equal(malformed.evidence.paymentResponse.present, true);
  assert.equal(malformed.evidence.paymentResponse.parseable, false);
  assert.equal(malformed.evidence.paymentResponse.payload, null);

  globalThis.fetch = async () => new Response("ok", { status: 200, headers: {
    "payment-response": Buffer.from(JSON.stringify({ status: "settlement_pending", transaction: null, network: "eip155:1" }), "utf8").toString("base64url"),
  } });
  const invalidPending = await preflightX402({ url: "https://example.com/paid", method: "GET" });
  assert.equal(invalidPending.evidence.paymentResponse.payload.paymentFlow, "failed");
  console.log("x402 payment-response settlement evidence: pass");
} finally {
  globalThis.fetch = originalFetch;
}
