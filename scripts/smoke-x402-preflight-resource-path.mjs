import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
const challenge = {
  x402Version: 2,
  accepts: [{
    scheme: "exact",
    network: "eip155:8453",
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
    maxAmountRequired: "10000",
    resource: "https://example.com/different-resource",
  }],
};
const encoded = Buffer.from(JSON.stringify(challenge), "utf8").toString("base64");
try {
  globalThis.fetch = async () => new Response(JSON.stringify(challenge), {
    status: 402,
    headers: {
      "content-type": "application/json",
      "payment-required": encoded,
      "x-payment-required": encoded,
      "x-402-version": "2",
    },
  });

  const result = await preflightX402({ url: "https://example.com/source", method: "GET", expected: {} });
  assert.deepEqual(result.evidence.resourcePathMismatches, ["/different-resource"]);
  assert.match(result.warnings.join(" | "), /resource paths differ from the probed endpoint path/);
  console.log("x402 preflight resource-path binding regression: pass");
} finally {
  globalThis.fetch = originalFetch;
}
