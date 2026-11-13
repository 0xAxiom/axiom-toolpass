import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  let seenBody = null;
  globalThis.fetch = async (_url, init) => {
    seenBody = init.body;
    return new Response("ok", { status: 200, headers: { "content-type": "application/json" } });
  };

  const small = await preflightX402({
    url: "https://example.com/inspect",
    method: "POST",
    body: { limit: 1 },
    expected: {},
  });
  assert.equal(small.status, 200);
  assert.equal(small.evidence.requestBodyBytes, Buffer.byteLength(JSON.stringify({ limit: 1 }), "utf8"));
  assert.equal(seenBody, JSON.stringify({ limit: 1 }));

  await assert.rejects(
    () => preflightX402({
      url: "https://example.com/inspect",
      method: "POST",
      body: { payload: "x".repeat(16_385) },
    }),
    error => error.code === "body_too_large" && error.httpStatus === 400,
  );

  console.log("x402 preflight serialized request-body cap: pass");
} finally {
  globalThis.fetch = originalFetch;
}
