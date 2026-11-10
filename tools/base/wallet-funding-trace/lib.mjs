/**
 * Read-only Base wallet funding trace backed by Blockscout.
 * Returns recent inbound native transfers and the earliest observed funder in the fetched window.
 */

const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

const normalize = value => String(value || "").trim().toLowerCase();
const hashOf = value => value?.hash || null;

async function fetchJSON(url) {
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    const error = new Error(`Blockscout request failed with HTTP ${response.status}`);
    error.httpStatus = response.status >= 500 ? 502 : response.status;
    error.code = "blockscout_http_error";
    throw error;
  }
  return response.json();
}

function safeBigInt(value) {
  try { return BigInt(value || "0"); } catch { return 0n; }
}

export async function getWalletFundingTrace(address, { limit = 50 } = {}) {
  const wallet = normalize(address);
  const cappedLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const transactionsUrl = `${BLOCKSCOUT}/addresses/${wallet}/transactions`;
  let payload;
  try {
    payload = await fetchJSON(transactionsUrl);
  } catch (error) {
    const wrapped = new Error(`upstream fetch failed: ${error.message}`);
    wrapped.httpStatus = error.httpStatus || 502;
    wrapped.code = error.code || "upstream_failed";
    throw wrapped;
  }

  const items = Array.isArray(payload?.items) ? payload.items.slice(0, cappedLimit) : [];
  const inbound = items
    .filter(tx => normalize(hashOf(tx.to)) === wallet && safeBigInt(tx.value) > 0n)
    .map(tx => ({
      hash: tx.hash,
      timestamp: tx.timestamp || null,
      blockNumber: tx.block_number ?? null,
      from: normalize(hashOf(tx.from)),
      fromName: tx.from?.name || tx.from?.ens_domain_name || null,
      valueWei: String(tx.value || "0"),
      method: tx.method || (tx.raw_input && tx.raw_input !== "0x" ? "contract_call" : "native_transfer"),
      transactionTypes: Array.isArray(tx.transaction_types) ? tx.transaction_types : [],
      blockscoutUrl: `https://base.blockscout.com/tx/${tx.hash}`,
    }));

  const funders = new Map();
  for (const transfer of inbound) {
    const current = funders.get(transfer.from) || { address: transfer.from, name: transfer.fromName, transferCount: 0, totalValueWei: 0n };
    current.name ||= transfer.fromName;
    current.transferCount += 1;
    current.totalValueWei += safeBigInt(transfer.valueWei);
    funders.set(transfer.from, current);
  }
  const topFunders = [...funders.values()]
    .sort((a, b) => b.totalValueWei > a.totalValueWei ? 1 : b.totalValueWei < a.totalValueWei ? -1 : a.address.localeCompare(b.address))
    .slice(0, 10)
    .map(funder => ({ ...funder, totalValueWei: funder.totalValueWei.toString() }));

  const earliest = [...inbound].sort((a, b) => String(a.timestamp || "").localeCompare(String(b.timestamp || "")))[0] || null;
  return {
    address: wallet,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    requestedLimit: cappedLimit,
    scannedTransactions: items.length,
    inboundTransferCount: inbound.length,
    totalInboundValueWei: inbound.reduce((sum, item) => sum + safeBigInt(item.valueWei), 0n).toString(),
    earliestObservedFunder: earliest ? { address: earliest.from, name: earliest.fromName, timestamp: earliest.timestamp, transactionHash: earliest.hash, blockscoutUrl: earliest.blockscoutUrl } : null,
    topFunders,
    recentInboundTransfers: inbound.slice(0, 20),
    evidence: [transactionsUrl, `https://base.blockscout.com/address/${wallet}`],
  };
}
