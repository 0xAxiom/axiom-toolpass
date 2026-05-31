# Architecture

## How a Tool Pass URL becomes a response

```
client → www.clawbots.org/tools/nft/sweep-quote
              │
              ▼
   ┌───────────────────────────────────────────────────┐
   │ axiom/website (Next.js + Vercel functions)        │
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
                                          www.clawbots.org/tools/...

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

## NFT gating (planned, not implemented)

Today every `/api/tools/<slug>` is free public access. The Tool Pass NFT gate is implemented at `src/pages/api/tool-pass/[id].json.ts` for NFT metadata only — actual gating of tool endpoints is a follow-up. When implemented, it will live in `api/_lib/gate.mjs` (the wrapper already calls `checkAccess()`) and read the caller's wallet from an x-tool-pass-signature header.
