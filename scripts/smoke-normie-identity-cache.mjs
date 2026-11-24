#!/usr/bin/env node
import assert from "node:assert/strict";

let calls = 0;
globalThis.fetch = async (url) => {
  calls += 1;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(url, /api\.normies\.art\/agents\/identity\/7593$/);
  return new Response(JSON.stringify({ tokenId: 7593, name: "Cache Probe", type: "Agent", traits: {} }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
};

const { getIdentity } = await import("../tools/normies/normie-identity/lib.mjs");
const [first, second] = await Promise.all([getIdentity(7593), getIdentity(7593)]);
assert.deepEqual(first, second);
assert.equal(calls, 1, "concurrent same-token misses must share one upstream request");

process.stdout.write("normie identity cache smoke passed: concurrent same-token requests coalesced to 1 upstream fetch\n");
