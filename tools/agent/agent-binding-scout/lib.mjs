/**
 * agent-binding-scout — helpers.
 *
 * OpenSea-backed discovery of ERC-8217 agent-bound NFTs in a collection.
 *
 * OpenSea's REST API surfaces the binding inline on the per-NFT endpoint
 * (`/api/v2/chain/{chain}/contract/{contract}/nfts/{id}`) and exposes a
 * `has_agent_binding=true` filter on the collection-list endpoint. The list
 * filter returns identifiers only — the binding payload itself requires a
 * per-NFT fetch. These helpers fan out, enrich each hit with the binding
 * metadata, and return the joined view.
 *
 * Per-NFT enrichment is serialized to dodge OpenSea's stale-cache bug on
 * parallel fan-out (multiple parallel requests on the same collection cause
 * only one entry to be refreshed; sequential calls hit the freshened cache).
 */

const OPENSEA_API_KEY = process.env.OPENSEA_API_KEY || "";
const OPENSEA_BASE    = "https://api.opensea.io/api/v2";

export const DEFAULT_LIMIT = 5;
export const MAX_LIMIT     = 10;

function headers() {
  const h = { accept: "application/json" };
  if (OPENSEA_API_KEY) h["X-API-KEY"] = OPENSEA_API_KEY;
  return h;
}

function upstreamError(message) {
  const err = new Error(message);
  err.httpStatus = 502;
  err.code = "upstream_failed";
  return err;
}

async function listBoundNfts(collection, limit, cursor) {
  const params = new URLSearchParams({
    has_agent_binding: "true",
    limit: String(limit),
  });
  if (cursor) params.set("next", cursor);
  const url = `${OPENSEA_BASE}/collection/${encodeURIComponent(collection)}/nfts?${params}`;
  const r = await fetch(url, { headers: headers() });
  if (!r.ok) {
    const body = await r.text();
    throw upstreamError(`opensea list ${r.status}: ${body.slice(0, 200)}`);
  }
  return r.json();
}

async function getNftOnce(chain, contract, identifier) {
  const url = `${OPENSEA_BASE}/chain/${chain}/contract/${contract}/nfts/${identifier}`;
  const r = await fetch(url, { headers: headers() });
  if (!r.ok) {
    return { error: `opensea get_nft ${r.status}`, identifier, contract };
  }
  const data = await r.json();
  return data.nft || data;
}

// OpenSea's get_nft sometimes returns stale data on first hit and triggers
// an async refresh (visible as `updated_at` advancing during the request).
// The list filter (has_agent_binding=true) is authoritative — when it says
// the NFT has a binding but get_nft returns no `agent_binding`, retry once
// after a short delay to pick up the refreshed payload.
async function getNftWithBinding(chain, contract, identifier) {
  const first = await getNftOnce(chain, contract, identifier);
  if (first.agent_binding) return first;
  await new Promise(r => setTimeout(r, 1500));
  const second = await getNftOnce(chain, contract, identifier);
  return second.agent_binding ? second : first;
}

/**
 * Scan a collection for ERC-8217 agent-bound NFTs and enrich each with
 * the inline binding payload.
 */
export async function scanCollection({ collection, chain = "ethereum", limit = DEFAULT_LIMIT } = {}) {
  const n = Math.max(1, Math.min(MAX_LIMIT, Number(limit) || DEFAULT_LIMIT));

  const list = await listBoundNfts(collection, n);
  const items = Array.isArray(list.nfts) ? list.nfts : [];

  // Per-NFT enrichment must be serialized: OpenSea returns stale data when
  // multiple NFTs in the same collection are requested in parallel and only
  // freshens one of them. Sequential calls hit the freshened cache each time.
  // limit ≤ 10 → bounded latency (~1–2s) is acceptable for a paid endpoint.
  const enriched = [];
  for (const item of items) {
    const detail = await getNftWithBinding(chain, item.contract, item.identifier);
    enriched.push({
      nft: {
        identifier:  item.identifier,
        contract:    item.contract,
        name:        detail.name ?? item.name ?? null,
        image_url:   detail.image_url ?? item.image_url ?? null,
        opensea_url: detail.opensea_url ?? item.opensea_url ?? null,
      },
      binding: detail.agent_binding || null,
    });
  }

  return {
    collection,
    chain,
    fetchedAt:     new Date().toISOString(),
    bindingsFound: enriched.length,
    next:          list.next || null,
    bindings:      enriched,
  };
}
