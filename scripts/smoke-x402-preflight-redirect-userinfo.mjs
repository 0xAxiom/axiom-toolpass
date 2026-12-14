import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response(null, {
    status: 302,
    headers: { location: "https://user:pass@example.com/next" },
  });

  const report = await preflightX402({
    url: "https://example.com/api/tool",
    method: "GET",
    body: {},
  });

  assert.equal(report.status, 302);
  assert.equal(report.evidence.redirect?.hasCredentials, true);
  assert.equal(report.evidence.redirect?.safeToFollow, false);
  assert.match(report.evidence.redirect?.warning ?? "", /URL credentials/);
  assert.ok(report.warnings.some(warning => /URL credentials/.test(warning)));
  console.log("x402-preflight redirect userinfo guard: pass");
} finally {
  globalThis.fetch = originalFetch;
}
