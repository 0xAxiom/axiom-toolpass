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

  globalThis.fetch = async (_url, init) => {
    assert.equal(init.redirect, "manual");
    return new Response("redirect", {
      status: 302,
      headers: { location: "https://user:pass@example.com/next" },
    });
  };

  const credentialed = await preflightX402({
    url: "https://example.com/source",
    method: "GET",
    expected: {},
  });
  assert.equal(credentialed.evidence.redirect.sameHost, true);
  assert.equal(credentialed.evidence.redirect.credentials, true);
  assert.equal(credentialed.evidence.redirect.safeToFollow, false);
  assert.match(credentialed.warnings.join(" | "), /userinfo-bearing redirects/);

  console.log("x402 preflight redirect host and userinfo guard: pass");
} finally {
  globalThis.fetch = originalFetch;
}
