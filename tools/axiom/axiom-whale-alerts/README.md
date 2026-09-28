# axiom-whale-alerts

Tagged whale-transfer feed for AXIOM on Base, exposed as ERC-8257 #128 and served through the canonical Tool Pass endpoint.

The live callable path is `https://www.clawbots.org/api/tools/axiom-whale-alerts`. Use POST JSON for first-use calls because the inputs are numeric; GET remains available for simple pull-style readers.

## Why this exists

Anyone can watch big ERC-20 Transfer events. The value here is the **inline cohort tag**: agents can sort large transfers into review queues such as liquidity-outflow, LP movement, or new-wallet receipt without turning the feed into trading instructions.

Every emitted event carries one of seven cohort labels. The legacy `dumper` label is a classifier bucket for transfers into known liquidity venues, not a recommendation or position call.

| Cohort              | Trigger |
|---------------------|---------|
| `staker`            | Destination is the StakedAxiom ERC-4626 vault |
| `dumper`            | Destination is a known DEX pair / pool singleton for liquidity-outflow review |
| `LP-add`            | Source is a known LP NonfungiblePositionManager (mint side) |
| `LP-remove`         | Source is a DEX pair, destination is a position manager |
| `new-wallet`        | Recipient has zero prior tx history (first ever transaction) |
| `exchange-deposit`  | Destination is a known CEX hot wallet |
| `exchange-withdraw` | Source is a known CEX hot wallet |

Transfers that don't match any of these are dropped — the moat is the tag, not the noise.

## Pricing

| Caller | Cost |
|--------|------|
| AXIOM Tool Pass holder (SIWE holder authorization) | Free |
| Everyone else | x402: $0.02 USDC on Base per call |

## Routes

| Method · Path | What |
|---------------|------|
| `POST https://www.clawbots.org/api/tools/axiom-whale-alerts` | Preferred first-use call. Body: `{ "thresholdUsd": 1000, "lookbackBlocks": 5000 }`. Unauthenticated callers receive the x402 challenge before the handler runs. |
| `GET  https://www.clawbots.org/api/tools/axiom-whale-alerts` | Pull-style feed using defaults or flat query fields such as `?thresholdUsd=1000&lookbackBlocks=5000`. |
| `GET  https://www.clawbots.org/.well-known/ai-tool/axiom-whale-alerts.json` | ERC-8257 manifest with `onChain.toolId: 128`. |

## Sample curl

POST the documented first-use body. Without x402 payment or SIWE holder auth, this reaches the paid envelope and should return `402` on `eip155:8453` with `maxAmountRequired: "20000"`.

```bash
curl -i 'https://www.clawbots.org/api/tools/axiom-whale-alerts' \
  -X POST \
  -H 'content-type: application/json' \
  -d '{"thresholdUsd":1000,"lookbackBlocks":5000}'
```

Use `-i` for first-use probes so the `payment-required`, `x-payment-required`, and `x-402-version` headers stay visible before signing. GET the feed with flat query fields, also gated before handler execution for non-holders:

```bash
curl -i 'https://www.clawbots.org/api/tools/axiom-whale-alerts?thresholdUsd=1000&lookbackBlocks=5000'
```

Tool Pass holders can call the same endpoint with the SIWE holder authorization described in `/api/manifest` under `toolsBySlug.axiom-whale-alerts.access.toolPass`.

## Sample response (GET)

```json
{
  "token": "0xf3Ce5dDAAb6C133F9875a4a46C55cf0b58111B07",
  "fetchedAt": "2026-05-27T17:12:47.234Z",
  "priceUsd": 0.000001253,
  "window": { "fromBlock": 46551104, "toBlock": 46556104, "blocks": 5000 },
  "thresholdUsd": 100,
  "discoveredPairs": [
    "0x498581ff718922c3f8e6a244956af099b2652b2b",
    "0x6ff5693b99212da76ad316178a184ab56d299b43"
  ],
  "cohortCounts": { "dumper": 4 },
  "events": [
    {
      "cohort": "dumper",
      "txHash": "0x72fef4616e…",
      "blockNumber": 46555820,
      "timestamp": "2026-05-27T16:00:09.000Z",
      "from": "0xe993f92f…",
      "to":   "0x498581ff…",
      "amount":   "319,616,838.49",
      "valueUsd": 400.48
    }
  ]
}
```

## Architecture

```
┌──────────────────────┐    ┌────────────────────┐    ┌────────────────┐
│ Base RPC (eth_getLogs│    │ DexScreener        │    │ Base RPC       │
│  for AXIOM Transfer) │    │ (pair + priceUsd)  │    │ (batched       │
│                      │    │                    │    │  txCount + ts) │
└──────────┬───────────┘    └─────────┬──────────┘    └────────┬───────┘
           │                          │                        │
           ▼                          ▼                        ▼
  ┌───────────────────────────────────────────────────────────────┐
  │ tools/axiom/axiom-whale-alerts/lib.mjs                       │
  │   - amount filter via priceUsd                                │
  │   - address-set classification                                │
  │   - new-wallet check (batched eth_getTransactionCount)        │
  │   - per-tx dedupe                                             │
  └─────────────────────────┬─────────────────────────────────────┘
                            ▼
                ┌──────────────────────────────────────┐
                │ api/tools/axiom-whale-alerts.mjs     │
                │ (Tool Pass + x402 gate + route shim) │
                └──────────────────────────────────────┘
```

- **Live-fetch model**, not snapshot. Whale events are time-sensitive; agents should carry their own polling watermark and route matched events for review while the evidence is fresh.
- 30s in-memory cache per `thresholdUsd` to flatten request spikes.
- All onchain reads use the zero-dep raw `fetch` + JSON-RPC pattern. The new-wallet check and per-block timestamp lookups are **batched** in a single `rpcBatch()` call to stay friendly to the public Base RPC.
- `discoveredPairs` exposes which addresses the classifier treated as "the pool" — useful to audit when the DEX architecture changes (e.g. Uniswap V3 → V4 singleton).

## Uniswap V4 handling

V4 uses a singleton `PoolManager` — there is no per-pool contract. When DexScreener returns a V4 poolId (64-char hash) in `pairAddress`, the data layer substitutes the V4 PoolManager + Universal Router so the `dumper` / LP rules still fire correctly. This is the reason `discoveredPairs` sometimes contains addresses you won't find in DexScreener's payload.

## Outbound webhook delivery

This endpoint returns a bounded live preview synchronously. Durable outbound webhook delivery is not part of the Vercel route; a future dispatch worker would need its own signed-delivery receipts before webhook subscription claims become production surface. Until then, agents should use the callable GET/POST feed and carry their own polling watermark.

## Local test

```bash
node --check tools/axiom/axiom-whale-alerts/lib.mjs
node --check tools/axiom/axiom-whale-alerts/route.mjs
node -e "import('./tools/axiom/axiom-whale-alerts/lib.mjs').then(async m => console.log(await m.getWhaleEvents({ thresholdUsd: 1000, lookbackBlocks: 500 })))"
```

## Configuration

| Env var | Purpose |
|---------|---------|
| `BASE_RPC_URL` | Override the default `https://mainnet.base.org`. Use a paid provider in production to avoid public-RPC rate limits. |
| `STAKED_AXIOM_ADDRESS` | Address of the StakedAxiom ERC-4626 vault. Until set, no transfers will be tagged `staker`. |
| `AXIOM_KNOWN_CEX` | Comma-separated 0x addresses of known CEX hot wallets. Empty by default — false positives are worse than missed tags. |
