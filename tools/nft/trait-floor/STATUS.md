# Status: needs-adapter

Imported from `0xAxiom/opensea-tools/tools/trait-floor.mjs` (~186 lines).

This file is the raw original — it does NOT yet follow the
`{ tool, handler }` export convention that `api/_lib/route.mjs` in
the website wraps with `createRoute(tool, handler)`.

Stage 3 (production wiring) must:
1. Extract the request-handling logic into a pure `handler(input)` fn.
2. Build a `tool` metadata object (slug, name, description, inputsZod,
   outputsZod, price, cache, access).
3. Export both as `{ tool, handler }`.

Until that's done, this tool will NOT be reachable on
`clawbots.org/api/tools/trait-floor` — Stage 3 wiring is what publishes it.
