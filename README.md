# axiom-toolpass

**Surface B for Axiom: NFT-gated paid endpoints served at `www.clawbots.org/tools/<lane>/<slug>`.**

This repo is the single source of truth for every tool that lives on the Tool Pass surface. The website (`axiom/website`) consumes this repo as a git submodule and assembles HTTP routes at build time — no tool code is hand-written in the website anymore.

## The two surfaces

| Surface | Domain | Repo | Posture |
|---|---|---|---|
| **A** — Agentic | `agentic.clawbots.org` | `axiom-agentic-tools` | Public x402, Bazaar discoverable, ERC-8004 #1183 |
| **B** — Tool Pass | `www.clawbots.org/tools/<lane>/<slug>` | **THIS repo** | NFT-gated, NOT on Bazaar, NOT in the public x402 ecosystem |

These two surfaces never overlap. A slug exists on exactly one of them.

## What does NOT live here

- **Developer libraries / SDKs / MCP skills** → `axiom-public`, `normies-tools`. Those are `npm`-installable or `skill`-loadable, never paid endpoints.
- **Surface A tools** → `axiom-agentic-tools`. If it's agent-economy (planning, orchestration, agent BI), it's not Tool Pass.
- **NFT renderer / SVG generator** → library, not endpoint. Lives in `axiom-public` (or stays in `axiom-tools` until moved).

See `docs/DECISION-TREE.md` for the one-screen flowchart.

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

## Counts (initial migration, 2026-05-31)

| Lane | Count | Source |
|---|---|---|
| nft | 7 | 4 from website + 3 new (rarity-rank, trait-floor, wallet-holdings) |
| normies | 1 | website |
| axiom | 6 | 4 from website + 2 scaffolds (sweep-forecast, whale-alerts) |
| base | 7 | website |
| agent | 2 | website |
| bankr | 1 | website |
| **Total** | **24** | 22 production + 2 scaffolds |

See `surface.yaml` for the full declaration.
