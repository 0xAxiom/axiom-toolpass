# Architecture

## How a Tool Pass URL becomes a response

```
client → www.clawbots.org/api/tools/sweep-quote
              │
              ▼
   ┌───────────────────────────────────────────────────┐
   │ axiom/website (Astro + Vercel functions)          │
   │                                                   │
   │  api/tools/sweep-quote.mjs  (generated, 4 lines)  │
   │      ↓ imports { tool, handler }                  │
   │  vendor/axiom-toolpass/tools/nft/sweep-quote/     │
   │      route.mjs                                    │
   │                                                   │
   │  api/_lib/route.mjs                               │
   │      createRoute(tool, handler) wraps with:       │
   │        - CORS                                     │
   │        - method allowlist                         │
   │        - inputsZod validation                     │
   │        - tier resolution + Tool Pass NFT gate     │
   │        - 402 short-circuit (when monetized)       │
   │        - module-scope cache                       │
   │        - standard error envelope                  │
   │        - structured log                           │
   └───────────────────────────────────────────────────┘
              │
              ▼
          JSON response
```

## Repo dependency graph

```
┌─────────────────────────────┐         ┌─────────────────────────────┐
│  axiom-toolpass             │  used   │  axiom/website              │
│  (THIS repo)                │  by     │                             │
│                             │ ──submodule──→  vendor/axiom-toolpass │
│  tools/<lane>/<slug>/       │         │                             │
│    route.mjs (handler)      │         │  api/tools/*.mjs (generated)│
│    tool.yaml  (metadata)    │         │  api/_lib/*.mjs (shared)    │
└─────────────────────────────┘         └─────────────────────────────┘
                                                      │
                                                      ▼
                                              Vercel deploy
                                                      │
                                                      ▼
                                          www.clawbots.org/api/tools/...

┌─────────────────────────────┐         ┌─────────────────────────────┐
│  axiom-agentic-tools        │         │  axiom-public               │
│  (Surface A — DISJOINT)     │         │  normies-tools              │
│                             │         │  (libraries — DISJOINT)     │
│  Owns its own deploy.       │         │                             │
│  Never imports from here.   │         │  Published as npm / skills. │
│  Never imported from here.  │         │  Never deployed as paid URL.│
└─────────────────────────────┘         └─────────────────────────────┘
```

## Tool dir contract

Every `tools/<lane>/<slug>/` directory must contain at minimum:

```
tools/nft/sweep-quote/
├── route.mjs    # exports { tool, handler } — consumed by createRoute()
└── tool.yaml    # metadata: slug, name, price, gating, freshness, lane
```

May also contain:
```
├── helpers.mjs  # private helpers used only by route.mjs
├── data.json    # static lookup tables
├── README.md    # tool-specific docs (when complex)
└── STATUS.md    # transient — only present when scaffold or needs-adapter
```

## The `{ tool, handler }` shape

```js
// route.mjs
import { z } from "zod";

export const tool = {
  slug: "sweep-quote",
  name: "Sweep Quote",
  description: "Returns floor-up sweep cost for an NFT collection.",
  category: "nft",
  allowedMethods: ["POST"],
  inputsZod: z.object({
    collection: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
    size: z.number().int().min(1).max(50),
  }),
  outputsZod: z.object({ /* ... */ }),
  access: { mode: "free" },           // or { mode: "paid", priceUsdc: "0.05" }
  cache: { ttlMs: 60_000, key: "collection" },
  freshness: { mode: "live" },
};

export async function handler(input) {
  // Pure data-in, data-out. No req/res. No CORS. No auth.
  // createRoute() supplies validated input and serializes the return.
  return { /* matches outputsZod */ };
}
```

The wrapper at `axiom/website/api/_lib/route.mjs` reads `tool.access`,
`tool.cache`, `tool.allowedMethods`, validates `tool.inputsZod`, then
calls `handler(input)`. Tools never see HTTP details.

## Runtime adapter boundary

`axiom-toolpass` owns pure tool modules, not a specific hosting runtime. The current production adapter is `axiom/website` on Vercel, but every route must stay portable enough for a future Cloudflare Workers or Express adapter to call the same `{ tool, handler }` export without rewriting tool logic.

Adapter responsibilities are deliberately outside `tools/<lane>/<slug>/`:

- translate the host request into the wrapper contract, for example `fetch(request, env)` on Cloudflare Workers, `(req, res)` on Express, or a Vercel function event;
- supply environment/config through the adapter, not through module-global tool side effects;
- normalize CORS, method contracts, input parsing, x402 payment challenges, Tool Pass SIWE holder checks, settlement, cache headers, and structured errors;
- await side effects that matter before the response exits: priced x402 settlement, Tool Pass usage reporting, attribution logs, cache writes, and any other receipt a caller or operator will rely on later.

Tool modules should remain deterministic data handlers: validated input in, validated JSON out. They should not import Vercel-only request helpers, call `res.end()`, assume Node-only globals when a standard Web API is enough, or return early while reporting/settlement/cache writes continue in the background. Serverless does not honor intentions after exit; the adapter must complete the economic and audit receipts before it returns.

## Why git submodule (not npm, not copy-on-build)

Three options were on the table:

| | submodule | npm | copy-on-build |
|---|---|---|---|
| Update flow | bump SHA, commit | publish version, bump dep | re-run script, commit generated files |
| Build dependency on network | NO | YES (npm registry) | YES (git remote) |
| Deploy stability | high (SHA is pinned) | high (semver is pinned) | medium (HEAD can move) |
| Dev loop friction | low | medium (publish step) | low |
| Touches website git | yes (submodule pointer) | yes (package-lock) | yes (generated routes) |

Submodule wins because: 1 fewer moving part (no npm publish), build doesn't need npm network (Vercel can cache), SHA pin is unambiguous.

## Access and payment gates (implemented)

Production tool endpoints are no longer all-free public routes. The live catalog exposes its enabled count and ERC-8257 coverage through `/api/manifest` (`stats.total` and `stats.onChain`) instead of a hand-maintained prose number. The website wrapper resolves `tool.access` before calling the handler and returns one of the documented first-use paths:

- **Free or free-tier**: unauthenticated calls return `200` when the tool is intentionally free or tiered with public fields.
- **x402 priced**: unauthenticated paid calls return `402` with a base64 JSON `payment-required` header, legacy `x-payment-required` mirror, `x-402-version`, `accepts[0].network === "eip155:8453"`, decimal USDC amount in discovery metadata, and atomic `accepts[0].amount` plus `accepts[0].maxAmountRequired` in the 402 envelope. Paid retries should carry the signed authorization in `payment-signature`; legacy `x-payment` is a compatibility fallback, not the preferred first-use path.
- **Tool Pass holder bypass**: eligible tools expose SIWE holder auth metadata in `/api/manifest` under `firstUse.toolPass` and beside each tool at `toolsBySlug.<slug>.access.toolPass`.
- **Pass-only identity proof**: pass-only routes that have no x402 price return a zero-value identity challenge with `maxAmountRequired: "0"` rather than a paid quote.

The consumer contract is generated through the website surfaces: `/api/manifest`, `/tools`, `/tools.llms.txt`, `/skill.md`, `/.well-known/mcp.json`, `/api/mcp`, and per-tool `/.well-known/ai-tool/<slug>.json` manifests. Do not hand-maintain method, price, or Tool Pass examples here when the aggregate manifest already exposes the executable `call` shape.

Spec references are supporting evidence, not the consumer contract. For ERC-8257, use `https://eips.ethereum.org/EIPS/eip-8257` as the primary stable mirror and keep `https://ercs.ethereum.org/ERCS/erc-8257` as a secondary cross-check. If a mirror temporarily renders without authors, table-of-contents chrome, or canonical metadata, the Tool Pass verifier should still trust the live `/.well-known/ai-tool/<slug>.json` manifest hash, on-chain ToolRegistry config, and predicate collection receipt over prose on a spec site.

Buyer examples must preserve the custody boundary as part of the architecture. Paid x402 docs should tell callers to parse the header-native challenge before signing, point callers at managed wallet/provider, Bankr, browser-wallet, or local-signer paths the agent is already authorized to use, then require an explicit maximum spend ceiling, `maxAmountRequired` and atomic `amount` comparison, approved `network`/`asset`/`payTo`/`resource` binding, `payment-signature` retry transport, response-integrity metadata preservation, and EIP-3009 `validAfter` clock-skew handling before any payment proof is signed. Do not introduce raw-private-key-shaped examples into first-use docs just to make a snippet runnable.

Surface B payment descriptors are fixed-price-only until explicit `upto`/metered support lands. A route descriptor or manifest must not advertise metered pricing before the website adapter, aggregate discovery surfaces, MCP metadata, and Tool SDK reporting path can prove usage accounting. Metered x402 needs a single-use nonce, a validAfter/deadline window, resource and recipient binding, usage measurement, and settlement amount is actual usage and must be <= the signed maximum.

### Tool SDK parity and usage reporting

Surface B callers can discover tools by slug, by ERC-8257 id, or through SDK-level catalogs. Reporting must therefore use a composite key instead of a single ambiguous string:

- `toolChainId`: the CAIP-2 chain for the ToolRegistry entry, currently `eip155:8453` for Base.
- `toolRegistryAddress`: the ToolRegistry contract address used for the on-chain receipt.
- `toolOnchainId`: the ERC-8257 id from `toolsBySlug.<slug>.onChain.toolId` or `toolsByOnChainId.<toolOnchainId>`.
- `toolSlug`: the stable callable slug that maps to `https://www.clawbots.org/api/tools/<slug>`.

Client CLIs should accept an explicit `--tool-ref` that can be either a slug such as `gas-oracle` or an on-chain id such as `116`, then resolve it through `/api/manifest` before calling or reporting. Servers must not treat the caller's `--tool-ref` as the reporting identity. The adapter should report the resolved composite key above, together with the x402 settlement or Tool Pass identity receipt, so SDK integrations can reconcile slug-level UX with registry-level accounting.

For Tool SDK parity, treat references and reporting keys as different layers. A caller-facing reference can be a slug, a bare ERC-8257 id, or a composite coordinate such as `8453,<toolRegistryAddress>,116`. External marketplace references such as `8453,x402_bazaar,<id>` may help a client discover a listing, but Surface B reporting must still resolve back to the clawbots.org manifest entry and emit the canonical tuple: `toolChainId`, `toolRegistryAddress`, `toolOnchainId`, and `toolSlug`. The server-side reporter authority is the adapter plus live manifest/registry lookup; a client cannot self-assert the reporting identity by choosing a convenient `--tool-ref` string.

Pass-only predicateGate access is also a Tool SDK parity case. A pass-only challenge is a zero-value identity proof with `maxAmountRequired: "0"`, not a paid quote and not a silent free bypass. The adapter should report it as predicate/Tool Pass identity evidence, while priced x402 calls must report settlement evidence. Both routes still need the same replay boundary: an in-memory replayGuard is acceptable only as a per-instance defense, while production single-use semantics that span serverless instances require a shared-store replayGuard.

The adapter must expose failure identity with the same precision as success identity. `settlement-failed` means the priced x402 route did not complete the paid economic side effect, even if verification parsed a syntactically valid proof. `reporting-failed` means the Tool SDK or usage-reporting side effect did not land and future audits cannot rely on the usage receipt. `predicate-identity` means a pass-only or holder path proved identity/eligibility and should be reconciled separately from paid settlement evidence. Do not collapse those states into a generic success/error string or let handler output mask them.

Usage reporting is an adapter side effect, not handler business logic. The request is complete only after the adapter has awaited payment verification, settlement/reporting, and any Tool Pass usage/report receipts that matter to future audits. If Tool SDK semantics change, add a compatibility harness in the website checkout that resolves a representative slug and on-chain id through `/api/manifest`, calls the route, and proves the resolved reporting key matches the live manifest before publishing compatibility claims.

Decision-support tools must also preserve the advice boundary. Surface B may sell bounded evidence retrieval: risk scores, source receipts, narrative state, wallet facts, ERC-8257 manifests, and x402 quotes. It must not sell instructions to buy, sell, hold, enter, exit, front-run, ape, or accumulate. Descriptors, examples, and handler-visible hints should frame outputs as research evidence for caller review, not as trading recommendations or financial advice.

## Streaming and completion boundary

Surface B is final-JSON by default. A handler may call an upstream that supports streaming, but the Tool Pass route is not considered a streaming endpoint unless its descriptor explicitly declares `streaming: "ndjson"` and the website wrapper knows how to expose that contract in `/api/manifest`, MCP metadata, `/tools.llms.txt`, and `/skill.md`.

If streaming is introduced later, the payment boundary moves to stream completion, not first byte:

- every NDJSON chunk must have a declared schema and be validated before it leaves the route;
- provisional chunks must be labeled as provisional and must not be counted as final handler output;
- priced x402 settlement, Tool Pass usage reporting, attribution logs, cache writes, and other side effects that matter must be awaited after the final chunk and before the serverless function exits;
- failed or aborted streams must return a named terminal error record instead of looking like a successful partial response.

Until those wrapper and catalog fields exist, new tools should keep `streaming: false` or omit the field and return one validated final JSON object.
