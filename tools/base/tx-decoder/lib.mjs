/**
 * tx-decoder — pure library.
 *
 * Fetches and decodes a Base transaction via Blockscout v2 API.
 * Returns a normalized object with decoded call, token transfers, value flow.
 * No auth, no req/res — pure data.
 */

const BASE_BLOCKSCOUT = "https://base.blockscout.com/api/v2";
const BASE_RPC_URLS = [
  process.env.BASE_RPC_URL,
  "https://mainnet.base.org",
  "https://base.publicnode.com",
  "https://base.llamarpc.com",
].filter(Boolean);
const CACHE_TTL = 60_000; // 1 min
const FETCH_TIMEOUT = 15_000;
const WEI = 1_000_000_000_000_000_000n;
const GWEI = 1_000_000_000n;
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const cache = new Map();

async function bsFetch(path) {
  const url = `${BASE_BLOCKSCOUT}${path}`;
  const res = await fetch(url, {
    headers: { "Accept": "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
  });
  if (!res.ok) {
    if (res.status === 404) return null;
    const err = new Error(`Blockscout ${res.status}: ${path}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function rpcCall(method, params) {
  let lastErr;
  for (const url of BASE_RPC_URLS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const body = await res.json();
      if (body.error) throw new Error(body.error.message || `RPC error ${body.error.code}`);
      return body.result ?? null;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error("Base RPC unavailable");
}

function hexToBigInt(hex) {
  if (!hex || hex === "0x") return 0n;
  return BigInt(hex);
}

function hexToNumber(hex) {
  if (!hex) return null;
  return Number(hexToBigInt(hex));
}

function topicAddress(topic) {
  if (!topic || topic.length !== 66) return null;
  return `0x${topic.slice(-40)}`.toLowerCase();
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

function buildRpcSummary(status, to, valueEth, tokenTransfers, methodId) {
  const verb = status === "success" ? "succeeded" : status === "reverted" ? "reverted" : "completed";
  const target = to?.slice(0, 10) || "contract creation";
  if (tokenTransfers.length > 0) {
    return `${verb}: transaction to ${target} emitted ${tokenTransfers.length} token transfer event(s)`;
  }
  if (parseFloat(valueEth) > 0) {
    return `${verb}: sent ${valueEth} ETH to ${target}`;
  }
  if (methodId) {
    return `${verb}: called method ${methodId} on ${target}`;
  }
  return `${verb}: transaction to ${target}`;
}

async function decodeTxViaRpc(hash) {
  const tx = await rpcCall("eth_getTransactionByHash", [hash]);
  if (!tx) return null;

  const receipt = await rpcCall("eth_getTransactionReceipt", [hash]).catch(() => null);
  const blockNumber = receipt?.blockNumber || tx.blockNumber;
  const block = blockNumber ? await rpcCall("eth_getBlockByNumber", [blockNumber, false]).catch(() => null) : null;
  const gasUsed = receipt?.gasUsed ?? null;
  const effectiveGasPrice = receipt?.effectiveGasPrice || tx.gasPrice || null;
  const feeWei = gasUsed && effectiveGasPrice ? (hexToBigInt(gasUsed) * hexToBigInt(effectiveGasPrice)).toString() : "0";
  const methodId = tx.input && tx.input !== "0x" && tx.input.length >= 10 ? tx.input.slice(0, 10) : null;
  const tokenTransfers = (receipt?.logs || [])
    .filter(log => log.topics?.[0]?.toLowerCase() === TRANSFER_TOPIC && log.topics.length >= 3)
    .map(log => ({
      type: "transfer",
      from: topicAddress(log.topics[1]),
      to: topicAddress(log.topics[2]),
      token: log.address?.toLowerCase() ?? null,
      symbol: null,
      decimals: null,
      amount: hexToBigInt(log.data).toString(),
    }));
  const status = receipt?.status === "0x0" ? "reverted" : receipt?.status === "0x1" ? "success" : "unknown";
  const valueEth = formatWei(hexToBigInt(tx.value).toString());

  return {
    txHash: tx.hash,
    status,
    block: hexToNumber(blockNumber),
    timestamp: block?.timestamp ? new Date(hexToNumber(block.timestamp) * 1000).toISOString() : null,
    from: tx.from?.toLowerCase() ?? null,
    to: tx.to?.toLowerCase() ?? null,
    isContract: methodId != null,
    toLabel: null,
    valueEth,
    feeEth: formatWei(feeWei),
    gasPriceGwei: formatGwei(effectiveGasPrice ? hexToBigInt(effectiveGasPrice).toString() : null),
    gasUsed: gasUsed ? hexToBigInt(gasUsed).toString() : null,
    gasLimit: tx.gas ? hexToBigInt(tx.gas).toString() : null,
    txType: hexToNumber(tx.type),
    txTypes: [],
    decodedInput: methodId ? { methodCall: `${methodId}(...)`, methodId, parameters: [] } : null,
    tokenTransfers,
    summary: buildRpcSummary(status, tx.to?.toLowerCase() ?? null, valueEth, tokenTransfers, methodId),
    chain: "base",
    fetchedAt: new Date().toISOString(),
    source: "base-rpc-fallback",
  };
}

export async function decodeTx(hash) {
  const key = hash.toLowerCase();
  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL) return cached.data;

  // Fetch tx + token transfers in parallel. Blockscout's per-transaction v2
  // route occasionally returns 500 while Base RPC remains healthy; keep the
  // free consumer path alive with a reduced but schema-compatible RPC decode.
  let tx, xferPage;
  try {
    [tx, xferPage] = await Promise.all([
      bsFetch(`/transactions/${hash}`),
      bsFetch(`/transactions/${hash}/token-transfers`).catch(() => null),
    ]);
  } catch (err) {
    // Blockscout sometimes rate-limits/denies transaction detail requests (403)
    // while Base RPC remains healthy. This free first-use endpoint should degrade
    // to the RPC decoder for any transient/non-not-found Blockscout failure.
    if (err?.status !== 404) {
      const fallback = await decodeTxViaRpc(hash);
      if (fallback) {
        cache.set(key, { data: fallback, ts: Date.now() });
        return fallback;
      }
    }
    throw err;
  }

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
