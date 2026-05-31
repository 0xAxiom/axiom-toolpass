/**
 * trait-floor — pure API logic. Called by route.mjs handler.
 *
 * Original CLI source: 0xAxiom/opensea-tools/tools/trait-floor.mjs.
 * Adapter changes:
 *   - API key from process.env.OPENSEA_API_KEY (Vercel env var).
 *   - Trait pairs accepted as structured input, not "Type:Value" strings.
 *   - No argv/process.exit/stderr.
 */

const BASE = "https://api.opensea.io/api/v2";

function requireKey() {
  const k = process.env.OPENSEA_API_KEY;
  if (!k) throw new Error("OPENSEA_API_KEY env var not set");
  return k;
}

async function osGet(path, apiKey, params = {}) {
  const qs = new URLSearchParams(params).toString();
  const url = `${BASE}${path}${qs ? "?" + qs : ""}`;
  const res = await fetch(url, {
    headers: { "x-api-key": apiKey, accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OpenSea ${res.status} on ${path}: ${body.slice(0, 160)}`);
  }
  return res.json();
}

function listingEth(listing) {
  const priceWei =
    listing.price?.current?.value ??
    listing.current_price ??
    listing.base_price ??
    null;
  if (priceWei == null) return null;
  const decimals = listing.price?.current?.decimals ?? 18;
  return Number(BigInt(priceWei)) / 10 ** decimals;
}

export async function fetchTraitFloor({ collection, traits, limit = 5 }) {
  const apiKey = requireKey();
  const traitsParam = JSON.stringify(traits);

  const [listingsData, statsData] = await Promise.all([
    osGet(`/listings/collection/${collection}/best`, apiKey, {
      limit: String(limit),
      traits: traitsParam,
    }),
    osGet(`/collections/${collection}/stats`, apiKey),
  ]);

  const rawListings = listingsData.listings ?? listingsData.orders ?? [];

  const d1 = statsData.intervals?.find((i) => i.interval === "one_day") || {};
  const collectionFloorEth =
    d1.floor_price ?? statsData.total?.floor_price ?? null;

  const items = rawListings
    .map((l) => {
      const eth = listingEth(l);
      const tokenId =
        l.protocol_data?.parameters?.offer?.[0]?.identifierOrCriteria ??
        l.token_id ??
        null;
      return { eth, tokenId: tokenId != null ? String(tokenId) : null };
    })
    .filter((i) => i.eth != null)
    .sort((a, b) => a.eth - b.eth);

  const traitFloorEth = items[0]?.eth ?? null;
  const premium =
    traitFloorEth != null && collectionFloorEth != null && collectionFloorEth > 0
      ? (traitFloorEth - collectionFloorEth) / collectionFloorEth
      : null;

  return {
    collection,
    traits,
    traitFloorEth,
    collectionFloorEth,
    premiumPct: premium != null ? premium * 100 : null,
    listings: items,
    listingsFound: items.length,
    fetchedAt: new Date().toISOString(),
  };
}
