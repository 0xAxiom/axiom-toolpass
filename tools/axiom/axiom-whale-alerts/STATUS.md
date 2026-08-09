# Status: live, ERC-8257 anchored

Logic lives in `lib.mjs`; `route.mjs` exports `{ tool, handler }` in the standard Surface B pattern.
StakedAxiom vault address is configured for Base at `0x91DA9FAb0b371CAAFd211FE68ab956F774d8ddE8`.
Website shim is `api/tools/axiom-whale-alerts.mjs`.

Current registration: ERC-8257 `onChain.toolId: 128` in `route.mjs`, with the canonical manifest at `https://www.clawbots.org/.well-known/ai-tool/axiom-whale-alerts.json`.
Unauthenticated paid smokes should return a 402 x402 envelope on `eip155:8453` with `maxAmountRequired: "20000"`.
