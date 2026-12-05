import assert from "node:assert/strict";
import { exampleBodyFromManifest, requestPlansFromManifest } from "../tools/agent/tool-receipt-check/lib.mjs";

assert.deepEqual(exampleBodyFromManifest({
  inputs: {
    type: "object",
    required: ["limit", "mode"],
    properties: {
      limit: { type: "integer", default: 3 },
      mode: { type: "string", examples: ["live"] },
    },
  },
}), { limit: 3, mode: "live" });

assert.deepEqual(exampleBodyFromManifest({
  inputSchema: {
    type: "object",
    properties: { stale: { type: "string", example: "must-not-leak" } },
    anyOf: [
      { type: "object", required: ["question"], properties: { question: { type: "string", example: "verify" } } },
      { type: "object", required: ["url"], properties: { url: { type: "string", example: "https://example.com" } } },
    ],
  },
}), { question: "verify" });

assert.deepEqual(exampleBodyFromManifest({
  inputs: {
    type: "object",
    properties: { slug: { type: "string" } },
    anyOf: [{ type: "object", required: ["slug"] }],
  },
}), { slug: "normies-art" });

assert.deepEqual(requestPlansFromManifest(
  "https://www.clawbots.org/api/tools/tool-receipt-check",
  { inputs: { type: "object", anyOf: [{ type: "object", required: ["slug"] }], properties: { slug: { type: "string" } } } },
), [{
  method: "GET",
  url: "https://www.clawbots.org/api/tools/tool-receipt-check?slug=normies-art",
  body: null,
}, {
  method: "POST",
  url: "https://www.clawbots.org/api/tools/tool-receipt-check",
  body: { slug: "normies-art" },
}]);

assert.equal(requestPlansFromManifest(
  "https://www.clawbots.org/api/tools/normie-identity",
  { inputs: { type: "object", required: ["tokenId"], properties: { tokenId: { type: "integer" } } } },
)[0].method, "POST");

console.log("tool-receipt-check example schema compatibility: pass");
