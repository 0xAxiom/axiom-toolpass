import assert from "node:assert/strict";
import { exampleBodyFromManifest } from "../tools/agent/tool-receipt-check/lib.mjs";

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
    anyOf: [
      { type: "object", required: ["question"], properties: { question: { type: "string", example: "verify" } } },
      { type: "object", required: ["url"], properties: { url: { type: "string", example: "https://example.com" } } },
    ],
  },
}), { question: "verify" });

console.log("tool-receipt-check example schema compatibility: pass");
