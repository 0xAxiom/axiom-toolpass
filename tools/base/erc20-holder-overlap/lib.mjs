const BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const PAGE_TIMEOUT_MS = 25_000;

async function fetchHolders(tokenAddress, maxPages = 5) {
  const holders = new Map();
  let next = null;
  let pagesWalked = 0;
  let timedOut = false;

  for (let page = 0; page < maxPages; page++) {
    const addr = tokenAddress.toLowerCase();
    const url = next
      ? `${BLOCKSCOUT}${next}`
      : `${BLOCKSCOUT}/tokens/${addr}/holders`;
    let r;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    } catch (e) {
      if (e.name === "TimeoutError" || e.name === "AbortError") {
        timedOut = true;
        break;
      }
      throw e;
    }
    if (!r.ok) {
      if (page === 0) throw Object.assign(
        new Error(`Blockscout returned ${r.status} for token ${tokenAddress}. Verify the address is a valid ERC-20 on Base.`),
        { httpStatus: r.status === 422 ? 400 : 502 }
      );
      break;
    }
    const data = await r.json();
    pagesWalked++;

    for (const item of data.items || []) {
      const a = (item.address?.hash || item.address || "").toLowerCase();
      if (!a) continue;
      const balance = BigInt(item.value || "0");
      holders.set(a, balance);
    }

    next = data.next_page_params
      ? `/tokens/${tokenAddress}/holders?${new URLSearchParams(data.next_page_params)}`
      : null;
    if (!next) break;
  }

  return { holders, pagesWalked, hitLimit: next !== null, timedOut };
}

export async function computeErc20Overlap({ tokenA, tokenB, minBalanceA, minBalanceB, maxPages = 5 }) {
  const minA = BigInt(minBalanceA || "0");
  const minB = BigInt(minBalanceB || "0");

  const [resultA, resultB] = await Promise.all([
    fetchHolders(tokenA, maxPages),
    fetchHolders(tokenB, maxPages),
  ]);

  const filteredA = new Map();
  for (const [addr, bal] of resultA.holders) {
    if (bal >= minA) filteredA.set(addr, bal);
  }

  const filteredB = new Map();
  for (const [addr, bal] of resultB.holders) {
    if (bal >= minB) filteredB.set(addr, bal);
  }

  const overlap = [];
  for (const [addr, balA] of filteredA) {
    if (filteredB.has(addr)) {
      overlap.push({ address: addr, balanceA: balA.toString(), balanceB: filteredB.get(addr).toString() });
    }
  }

  overlap.sort((a, b) => {
    const totalA = BigInt(a.balanceA) + BigInt(a.balanceB);
    const totalB = BigInt(b.balanceA) + BigInt(b.balanceB);
    return totalB > totalA ? 1 : totalB < totalA ? -1 : 0;
  });

  const holdersA = filteredA.size;
  const holdersB = filteredB.size;
  const overlapCount = overlap.length;
  const smaller = Math.min(holdersA, holdersB);
  const union = new Set([...filteredA.keys(), ...filteredB.keys()]).size;

  return {
    tokenA: tokenA.toLowerCase(),
    tokenB: tokenB.toLowerCase(),
    holdersA,
    holdersB,
    minBalanceA: minA.toString(),
    minBalanceB: minB.toString(),
    overlapCount,
    overlapPct: smaller > 0 ? Math.round((overlapCount / smaller) * 10000) / 100 : 0,
    jaccardIndex: union > 0 ? Math.round((overlapCount / union) * 10000) / 10000 : 0,
    topOverlapWallets: overlap.slice(0, 25),
    pagesScannedA: resultA.pagesWalked,
    pagesScannedB: resultB.pagesWalked,
    note: (resultA.timedOut || resultB.timedOut)
      ? "Blockscout timed out on one or both tokens — large holder sets may not be fully enumerable. Results are partial."
      : (resultA.hitLimit || resultB.hitLimit)
        ? "maxPages limit reached — results may be incomplete. Increase maxPages for fuller coverage."
        : null,
    fetchedAt: new Date().toISOString(),
  };
}
