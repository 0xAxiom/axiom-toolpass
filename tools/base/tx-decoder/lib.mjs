/**
 * tx-decoder — pure library.
 *
 * Fetches and decodes a Base transaction via Blockscout v2 API.
 * Returns a normalized object with decoded call, token transfers, value flow.
 * No auth, no req/res — pure data.
 */

const BASE_BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const CACHE_TTL = 60_000; // 1 min
const FETCH_TIMEOUT = 15_000;
const WEI = 1_000_000_000_000_000_000n;
const GWEI = 1_000_000_000n;

const cache = new Map();

async function bsFetch(path) {
  const url = `${BASE_BLOCKSCOUT}${path}`;
  const res = await fetch(url, {
    headers: { "Accept": "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!res.ok) {
    if (res.status === 404) return null;
    throw new Error(`Blockscout ${res.status}: ${path}`);
  }
  return res.json();
}

function formatWei(weiStr) {
  if (!weiStr || weiStr === "0") return "0";
  try {
    const wei = BigInt(weiStr);
    const eth = Number(wei * 10000n / WEI) / 10000;
    return eth.toString();
  } catch { return weiStr; }
}

function formatGwei(weiStr) {
  if (!weiStr) return null;
  try {
    const wei = BigInt(weiStr);
    const gwei = Number(wei * 1000n / GWEI) / 1000;
    return gwei;
  } catch { return null; }
}

function normalizeTransfer(t) {
  return {
    type:     t.type || "transfer",
    from:     t.from?.hash?.toLowerCase() ?? null,
    to:       t.to?.hash?.toLowerCase() ?? null,
    token:    t.token?.address?.toLowerCase() ?? null,
    symbol:   t.token?.symbol ?? null,
    decimals: t.token?.decimals != null ? Number(t.token.decimals) : null,
    amount:   t.total?.value ?? null,
  };
}

function buildSummary(tx, transfers) {
  const status = tx.status === "ok" ? "succeeded" : "reverted";
  const toName = tx.to?.name || tx.to?.hash?.slice(0, 10) || "unknown";
  const isContract = tx.to?.is_contract ?? false;

  if (tx.decoded_input?.method_call) {
    const method = tx.decoded_input.method_call.split("(")[0];
    if (transfers.length > 0) {
      const t = transfers[0];
      return `${status}: called ${method}() on ${toName} — moved ${t.amount} ${t.symbol ?? "tokens"}`;
    }
    return `${status}: called ${method}() on ${toName}`;
  }

  const ethVal = formatWei(tx.value);
  if (parseFloat(ethVal) > 0) {
    return `${status}: sent ${ethVal} ETH to ${toName}`;
  }

  if (!isContract && transfers.length === 0) {
    return `${status}: ETH transfer to ${toName}`;
  }

  return `${status}: transaction to ${toName}`;
}

export async function decodeTx(hash) {
  const key = hash.toLowerCase();
  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  // Fetch tx + token transfers in parallel
  const [tx, xferPage] = await Promise.all([
    bsFetch(`/transactions/${hash}`),
    bsFetch(`/transactions/${hash}/token-transfers`).catch(() => null),
  ]);

  if (!tx) return null;

  const transfers = (xferPage?.items ?? tx.token_transfers ?? []).map(normalizeTransfer);

  const decodedInput = tx.decoded_input
    ? {
        methodCall: tx.decoded_input.method_call,
        methodId:   tx.decoded_input.method_id,
        parameters: (tx.decoded_input.parameters ?? []).map(p => ({
          name:  p.name,
          type:  p.type,
          value: typeof p.value === "object" ? JSON.stringify(p.value) : String(p.value),
        })),
      }
    : null;

  const result = {
    txHash:     tx.hash,
    status:     tx.status === "ok" ? "success" : (tx.status ?? "unknown"),
    block:      tx.block ?? null,
    timestamp:  tx.timestamp ?? null,
    from:       tx.from?.hash?.toLowerCase() ?? null,
    to:         tx.to?.hash?.toLowerCase() ?? null,
    isContract: tx.to?.is_contract ?? false,
    toLabel:    tx.to?.name ?? null,
    valueEth:   formatWei(tx.value),
    feeEth:     formatWei(tx.fee?.value),
    gasPriceGwei: formatGwei(tx.gas_price),
    gasUsed:    tx.gas_used ?? null,
    gasLimit:   tx.gas_limit ?? null,
    txType:     tx.type ?? null,
    txTypes:    tx.tx_types ?? [],
    decodedInput,
    tokenTransfers: transfers,
    summary:    buildSummary(tx, transfers),
    chain:      "base",
    fetchedAt:  new Date().toISOString(),
  };

  cache.set(key, { data: result, ts: Date.now() });
  return result;
}
