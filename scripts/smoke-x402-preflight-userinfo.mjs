import assert from "node:assert/strict";
import { preflightX402 } from "../tools/base/x402-preflight/lib.mjs";

await assert.rejects(
  () => preflightX402({ url: "https://user:pass@example.com/resource", method: "GET", expected: {} }),
  (error) => {
    assert.equal(error.code, "url_credentials_not_allowed");
    assert.match(error.message, /URL credentials are not allowed/);
    return true;
  },
);

console.log("x402 preflight URL-userinfo SSRF boundary: pass");
