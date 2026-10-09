# How to add a new Tool Pass tool

Before doing anything: re-read `DECISION-TREE.md`. If this tool belongs in `axiom-agentic-tools` or `axiom-public` or `normies-tools`, stop and put it there instead.

Current production posture: **do not start by adding a new endpoint.** First reconcile the request against the live/source catalog: `tools/*/*/route.mjs`, `https://www.clawbots.org/api/manifest`, `toolsBySlug.<slug>.call`, and representative `/.well-known/ai-tool/<slug>.json` manifests. If an existing tool already answers the need, fix first-use metadata, examples, payment envelopes, docs, tests, or live verification instead of creating a duplicate slug. Only continue with this guide when the gap is genuinely uncovered by the current 41-tool Tool Pass catalog.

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

Keep runtime details out of tool code. `axiom-toolpass` modules must stay portable across the current Vercel adapter and future Cloudflare Workers or Express adapters. A future worker should be able to translate `fetch(request, env)` into the same wrapper contract without patching `tools/<lane>/<slug>/route.mjs`; an Express adapter should do the same from `(req, res)`. Do not import host-specific request/response helpers in tool modules, do not depend on background work after the HTTP response, and thread any environment/config through the adapter layer.

Description and output wording are part of first-use safety. Paid tools may expose research evidence, risk labels, narrative state, or quote metadata, but they must not provide financial advice or trading recommendations. Avoid instruction verbs such as buy, sell, hold, front-run, enter, exit, ape, or accumulate. Prefer neutral caller verbs such as inspect, compare, retrieve, verify, or route for review, and state that any trading decision remains outside the Tool Pass response.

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

### 6. Check deploy metadata before any template publish

Creator-side deploy helpers and upstream ERC-8257/x402 templates may shell out during Vercel setup. Treat local metadata as hostile until validation says otherwise:

- Keep `package.json.name` in npm-safe lowercase ASCII only. No whitespace or shell metacharacters.
- Keep `.env*.example` variable names uppercase ASCII with underscores only. No hyphens, whitespace, command substitution, or shell metacharacters.
- Never copy untrusted package names or env-example keys into a shell command without argv-style escaping or an allowlist.

`npm run validate` enforces these constraints for this repo before a website submodule bump or deploy.

### 7. Open PR against `axiom-toolpass` main

CI runs the validators. Once merged, the website's prebuild picks up the submodule bump and generates the route automatically on next deploy.

### 8. Verify after deploy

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

Expected unauthenticated status depends on access mode:

- **Ordinary public-free tools** return `200` with valid JSON.
- **Tiered tools** return `200` for public fields while exposing premium x402 and Tool Pass holder challenges in `/api/manifest`.
- **Priced tools** return a `402` x402 envelope on `eip155:8453` with atomic `accepts[0].amount` and `accepts[0].maxAmountRequired` quotes that match each other. The signing contract is header-native: emit and preserve the base64 JSON `payment-required` header, keep `x-payment-required` as a legacy mirror, set `x-402-version`, retry with the signed authorization in `payment-signature`, and treat the JSON body as a diagnostic/readable mirror rather than the source of truth for payment construction. Legacy `x-payment` remains accepted for older clients, but new first-use docs should teach `payment-signature`. If an already registered per-tool ERC-8257 manifest still carries a legacy `authentication.header` example, do not edit that manifest-bound field just for copy polish; use aggregate `/api/manifest` first-use metadata for the current preferred header unless an explicit on-chain manifest hash update is part of the change.
- **Pass-only tools** return a zero-value EIP-3009 identity challenge on `eip155:8453` with `maxAmountRequired: "0"`, not a paid USDC quote.

Tool SDK-compatible gated invocation is a retry flow, not just a status check. The caller reads the `402` challenge, creates the approved `payment-signature` proof or Tool Pass SIWE holder proof, retries the same route with the valid header, then receives the handler result. The website gate must verify the predicate or priced payment before handler access, settle priced x402 payments before returning premium data, and await any usage/reporting side effect that matters for attribution before the serverless response exits.

Preserve the receipt kind in every adapter and smoke test. Priced routes can finish as paid settlement evidence, `settlement-failed`, or `reporting-failed`; pass-only and holder routes can finish as `predicate-identity` / Tool Pass identity evidence. Do not treat `predicate-identity` as a paid settlement, and do not let `settlement-failed` or `reporting-failed` responses look like successful premium calls. If a new tool needs different semantics, add the adapter/reporting contract before registration.

Pricing contract: Surface B is fixed-price-only until explicit `upto`/metered support lands. Do not set `pricingMode`, `priceMode`, `scheme`, or `type` to `upto`, `metered`, `usage`, `usage-based`, or `dynamic` in `route.mjs` or `tool.yaml`; do not add `metered: true` or usage-meter fields. Metered pricing needs a separate adapter design with a single-use nonce, a validAfter/deadline window, recipient/resource binding, measured usage, and settlement amount is actual usage and must be <= the signed maximum.

Surface B tools currently return final JSON responses. Do not imply that a handler is stream-safe just because an upstream API can stream. If a future tool needs long-running output, add an explicit `streaming: false | "ndjson"` descriptor field, document each NDJSON chunk schema, validate every chunk before sending it, and keep payment settlement, usage accounting, reporting, and cache writes pending until the stream terminates. First byte is not completion. Completion is the final validated chunk plus awaited economic side effects.

First-use examples should also protect the buyer before any signature is produced. Teach agents to parse the header challenge first, read the manifest quote, set an explicit maximum spend ceiling that covers `access.x402.maxAmountRequired` and rejects higher quotes, bind the approved x402 requirement into the signed retry (`network`, `asset`, `payTo`, `resource`, `maxAmountRequired`, and atomic `amount`), use a managed wallet/provider or other already-authorized signer instead of pasting raw private keys into hosted agents, preserve and validate any HTTP Message Signatures response-integrity metadata (`registrationUrl`, `signatureSchemes`, `web-bot-auth`, or `agent-browser-auth`) when the 402 envelope or facilitator response advertises it, and account for EIP-3009 clock skew by using a slightly backdated `validAfter` when they construct USDC authorizations directly. Do not leave autonomous callers to discover client default caps, requirement drift, raw-key custody mistakes, unsigned-response drift, or block-timestamp strictness during payment.

After ERC-8257 registration, verify the per-tool `/.well-known/ai-tool/<slug>.json` manifest hash, on-chain `toolId`, and Tool Pass predicate collection before calling it shipped.

When citing the ERC-8257 spec in tool docs, prefer the stable EIP mirror `https://eips.ethereum.org/EIPS/eip-8257` and include the ERC mirror `https://ercs.ethereum.org/ERCS/erc-8257` only as a secondary reference. First-use docs must not depend on one spec-rendering site: if either mirror loses authors, table-of-contents chrome, or canonical page metadata during a site issue, the live clawbots.org manifest plus the alternate spec mirror should still let an agent verify the registration contract.

## What NOT to do

- Don't add `surface.yaml` inside a tool dir. There's exactly one at the repo root.
- Don't import from `axiom-agentic-tools` — that's Surface A, separate concerns.
- Don't import from `axiom-public` or `normies-tools` either, unless it's a pure utility library; if you find yourself reaching for cross-repo logic, the tool probably belongs in one of those repos instead.
- Don't hand-edit `axiom/website/api/tools/<slug>.mjs` — it's generated from this repo.
- Don't reuse a slug that exists in `axiom-agentic-tools`. Pre-commit will reject.
- Don't ship a tool that has no `data_sources` — `evidence_required: true` is the default.
