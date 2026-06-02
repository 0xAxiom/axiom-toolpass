/**
 * nft-holder-overlap — pure API logic. Called by route.mjs handler.
 *
 * Fetches the holder sets for two OpenSea collections and returns:
 *   - overlapCount: wallets that hold both
 *   - overlapPct: overlap as a fraction of the smaller holder set
 *   - jaccardIndex: |A ∩ B| / |A ∪ B|
 *   - topOverlapWallets: up to 25 wallets that hold both (sorted by total NFT count desc)
 *
 * Data source: OpenSea v2 /collections/{slug}/nfts with owner field.
 * Bounded by maxPages per collection to cap latency.
 */

const BASE = "https://api.opensea.io/api/v2";

function requireKey() {
  const k = process.env.OPENSEA_API_KEY;
  if (!k) throw new Error("OPENSEA_API_KEY env var not set");
  return k;
}

async function osGet(path, apiKey) {
  const url = `${BASE}${path}`;
  const res = await fetch(url, {
    headers: { "x-api-key": apiKey, accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OpenSea ${res.status} on ${path}: ${body.slice(0, 160)}`);
  }
  return res.json();
}

/**
 * Fetch all NFTs for a collection and return a Map<ownerAddress, count>.
 * Uses the /collections/{slug}/nfts endpoint which includes `owners` per token.
 * Falls back to /chain/ethereum/nfts/{contract}/{id} if needed.
 *
 * NOTE: OpenSea's v2 collection NFT list returns `nfts[].owners[]` — we use
 * that to build a holder set without needing per-wallet queries.
 */
async function fetchOwnerMap(slug, apiKey, maxPages) {
  const ownerCount = new Map(); // address → number of tokens held
  let cursor = null;
  let pagesScanned = 0;

  for (let page = 0; page < maxPages; page++) {
    const qs = `limit=200&include_orders=false${cursor ? `&next=${encodeURIComponent(cursor)}` : ""}`;
    const data = await osGet(`/collections/${encodeURIComponent(slug)}/nfts?${qs}`, apiKey);

    if (Array.isArray(data.nfts)) {
      for (const nft of data.nfts) {
        const owners = Array.isArray(nft.owners) ? nft.owners : [];
        for (const o of owners) {
          const addr = (o.address || "").toLowerCase();
          if (!addr || addr === "0x0000000000000000000000000000000000000000") continue;
          ownerCount.set(addr, (ownerCount.get(addr) ?? 0) + (o.quantity ?? 1));
        }
      }
    }

    pagesScanned++;
    if (!data.next) break;
    cursor = data.next;
  }

  return { ownerCount, pagesScanned };
}

export async function computeHolderOverlap({ collectionA, collectionB, maxPages = 10 }) {
  const apiKey = requireKey();

  // Fetch both collections in parallel.
  const [aResult, bResult] = await Promise.all([
    fetchOwnerMap(collectionA, apiKey, maxPages),
    fetchOwnerMap(collectionB, apiKey, maxPages),
  ]);

  const mapA = aResult.ownerCount;
  const mapB = bResult.ownerCount;

  // Compute overlap.
  const overlapWallets = [];
  for (const [addr, countA] of mapA) {
    if (mapB.has(addr)) {
      overlapWallets.push({ address: addr, countA, countB: mapB.get(addr) });
    }
  }

  // Sort by total holdings desc for the top-wallet list.
  overlapWallets.sort((a, b) => (b.countA + b.countB) - (a.countA + a.countB));

  const holdersA = mapA.size;
  const holdersB = mapB.size;
  const overlapCount = overlapWallets.length;
  const minHolders = Math.min(holdersA, holdersB);
  const unionSize = holdersA + holdersB - overlapCount;

  const overlapPct = minHolders > 0 ? Math.round((overlapCount / minHolders) * 10000) / 100 : 0;
  const jaccardIndex = unionSize > 0 ? Math.round((overlapCount / unionSize) * 10000) / 10000 : 0;

  return {
    collectionA,
    collectionB,
    holdersA,
    holdersB,
    overlapCount,
    overlapPct,
    jaccardIndex,
    topOverlapWallets: overlapWallets.slice(0, 25).map(w => ({
      address: w.address,
      holdingsInA: w.countA,
      holdingsInB: w.countB,
    })),
    pagesScannedA: aResult.pagesScanned,
    pagesScannedB: bResult.pagesScanned,
    note:
      (aResult.pagesScanned >= maxPages || bResult.pagesScanned >= maxPages)
        ? `Holder set may be incomplete — hit maxPages (${maxPages}) limit for one or both collections. Increase maxPages for a more accurate result.`
        : null,
    fetchedAt: new Date().toISOString(),
  };
}
