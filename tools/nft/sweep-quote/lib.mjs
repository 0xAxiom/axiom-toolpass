/**
 * sweep-quote — pure library.
 *
 * Quotes a real NFT sweep cost from OpenSea best-listings: walks the listing
 * curve, deduplicates by token ID, and computes how many NFTs fit in a given
 * ETH budget with avg / floor / ceiling / slippage. No req/res.
 */

const OPENSEA_KEY = process.env.OPENSEA_API_KEY || "";
const SEAPORT_ERC721 = 2;
const SEAPORT_NATIVE = 0;
const SEAPORT_ERC20 = 1;
const ETH_NATIVE = "0x0000000000000000000000000000000000000000";
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";

function osHeaders() {
  const h = { accept: "application/json" };
  if (OPENSEA_KEY) h["x-api-key"] = OPENSEA_KEY;
  return h;
}

function weiToEth(wei) {
  return Number(BigInt(wei)) / 1e18;
}

function priceListing(listing) {
  const params = listing?.protocol_data?.parameters;
  if (!params) return null;
  const offer = params.offer?.[0];
  if (!offer || Number(offer.itemType) !== SEAPORT_ERC721) return null;
  const tokenId = offer.identifierOrCriteria;
  const contract = (offer.token || "").toLowerCase();

  const considerations = params.consideration || [];
  let totalWei = 0n;
  for (const c of considerations) {
    const itemType = Number(c.itemType);
    const token = (c.token || "").toLowerCase();
    if (itemType === SEAPORT_NATIVE && token === ETH_NATIVE) {
      totalWei += BigInt(c.startAmount);
    } else if (itemType === SEAPORT_ERC20 && token === WETH) {
      totalWei += BigInt(c.startAmount);
    } else {
      return null;
    }
  }
  if (totalWei === 0n) return null;
  return { tokenId, contract, totalWei };
}

async function fetchPage(slug, cursor) {
  const url = new URL(
    `https://api.opensea.io/api/v2/listings/collection/${encodeURIComponent(slug)}/best`,
  );
  url.searchParams.set("limit", "50");
  if (cursor) url.searchParams.set("next", cursor);
  let res;
  try {
    res = await fetch(url, { headers: osHeaders(), signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    if (e.name === "TimeoutError" || e.name === "AbortError") {
      const err = new Error(`OpenSea request timed out for collection "${slug}"`);
      err.httpStatus = 504;
      err.code = "upstream_timeout";
      throw err;
    }
    throw e;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const err = new Error(`OpenSea ${res.status}: ${body.slice(0, 200)}`);
    err.httpStatus = 502;
    err.code = "upstream_failed";
    throw err;
  }
  return res.json();
}

export async function quoteSweep(collection, budgetEth, maxPages) {
  const budgetWei = BigInt(Math.round(budgetEth * 1e18));
  const cheapest = new Map();
  let cursor = "";
  let pages = 0;
  let listingsSeen = 0;

  while (pages < maxPages) {
    const page = await fetchPage(collection, cursor);
    pages++;
    const listings = page.listings || [];
    listingsSeen += listings.length;
    for (const l of listings) {
      const priced = priceListing(l);
      if (!priced) continue;
      const existing = cheapest.get(priced.tokenId);
      if (!existing || priced.totalWei < existing.totalWei) {
        cheapest.set(priced.tokenId, { totalWei: priced.totalWei, contract: priced.contract });
      }
    }
    cursor = page.next || "";
    if (!cursor) break;

    const sortedSoFar = [...cheapest.values()].sort((a, b) => (a.totalWei < b.totalWei ? -1 : 1));
    let runningWei = 0n;
    for (const item of sortedSoFar) {
      if (runningWei + item.totalWei > budgetWei) {
        if (item.totalWei > budgetWei * 3n) cursor = "";
        break;
      }
      runningWei += item.totalWei;
    }
    if (!cursor) break;
  }

  const sorted = [...cheapest.entries()]
    .map(([tokenId, v]) => ({ tokenId, totalWei: v.totalWei, contract: v.contract }))
    .sort((a, b) => (a.totalWei < b.totalWei ? -1 : 1));

  const swept = [];
  let totalWei = 0n;
  for (const item of sorted) {
    if (totalWei + item.totalWei > budgetWei) break;
    swept.push(item);
    totalWei += item.totalWei;
  }

  const floor = sorted[0]?.totalWei ?? 0n;
  const ceiling = swept[swept.length - 1]?.totalWei ?? 0n;
  return {
    slug: collection,
    budgetEth,
    sweptCount: swept.length,
    totalEth: weiToEth(totalWei),
    avgEth: swept.length ? weiToEth(totalWei) / swept.length : 0,
    floorEth: floor ? weiToEth(floor) : 0,
    ceilingEth: ceiling ? weiToEth(ceiling) : 0,
    slippagePct: floor && ceiling ? (weiToEth(ceiling) / weiToEth(floor) - 1) * 100 : 0,
    budgetUsedPct: budgetEth > 0 ? (weiToEth(totalWei) / budgetEth) * 100 : 0,
    tokenIds: swept.map((s) => s.tokenId),
    contract: swept[0]?.contract || null,
    pagesScanned: pages,
    listingsSeen,
    uniqueTokens: cheapest.size,
    fetchedAt: new Date().toISOString(),
  };
}
