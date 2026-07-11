/**
 * wallet-action-ledger — pure library.
 *
 * Builds a compact recent-action receipt for a Base wallet using Blockscout.
 * No API key required. The route wrapper handles caching, payment, and gating.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

function addrHash(value) {
  return value?.hash || null;
}

function addrName(value) {
  return value?.name || value?.ens_domain_name || null;
}

function normalizeAddress(address) {
  return String(address || "").trim().toLowerCase();
}

async function fetchJSON(url) {
  const r = await fetch(url, { headers: { accept: "application/json" } });
  if (!r.ok) {
    const e = new Error(`Blockscout request failed with HTTP ${r.status}`);
    e.httpStatus = r.status >= 500 ? 502 : r.status;
    e.code = "blockscout_http_error";
    throw e;
  }
  return r.json();
}

function methodName(tx) {
  return tx.method || tx.decoded_input?.method_call || (tx.raw_input && tx.raw_input !== "0x" ? "contract_call" : "native_transfer");
}

function directionFor(tx, address) {
  const from = normalizeAddress(addrHash(tx.from));
  const to = normalizeAddress(addrHash(tx.to));
  if (from === address && to === address) return "self";
  if (from === address) return "out";
  if (to === address) return "in";
  return "related";
}

function safeBigInt(value) {
  try {
    return BigInt(value || "0");
  } catch {
    return 0n;
  }
}

function uniqueNonNull(values) {
  return [...new Set(values.filter(Boolean))];
}

function summarizeCounterparties(actions, address) {
  const counts = new Map();
  for (const action of actions) {
    const other = action.direction === "out" ? action.to : action.direction === "in" ? action.from : action.to || action.from;
    const normalized = normalizeAddress(other);
    if (!normalized || normalized === address) continue;
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([address, count]) => ({ address, count }));
}

export async function getWalletActionLedger(address, { limit = 25 } = {}) {
  const normalized = normalizeAddress(address);
  const cappedLimit = Math.max(1, Math.min(50, Number(limit) || 25));
  const txUrl = `${BLOCKSCOUT}/addresses/${normalized}/transactions`;

  let data;
  try {
    data = await fetchJSON(txUrl);
  } catch (err) {
    const e = new Error(`upstream fetch failed: ${err.message}`);
    e.httpStatus = err.httpStatus || 502;
    e.code = err.code || "upstream_failed";
    throw e;
  }

  const items = Array.isArray(data?.items) ? data.items.slice(0, cappedLimit) : [];
  const actions = items.map(tx => {
    const from = addrHash(tx.from);
    const to = addrHash(tx.to);
    const direction = directionFor(tx, normalized);
    const txTypes = Array.isArray(tx.transaction_types) ? tx.transaction_types : [];
    return {
      hash: tx.hash,
      timestamp: tx.timestamp,
      blockNumber: tx.block_number ?? null,
      status: tx.status || tx.result || null,
      method: methodName(tx),
      direction,
      from,
      to,
      toName: addrName(tx.to),
      valueWei: String(tx.value ?? "0"),
      feeWei: String(tx.fee?.value ?? "0"),
      gasUsed: tx.gas_used != null ? String(tx.gas_used) : null,
      transactionTypes: txTypes,
      blockscoutUrl: `https://base.blockscout.com/tx/${tx.hash}`,
    };
  });

  const byDirection = { in: 0, out: 0, self: 0, related: 0 };
  for (const action of actions) byDirection[action.direction] = (byDirection[action.direction] || 0) + 1;

  const methods = new Map();
  for (const action of actions) methods.set(action.method, (methods.get(action.method) || 0) + 1);
  const topMethods = [...methods.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 10)
    .map(([method, count]) => ({ method, count }));

  const failedCount = actions.filter(a => a.status && !["ok", "success"].includes(String(a.status).toLowerCase())).length;
  const contractCallCount = actions.filter(a => a.transactionTypes.includes("contract_call") || a.method !== "native_transfer").length;
  const tokenTransferTxCount = actions.filter(a => a.transactionTypes.includes("token_transfer")).length;
  const nativeValueWeiTotal = actions.reduce((sum, a) => sum + safeBigInt(a.valueWei), 0n).toString();
  const feeWeiTotal = actions.reduce((sum, a) => sum + safeBigInt(a.feeWei), 0n).toString();
  const uniqueContractsTouched = uniqueNonNull(actions.filter(a => a.transactionTypes.includes("contract_call")).map(a => normalizeAddress(a.to))).length;

  return {
    address: normalized,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    requestedLimit: cappedLimit,
    returnedCount: actions.length,
    blockscoutUrl: `https://base.blockscout.com/address/${normalized}`,
    summary: {
      byDirection,
      failedCount,
      contractCallCount,
      tokenTransferTxCount,
      uniqueContractsTouched,
      nativeValueWeiTotal,
      feeWeiTotal,
      topMethods,
      topCounterparties: summarizeCounterparties(actions, normalized),
    },
    latestActions: actions,
    evidence: [txUrl, `https://base.blockscout.com/address/${normalized}`],
  };
}
