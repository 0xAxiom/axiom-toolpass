# How to add a new Tool Pass tool

Before doing anything: re-read `DECISION-TREE.md`. If this tool belongs in `axiom-agentic-tools` or `axiom-public` or `normies-tools`, stop and put it there instead.

## Steps

### 1. Pick a lane

`tools/nft/` · `tools/normies/` · `tools/axiom/` · `tools/base/` · `tools/agent/` · `tools/bankr/`

If your tool doesn't match any lane, push back on yourself first — a new lane needs to be a real category, not a singleton. If it really is a new category, open a PR that updates `surface.yaml.lanes` and this doc in the same commit.

### 2. Scaffold the dir

```bash
mkdir -p tools/<lane>/<slug>
cd tools/<lane>/<slug>
```

Slug rules: lowercase, hyphen-separated, ASCII only, 3-50 chars, must be globally unique across both `axiom-toolpass` and `axiom-agentic-tools` (pre-commit checks).

### 3. Write `route.mjs`

Export `{ tool, handler }`. See `docs/ARCHITECTURE.md` for the full shape. Minimum viable:

```js
import { z } from "zod";

export const tool = {
  slug: "my-slug",
  name: "Display Name",
  description: "One-sentence purpose, agent-readable.",
  category: "<lane>",            // matches the parent dir
  allowedMethods: ["POST"],      // or ["GET", "POST"]
  inputsZod: z.object({ /* ... */ }),
  outputsZod: z.object({ /* ... */ }),
  access: { mode: "free" },      // or { mode: "paid", priceUsdc: "0.05" }
  cache: { ttlMs: 60_000 },
  freshness: { mode: "live" },   // live | cached | static
};

export async function handler(input) {
  // Pure fn. No req/res. Return value must match outputsZod.
  return { /* ... */ };
}
```

### 4. Write `tool.yaml`

```yaml
slug: my-slug
name: Display Name
lane: <lane>
deployable: true            # false = scaffold-only, won't generate a website route
price_usdc: "0"             # "0" for free, "0.05"+ for paid
gating: nft-pass            # nft-pass | none
freshness: live             # live | cached | static
cache_ttl_seconds: 60
owner_wallet: "0xef2cc7d15d3421629f93ffa39727f14179f31c75"
data_sources:
  - "https://example.com"   # cite anything the handler fetches
trust_signals:
  evidence_required: true   # handler return must include evidence field
support_url: "https://github.com/0xAxiom/axiom-toolpass/issues"
```

### 5. Run validators locally

```bash
npm run validate    # checks shape, slug uniqueness, lane match, no surface.yaml conflict
npm run list        # shows all tools across all lanes — confirm yours is there
```

### 6. Open PR against `axiom-toolpass` main

CI runs the validators. Once merged, the website's prebuild picks up the submodule bump and generates the route automatically on next deploy.

### 7. Verify after deploy

Use the generated aggregate manifest to get the real method and body; tools are not all POST routes.

```bash
curl -s "https://www.clawbots.org/api/manifest" | jq '.toolsBySlug["<slug>"].call'
```

Then call the API route, not the human `/tools` page:

```bash
curl -i "https://www.clawbots.org/api/tools/<slug>" \
  -H "content-type: application/json" \
  -d '{ /* valid manifest body when call.method is POST */ }'
```

Expected unauthenticated status depends on access mode: free and free-tier tools return `200`; priced tools return a `402` x402 envelope on `eip155:8453`; pass-only tools return a zero-value identity challenge with `maxAmountRequired: "0"`. After ERC-8257 registration, verify the per-tool `/.well-known/ai-tool/<slug>.json` manifest hash, on-chain `toolId`, and Tool Pass predicate collection before calling it shipped.

## What NOT to do

- Don't add `surface.yaml` inside a tool dir. There's exactly one at the repo root.
- Don't import from `axiom-agentic-tools` — that's Surface A, separate concerns.
- Don't import from `axiom-public` or `normies-tools` either, unless it's a pure utility library; if you find yourself reaching for cross-repo logic, the tool probably belongs in one of those repos instead.
- Don't hand-edit `axiom/website/api/tools/<slug>.mjs` — it's generated from this repo.
- Don't reuse a slug that exists in `axiom-agentic-tools`. Pre-commit will reject.
- Don't ship a tool that has no `data_sources` — `evidence_required: true` is the default.
