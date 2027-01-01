import assert from "node:assert/strict";
import { getWalletProfile } from "../tools/base/wallet-profile/lib.mjs";

const originalFetch = globalThis.fetch;
try {
  let seenSignal = null;
  globalThis.fetch = async (_url, options) => {
    seenSignal = options?.signal;
    const error = new Error("simulated timeout");
    error.name = "TimeoutError";
    throw error;
  };

  await assert.rejects(
    () => getWalletProfile("0x0000000000000000000000000000000000000001"),
    error => error.code === "upstream_failed" && /simulated timeout/.test(error.message),
  );
  assert.ok(seenSignal instanceof AbortSignal, "Blockscout fetch must receive an AbortSignal timeout");
  console.log("wallet-profile upstream timeout signal regression: pass");
} finally {
  globalThis.fetch = originalFetch;
}
