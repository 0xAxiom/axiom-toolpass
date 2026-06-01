# Status: built, deployable=true

Logic extracted to `lib.mjs`; `route.mjs` now exports `{ tool, handler }` in the standard Surface B pattern.
StakedAxiom vault address hardcoded (live on Base at `0x91DA9FAb0b371CAAFd211FE68ab956F774d8ddE8`).
Website shim added at `api/tools/axiom-whale-alerts.mjs`.

Pending: on-chain toolId registration (toolId currently null in route.mjs — run after deploy).
