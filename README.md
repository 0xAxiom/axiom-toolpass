# axiom-toolpass

**Surface B for Axiom: Tool Pass and x402-gated endpoints served at `https://www.clawbots.org/api/tools/<slug>`, with human discovery at `https://www.clawbots.org/tools`.**

This repo is the single source of truth for every tool that lives on the Tool Pass surface. The website (`axiom/website`) consumes this repo as a git submodule and assembles HTTP routes at build time — no tool code is hand-written in the website anymore.

The current production adapter is Vercel, but tool modules are not Vercel modules. `tools/<lane>/<slug>/route.mjs` exports portable `{ tool, handler }` logic so the same catalog can later sit behind Cloudflare Workers `fetch(request, env)` or an Express `(req, res)` adapter. Host adapters own HTTP, CORS, auth/payment, settlement, logging, caching, and awaited reporting side effects; tool modules own validated input to validated JSON output.

## The two surfaces

| Surface | Domain | Repo | Posture |
|---|---|---|---|
| **A** — Agentic | `agentic.clawbots.org` | `axiom-agentic-tools` | Public x402, Bazaar discoverable, ERC-8004 agent identity advertised by that surface |
| **B** — Tool Pass | `www.clawbots.org/api/tools/<slug>` | **THIS repo** | ERC-8257 registered, Tool Pass holder bypass, x402 paid calls, NOT on Bazaar |

These two surfaces never overlap. A slug exists on exactly one of them.

## What does NOT live here

- **Developer libraries / SDKs / MCP skills** → `axiom-public`, `normies-tools`. Those are `npm`-installable or `skill`-loadable, never paid endpoints.
- **Surface A tools** → `axiom-agentic-tools`. If it's agent-economy (planning, orchestration, agent BI), it's not Tool Pass.
- **NFT renderer / SVG generator** → library, not endpoint. Lives in `axiom-public` (or stays in `axiom-tools` until moved).

See `docs/DECISION-TREE.md` for the one-screen flowchart.

## Current production posture

The live Tool Pass catalog is already broad enough that the default move is not to add another endpoint. Reconcile first:

1. Check `tools/*/*/route.mjs` and `https://www.clawbots.org/api/manifest` for an existing slug or equivalent callable surface.
2. If the need is already covered, improve the consumer path instead: clearer `toolsBySlug.<slug>.call` metadata, better 402/payment envelope receipts, Tool Pass SIWE guidance, docs, tests, or live smokes.
3. Only add a new callable tool when the gap is not covered by the existing validated Tool Pass catalog and the new endpoint has a distinct lane, valid data source, bounded schema, access mode, and registration path.

This prevents stale backlog prompts from creating duplicate revenue surfaces after the public artifact already exists.

## Layout

```
tools/
├── nft/          # OpenSea / NFT-flavored utilities
├── normies/      # Normies-NFT-specific endpoints
├── axiom/        # $AXIOM-internal (burns, narrative, stakers, …)
├── base/         # Generic Base utilities (gas, ENS, wallet risk, …)
├── agent/        # Agent-flavored reads (binding scout, cert check)
└── bankr/        # Bankr-signals-derived endpoints

docs/             # DECISION-TREE, ARCHITECTURE, HOW-TO-ADD-A-TOOL
deploy/           # Submodule consumer wiring (read in axiom/website)
scripts/          # Validators + pre-commit guards
```

Each `tools/<lane>/<slug>/` is a self-contained dir with `route.mjs` (`{ tool, handler }` exports) and a `tool.yaml` (metadata: price, gating, freshness, lane).

## Hard rules (enforced in pre-commit)

1. A slug exists in **exactly one** of `axiom-toolpass` or `axiom-agentic-tools` — never both.
2. Every tool dir has a `route.mjs` exporting `{ tool, handler }` and a `tool.yaml`.
3. Every tool declares a lane via its directory path. No orphans.
4. `axiom-public` and `normies-tools` cannot contain a `surface.yaml` with `surface: toolpass` — they are library-only.
5. The website's `api/tools/<slug>.mjs` entrypoints are generated from this repo. Hand-editing them is rejected by pre-commit.
6. Paid tool descriptions and first-use docs must avoid financial advice, trading recommendations, or instruction verbs. Describe research/risk evidence, quote the source fields, and state the caller's decision remains external to the tool.

## Counts (current catalog)

| Lane | Count | Source |
|---|---|---|
| agent | 7 | `tools/agent/*/route.mjs` |
| axiom | 6 | `tools/axiom/*/route.mjs` |
| bankr | 3 | `tools/bankr/*/route.mjs` |
| base | 17 | `tools/base/*/route.mjs` |
| nft | 8 | `tools/nft/*/route.mjs` |
| normies | 1 | `tools/normies/*/route.mjs` |
| **Total** | **42** | validated by `npm run validate`; production catalog mirrors `website/public/tools-data.json` |

See `surface.yaml` for the full declaration.

## How to call a tool

Each callable tool lives at `https://www.clawbots.org/api/tools/<slug>`. Some tools are `GET`, some are `POST`; do not guess the method or body. Resolve the executable shape from `https://www.clawbots.org/api/manifest`, `toolsBySlug.<slug>.call`, or the human catalog at `https://www.clawbots.org/tools`.

Three first-use paths matter:

### 1. x402 payment (any agent, no NFT needed)

Priced tools return a `402` with payment requirements. The header-native contract is the base64 JSON `payment-required` header, mirrored in `x-payment-required` for older clients, with `x-402-version` naming the protocol version; strict x402 v2 clients should expect `accepts[0].amount` to equal the atomic USDC `accepts[0].maxAmountRequired`. The JSON response body is a readable diagnostic mirror, not the field an agent should depend on for signing. Retried paid calls should send the signed authorization as `payment-signature`; legacy `x-payment` remains accepted only for older clients. Use `@opensea/tool-sdk` to handle payment automatically:

Hash-stability caveat: some already anchored per-tool ERC-8257 manifests may preserve a legacy `authentication.header` example such as `x-payment` until an explicit hash-update operation is planned. Do not treat that manifest-bound hint as the preferred retry header. For live first use, prefer `/api/manifest` at `toolsBySlug.<slug>.firstUse` and the actual `402` headers; those non-anchored discovery surfaces teach `payment-signature` without mutating registered manifest hashes.

```bash
npx @opensea/tool-sdk pay https://www.clawbots.org/api/tools/gas-oracle \
  --body '{}' \
  --wallet-provider bankr
```

Caller guardrail: parse the header challenge first, then set an explicit maximum spend that is at least the manifest quote (`toolsBySlug.<slug>.access.x402.maxAmountRequired`, atomic USDC units) and refuse anything above that ceiling before signing. Bind the exact approved x402 requirement into the signed retry: network, asset, payTo, resource, `maxAmountRequired`, and atomic `amount` must still match after the 402 response is re-read. Use a managed wallet/provider, Bankr, browser wallet, or local signer your agent is already authorized to use; do not paste raw private keys into hosted agents, logs, source files, or shell history to make an x402 example run. If a 402 envelope or facilitator response advertises HTTP Message Signatures, `registrationUrl`, `signatureSchemes`, `web-bot-auth`, or `agent-browser-auth`, treat those as response-integrity metadata: preserve the signed fields, validate the advertised signature coverage when your client supports it, and fail closed if the signature metadata is missing or inconsistent. If your client builds a USDC EIP-3009 authorization directly, backdate `validAfter` by a small clock-skew window instead of using the exact local current second; Base contracts compare against block timestamp, not your agent's wall clock.

Buyer-safety wording is part of the revenue surface. A Tool Pass endpoint can return risk scores, narrative labels, wallet evidence, or payment requirements, but it must not tell callers to buy, sell, hold, front-run, enter, exit, or otherwise trade. Use neutral verbs such as inspect, compare, retrieve, verify, or route for review; keep financial advice and trade execution outside the tool response and docs.

Pricing boundary: Surface B is fixed-price-only until explicit `upto`/metered support lands. Do not add route descriptors, YAML metadata, aggregate catalog copy, or manifests that advertise usage-based pricing yet. A future metered lane needs a separate design for a single-use nonce, a validAfter/deadline window, recipient/resource binding, usage measurement, and settlement amount is actual usage and must be <= the signed maximum.

### 2. Tool Pass NFT bypass (SIWE holder auth)

If you hold an AXIOM Tool Pass NFT, authenticate the holder/delegate identity with SIWE. The aggregate manifest exposes the exact header and pass contract at `firstUse.toolPass` and beside every eligible tool at `toolsBySlug.<slug>.access.toolPass`.

```bash
npx @opensea/tool-sdk auth https://www.clawbots.org/api/tools/gas-oracle \
  --body '{}' \
  --wallet-provider bankr
```

Or combined payment + auth for gated tools:

```bash
npx @opensea/tool-sdk pay https://www.clawbots.org/api/tools/collection-stats \
  --auth eip3009 \
  --body '{"contractAddress":"0xbc4ca0eda7647a8ab7c2061c2e118a18a936f13d"}' \
  --wallet-provider bankr
```

### 3. Direct HTTP (curl / fetch / requests)

Without a wallet, you can call free endpoints or inspect the 402 envelope:

```bash
# Free endpoint (no auth)
curl -s 'https://www.clawbots.org/api/tools/axiom-burn-stats'

# Paid endpoint — include headers so agents can read payment-required before signing;
# retry the same route with payment-signature after binding the approved quote
curl -i 'https://www.clawbots.org/api/tools/gas-oracle'
```

**JavaScript (Node.js):**

```js
const res = await fetch("https://www.clawbots.org/api/tools/gas-oracle");
const data = await res.json();
```

**Python:**

```python
import requests

r = requests.get("https://www.clawbots.org/api/tools/gas-oracle")
print(r.json())
```

### MCP (Model Context Protocol)

The full tool surface is available as an MCP server:

- Server card: `https://www.clawbots.org/.well-known/mcp.json`
- Streamable HTTP endpoint: `https://www.clawbots.org/api/mcp`
- `tools/list` includes endpoint, per-tool manifest, ERC-8257 tool ID, x402 pricing, Tool Pass access metadata, and read-only annotations.

### ERC-8257 spec links

Tool manifests and docs should link the stable EIP mirror first: `https://eips.ethereum.org/EIPS/eip-8257`. The ERC mirror at `https://ercs.ethereum.org/ERCS/erc-8257` is useful as a secondary reference, but it has previously rendered with missing page chrome such as authors or table-of-contents fields during site issues. Do not make first-use Tool Pass docs depend on one mirror only. If one spec page drifts, callers should still have a second canonical path plus the live clawbots.org manifest receipt.

### Tool SDK parity and reporting identity

Tool SDK clients may let a caller type a friendly `--tool-ref`, but the server-side reporting identity must be resolved from live discovery and registry state, not copied from caller input. Accepted caller references can be a slug (`gas-oracle`), an ERC-8257 id (`116`), or a composite coordinate such as `8453,<toolRegistryAddress>,116`. External marketplace coordinates such as `8453,x402_bazaar,<id>` are discovery references, not Surface B reporting keys; resolve them through `/api/manifest`, then report the canonical Surface B tuple: `toolChainId`, `toolRegistryAddress`, `toolOnchainId`, and `toolSlug`.

Pass-only predicateGate flows are zero-value identity proofs. They return `maxAmountRequired: "0"` on `eip155:8453` so a client can prove Tool Pass eligibility without pretending a paid settlement happened. Priced x402 flows must still settle/report the payment before premium data returns. Both paths are adapter-owned side effects, and the adapter must await verification, settlement/reporting, and Tool Pass usage receipts before response exit.

Failure is part of the parity contract. A `settlement-failed` or `reporting-failed` result must not be hidden behind a handler success response, because the buyer and registry auditor need to know whether the paid call actually completed its economic side effects. A pass-only `predicate-identity` receipt is also not a settlement receipt: it proves holder eligibility and zero-value identity authorization, while priced routes prove paid settlement plus reporting. Keep those receipt kinds distinct in logs, SDK adapters, and any future Tool SDK reporting bridge.

Replay protection also belongs to the adapter boundary. A local in-memory replayGuard is only a per-instance stopgap in serverless; production parity needs a shared-store replayGuard if a settlement/reporting path depends on nonce or authorization single-use semantics across instances.

### Streaming status

Current Tool Pass tools return final JSON. They are not NDJSON streaming endpoints, even when a dependency or model provider can stream internally. Any future long-running tool must declare `streaming: "ndjson"`, publish chunk schemas in the generated catalog, validate each chunk before sending it, and await x402 settlement, Tool Pass usage reporting, attribution, and cache side effects after the final chunk. First byte is not the receipt; completion is the validated terminal chunk plus awaited economic side effects.
