/**
 * nft-holder-overlap — pure API logic. Called by route.mjs handler.
 *
 * Resolves OpenSea collection slugs → contract addresses, then uses
 * Blockscout token-holders API to build holder sets and compute overlap.
 *
 * Data sources:
 *   - OpenSea v2 /collection/{slug} → contract address + chain
 *   - Blockscout /tokens/{address}/holders → holder enumeration
 */

const OS_BASE = "https://api.opensea.io/api/v2";

const BLOCKSCOUT = {
  ethereum: "https://eth.blockscout.com/api/v2",
  base: "https://base.blockscout.com/api/v2",
};

function requireKey() {
  const k = process.env.OPENSEA_API_KEY;
  if (!k) throw new Error("OPENSEA_API_KEY env var not set");
  return k;
}

async function osGet(path, apiKey) {
  const url = `${OS_BASE}${path}`;
  const res = await fetch(url, {
    headers: { "x-api-key": apiKey, accept: "application/json" },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OpenSea ${res.status} on ${path}: ${body.slice(0, 160)}`);
  }
  return res.json();
}

async function resolveCollection(slug, apiKey) {
  const data = await osGet(`/collections/${encodeURIComponent(slug)}`, apiKey);
  const contracts = data.contracts || [];
  if (contracts.length === 0) throw new Error(`No contracts found for collection ${slug}`);
  const c = contracts[0];
  const chain = (c.chain || "ethereum").toLowerCase();
  return { address: c.address, chain, name: data.name || slug };
}

async function fetchHolders(contractAddress, chain, maxPages) {
  const base = BLOCKSCOUT[chain] || BLOCKSCOUT.ethereum;
  const holders = new Map();
  let nextParams = null;
  let pagesScanned = 0;

  for (let page = 0; page < maxPages; page++) {
    const qs = nextParams || "";
    const url = `${base}/tokens/${contractAddress}/holders${qs ? "?" + qs : ""}`;
    let res;
    try {
      res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(25_000) });
    } catch (e) {
      if (e.name === "TimeoutError" || e.name === "AbortError") break;
      throw e;
    }
    if (!res.ok) {
      if (page === 0) throw new Error(`Blockscout ${res.status} for ${contractAddress} on ${chain}`);
      break;
    }
    const data = await res.json();
    const items = data.items || [];
    for (const item of items) {
      const addr = (item.address?.hash || "").toLowerCase();
      if (!addr || addr === "0x0000000000000000000000000000000000000000") continue;
      const qty = parseInt(item.value || "1", 10);
      holders.set(addr, (holders.get(addr) ?? 0) + (isNaN(qty) ? 1 : qty));
    }
    pagesScanned++;
    if (!data.next_page_params) break;
    const np = data.next_page_params;
    nextParams = Object.entries(np).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  }

  return { holders, pagesScanned };
}

export async function computeHolderOverlap({ collectionA, collectionB, maxPages = 10 }) {
  const apiKey = requireKey();

  const [infoA, infoB] = await Promise.all([
    resolveCollection(collectionA, apiKey),
    resolveCollection(collectionB, apiKey),
  ]);

  const [aResult, bResult] = await Promise.all([
    fetchHolders(infoA.address, infoA.chain, maxPages),
    fetchHolders(infoB.address, infoB.chain, maxPages),
  ]);

  const mapA = aResult.holders;
  const mapB = bResult.holders;

  const overlapWallets = [];
  for (const [addr, countA] of mapA) {
    if (mapB.has(addr)) {
      overlapWallets.push({ address: addr, countA, countB: mapB.get(addr) });
    }
  }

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
        ? `Holder set may be incomplete — hit maxPages (${maxPages}) limit. Increase maxPages for more accurate results.`
        : null,
    fetchedAt: new Date().toISOString(),
  };
}
