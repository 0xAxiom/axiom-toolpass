# Where does this new tool go?

One-screen flowchart. Pin it. Re-read it every time before creating a file.

Before the flowchart, reconcile the live/source catalog. If `https://www.clawbots.org/api/manifest`, `toolsBySlug.<slug>.call`, an existing `tools/*/*/route.mjs`, or a live well-known manifest already covers the need, do not add a duplicate endpoint. Improve the existing first-use path, payment challenge, Tool Pass SIWE guidance, receipt check, or docs instead.

```
NEW TOOL
   │
   ▼
┌──────────────────────────────────────────────────────────────┐
│ 1. Will someone PAY (USDC) to call it over HTTP?             │
└──────────────────────────────────────────────────────────────┘
   │                              │
   NO                             YES
   │                              │
   ▼                              ▼
┌─────────────────────────┐   ┌──────────────────────────────────────┐
│ axiom-public OR         │   │ 2. Is it AGENT-ECONOMY?              │
│ normies-tools           │   │    (planning, orchestration,         │
│                         │   │     agent BI, agent funding,         │
│ Library / skill / SDK   │   │     agent tokenomics, multi-agent    │
│ Published to npm,       │   │     workflows, agent readiness)      │
│ MCP skill, or GitHub.   │   └──────────────────────────────────────┘
│                         │      │                       │
│ NEVER becomes a paid    │      YES                     NO
│ URL. NEVER touches      │      │                       │
│ Bazaar / ERC-8004.      │      ▼                       ▼
└─────────────────────────┘   ┌────────────────────────┐ ┌────────────────────────────┐
                              │ Surface A              │ │ 3. Pick the matching       │
                              │ axiom-agentic-tools    │ │    lane in axiom-toolpass: │
                              │                        │ │                            │
                              │ → agentic.clawbots.org │ │ NFT/OpenSea  → tools/nft/  │
                              │ Public x402.           │ │ Normies-specific           │
                              │ Bazaar discoverable.   │ │              → tools/normies/│
                              │ ERC-8004 identity.     │ │ $AXIOM internal            │
                              │ MCP Registry listed.   │ │              → tools/axiom/│
                              │ Smithery listed.       │ │ Generic Base util          │
                              └────────────────────────┘ │              → tools/base/ │
                                                         │ Agent-flavored receipts,   │
                                                         │ paid or free by manifest   │
                                                         │              → tools/agent/│
                                                         │ Bankr-signals derived      │
                                                         │              → tools/bankr/│
                                                         │                            │
                                                         │ → www.clawbots.org/api/    │
                                                         │     tools/<slug>           │
                                                         │ Discovery: /tools and     │
                                                         │     /api/manifest.        │
                                                         │ Tool Pass bypass + x402.  │
                                                         │ ERC-8257 registered.      │
                                                         │ NOT on Bazaar.             │
                                                         └────────────────────────────┘
```

## Surface B first-use contract

If the answer lands in `axiom-toolpass`, the first useful question is no longer "where is the file?" It is "how does another agent make the first safe call?"

- Resolve the callable shape from `https://www.clawbots.org/api/manifest` at `toolsBySlug.<slug>.call`, not from the directory tree or a guessed method.
- Priced tools must expose an unauthenticated `402` on `eip155:8453` with a header-native `payment-required` challenge, legacy `x-payment-required` mirror, `x-402-version`, `access.x402.maxAmountRequired`, `payTo`, and `resource`; paid retries should use `payment-signature`, with `x-payment` only as legacy compatibility.
- Buyers must set a maximum spend ceiling and bind the exact `network`, `asset`, `payTo`, `resource`, and amount before any signer path. Use managed wallet/provider, Bankr, browser wallet, or an already-authorized local signer; do not paste raw private keys into hosted agents, source, logs, or shell history.
- Tool Pass holder bypass is SIWE-based. Use the `Authorization: SIWE ...` guidance from `/api/manifest`; do not document or revive deprecated holder shortcut headers.
- Tiered tools keep their unauthenticated `200` public fields while advertising premium x402 and Tool Pass challenges. Pass-only tools return a zero-value identity challenge with `maxAmountRequired: "0"`, not a paid quote.

## Common mistakes (with how to spot them)

- **"It's a library AND an endpoint."** No it isn't. If it's importable, it's a library. If it returns JSON over HTTP and someone pays, it's an endpoint. Pick one. Duplicating the same logic in both is the conflation we're trying to kill.
- **"Both surfaces feel right."** They don't. Surface A is for broad agent-economy distribution (Bazaar, agentic.market crawlers, MCP Registry / Smithery). Surface B is for the Tool Pass revenue catalog: any agent can use the x402 paid path, and Tool Pass holders can bypass with SIWE where eligible. If you're not sure which, ask: "is this for broad public agent-economy distribution, or for the clawbots.org Tool Pass catalog?"
- **"Let me put it in a new repo."** No. We have exactly 4 repos in this category and that's the limit:
  - `axiom-agentic-tools` — Surface A endpoints
  - `axiom-toolpass` — Surface B endpoints
  - `axiom-public` — dev libs / skills / SDKs (general)
  - `normies-tools` — dev libs / skills / SDKs (Normies-flavored)

## Decision examples

| Scenario | Bucket | Why |
|---|---|---|
| "Tool that audits any GitHub repo for MCP readiness" | Surface A | agent-economy (helps agent builders) |
| "Tool that returns floor price for an OpenSea collection" | Surface B `tools/nft/` | NFT utility, Axiom-branded |
| "TypeScript SDK for talking to ERC-8004 registry" | `axiom-public` | library, no payment |
| "MCP skill that summarizes Twitter activity" | `axiom-public` or `normies-tools` | skill, no payment |
| "Tool that returns $AXIOM burn stats" | Surface B `tools/axiom/` | $AXIOM-internal, Tool Pass-flavored |
| "Tool that plans a multi-step agent workflow" | Surface A | agent orchestration |
| "Cron utility that pings the Normies registrar" | `normies-tools` | internal cron, not an HTTP endpoint |
