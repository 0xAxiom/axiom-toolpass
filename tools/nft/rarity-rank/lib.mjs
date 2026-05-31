/**
 * rarity-rank — pure API logic. Called by route.mjs handler.
 *
 * Original CLI source: 0xAxiom/opensea-tools/tools/rarity-rank.mjs.
 * Adapter changes:
 *   - API key read from process.env.OPENSEA_API_KEY (Vercel env var) instead of
 *     ~/.axiom/wallet.env. The Vercel project must have OPENSEA_API_KEY set.
 *   - No argv/process.exit/stderr — pure data in, data out.
 *   - No human-rendering function; route returns the structured object verbatim.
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
    throw new Error(`OpenSea ${res.status} on ${path}: ${body.slice(0, 200)}`);
  }
  return res.json();
}

function listingEth(listing) {
  const priceWei = listing.price?.current?.value ?? listing.current_price ?? null;
  if (priceWei == null) return null;
  const decimals = listing.price?.current?.decimals ?? 18;
  return Number(BigInt(priceWei)) / 10 ** decimals;
}

export async function fetchRarityRank({ collection, tokenId, chain = "ethereum" }) {
  const apiKey = requireKey();

  const colData = await osGet(`/collections/${collection}`, apiKey);
  const contract =
    colData.contracts?.find((c) => c.chain === chain)?.address ??
    colData.contracts?.[0]?.address;
  if (!contract) throw new Error(`No contract found for collection "${collection}" on chain "${chain}"`);

  const totalSupply = colData.total_supply ?? null;
  const collectionName = colData.name ?? collection;

  const [nftData, traitData] = await Promise.all([
    osGet(`/chain/${chain}/contract/${contract}/nfts/${tokenId}`, apiKey),
    osGet(`/traits/${collection}`, apiKey).catch(() => null),
  ]);

  const nft = nftData.nft ?? nftData;
  const traits = nft.traits ?? [];
  const rarityRank = nft.rarity?.rank ?? null;
  const rarityScore = nft.rarity?.score ?? null;
  const rarityStrategy = nft.rarity?.strategy_version ?? null;
  const imageUrl = nft.image_url ?? nft.image?.url ?? null;

  let listingEthVal = null;
  try {
    const listing = await osGet(
      `/listings/collection/${collection}/nfts/${tokenId}/best`,
      apiKey,
    );
    const orders = listing.listings ?? listing.orders ?? (listing.order_hash ? [listing] : []);
    if (orders.length > 0) listingEthVal = listingEth(orders[0]);
  } catch (_) {
    // unlisted is a valid state
  }

  const traitCounts = traitData?.counts ?? {};
  const annotatedTraits = traits.map((t) => {
    const cat = traitCounts[t.trait_type] ?? {};
    const traitCount = cat[t.value] ?? null;
    const freq =
      traitCount != null && totalSupply != null && totalSupply > 0
        ? traitCount / totalSupply
        : null;
    return {
      type: t.trait_type,
      value: t.value,
      count: traitCount,
      frequencyPct: freq != null ? freq * 100 : null,
    };
  });

  annotatedTraits.sort((a, b) => {
    if (a.frequencyPct == null && b.frequencyPct == null) return 0;
    if (a.frequencyPct == null) return -1;
    if (b.frequencyPct == null) return 1;
    return a.frequencyPct - b.frequencyPct;
  });

  const topPct =
    rarityRank != null && totalSupply != null
      ? (rarityRank / totalSupply) * 100
      : null;

  return {
    collection,
    collectionName,
    tokenId: String(tokenId),
    chain,
    contract,
    totalSupply,
    rarityRank,
    rarityScore,
    rarityStrategy,
    topPercentile: topPct,
    listingEth: listingEthVal,
    imageUrl,
    traits: annotatedTraits,
    traitCount: traits.length,
    fetchedAt: new Date().toISOString(),
  };
}
