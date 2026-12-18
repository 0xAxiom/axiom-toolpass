import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response(JSON.stringify({
    x402Version: 2,
    accepts: [{
      scheme: "exact",
      network: "eip155:8453",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: "0xef2cc7d15d3421629f93ffa39727f14179f31c75",
      maxAmountRequired: "10000",
      resource: "https://example.com/paid",
      method: "POST",
    }],
  }), { status: 402, headers: { "content-type": "application/json" } });

  const result = await preflightX402({
    url: "https://example.com/paid",
    method: "GET",
    expected: {},
  });

  assert.match(result.warnings.join(" | "), /payment requirement methods differ from the probed method/);
  console.log("x402 preflight payment-requirement method binding guard: pass");
} finally {
  globalThis.fetch = originalFetch;
}
