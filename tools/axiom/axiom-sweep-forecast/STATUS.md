# Status: live, ERC-8257 anchored

Logic is deployed through the standard Surface B `{ tool, handler }` pattern at `https://www.clawbots.org/api/tools/axiom-sweep-forecast`.

Current registration: ERC-8257 `onChain.toolId: 134` in `route.mjs`, with the canonical manifest at `https://www.clawbots.org/.well-known/ai-tool/axiom-sweep-forecast.json`.

Unauthenticated paid smokes should return a 402 x402 envelope on `eip155:8453` with `maxAmountRequired: "20000"`. Handler execution requires `OPENSEA_API_KEY` in the hosting environment.
