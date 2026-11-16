import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  let seenBody = null;
  globalThis.fetch = async (_url, init) => {
    seenBody = init.body;
    return new Response("✓", { status: 200, headers: { "content-type": "application/json" } });
  };

  const small = await preflightX402({
    url: "https://example.com/inspect",
    method: "POST",
    body: { limit: 1 },
    expected: {},
  });
  assert.equal(small.status, 200);
  assert.equal(small.evidence.bodyBytes, Buffer.byteLength("✓", "utf8"));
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

  await assert.rejects(
    () => preflightX402({
      url: "https://example.com/inspect",
      method: "POST",
      body: Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`field${i}`, i])),
    }),
    error => error.code === "body_too_many_fields" && error.httpStatus === 400,
  );

  let deep = {};
  for (let i = 0; i < 9; i += 1) deep = { nested: deep };
  await assert.rejects(
    () => preflightX402({ url: "https://example.com/inspect", method: "POST", body: deep }),
    error => error.code === "body_too_deep" && error.httpStatus === 400,
  );

  console.log("x402 preflight serialized request-body byte/shape caps: pass");
} finally {
  globalThis.fetch = originalFetch;
}
