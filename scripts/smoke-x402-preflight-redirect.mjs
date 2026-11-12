import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.redirect, "manual");
    return new Response("redirect", {
      status: 302,
      headers: { location: "https://other.example/next" },
    });
  };

  const result = await preflightX402({
    url: "https://example.com/source",
    method: "GET",
    expected: {},
  });

  assert.equal(result.status, 302);
  assert.equal(result.evidence.redirect.sameHost, false);
  assert.equal(result.evidence.redirect.safeToFollow, false);
  assert.equal(result.evidence.redirect.requiresRepreflight, true);
  assert.match(result.warnings.join(" | "), /re-preflight before following/);
  console.log("x402 preflight cross-host redirect re-preflight guard: pass");
} finally {
  globalThis.fetch = originalFetch;
}
