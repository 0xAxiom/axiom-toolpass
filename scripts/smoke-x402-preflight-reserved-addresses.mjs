import assert from "node:assert/strict";
import { isUnsafeResolvedAddress } from "../tools/base/x402-preflight/lib.mjs";

for (const address of [
  "192.0.2.1",
  "198.18.0.1",
  "198.51.100.7",
  "203.0.113.9",
  "2001:db8::1",
  "2001:0000::1",
  "::ffff:192.0.2.1",
]) {
  assert.equal(isUnsafeResolvedAddress(address), true, address);
}

assert.equal(isUnsafeResolvedAddress("8.8.8.8"), false);
console.log("x402 preflight reserved/documentation address SSRF regression: pass");
