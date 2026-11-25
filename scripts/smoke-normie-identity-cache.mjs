#!/usr/bin/env node
import assert from "node:assert/strict";

let calls = 0;
globalThis.fetch = async (url) => {
  calls += 1;
  await new Promise((resolve) => setTimeout(resolve, 2));
  const tokenId = Number(url.match(/identity\/(\d+)$/)?.[1]);
  assert.ok(Number.isInteger(tokenId), `unexpected identity URL: ${url}`);
  return new Response(JSON.stringify({ tokenId, name: `Cache Probe ${tokenId}`, type: "Agent", traits: {} }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

const { getIdentity } = await import("../tools/normies/normie-identity/lib.mjs");
const [first, second] = await Promise.all([getIdentity(7593), getIdentity(7593)]);
assert.deepEqual(first, second);
assert.equal(calls, 1, "concurrent same-token misses must share one upstream request");

for (let tokenId = 0; tokenId < 257; tokenId += 1) await getIdentity(tokenId);
assert.equal(calls, 258, "257 unique identities should add 257 upstream requests");
const refreshed = await getIdentity(7593);
assert.equal(refreshed.tokenId, 7593);
assert.equal(calls, 259, "oldest identity should be evicted after the bounded cache fills");

process.stdout.write("normie identity cache smoke passed: coalescing + bounded 256-entry eviction\n");
