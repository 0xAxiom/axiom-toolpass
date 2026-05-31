/**
 * wallet-risk-score — pure library.
 *
 * Analyzes a Base wallet via Blockscout + RPC and produces a 0-100 risk
 * score with flags and positives. Pure ctx → result: no req/res, no auth.
 *
 * The route wrapper calls analyzeWallet(address).
 */

const BASE_RPC   = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const BLOCKSCOUT = "https://base.blockscout.com/api/v2";

async function rpcCall(method, params) {
  const r = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  return j.result;
}

async function fetchAddressInfo(address) {
  const r = await fetch(`${BLOCKSCOUT}/addresses/${address}`, {
    headers: { accept: "application/json" },
  });
  if (!r.ok) return null;
  return r.json();
}

async function fetchTxCount(address) {
  const r = await fetch(
    `${BLOCKSCOUT}/addresses/${address}/counters`,
    { headers: { accept: "application/json" } },
  );
  if (!r.ok) return null;
  return r.json();
}

function scoreWallet(info, counters, balance) {
  let score = 50; // neutral start
  const flags = [];
  const positives = [];

  // Balance check
  const ethBal = balance ? Number(BigInt(balance)) / 1e18 : 0;
  if (ethBal > 1) { score += 10; positives.push("holds >1 ETH"); }
  else if (ethBal < 0.001) { score -= 10; flags.push("near-zero ETH balance"); }

  // Transaction count
  const txCount = counters?.transactions_count ? parseInt(counters.transactions_count) : 0;
  if (txCount > 500) { score += 15; positives.push(`${txCount} transactions (active)`); }
  else if (txCount > 100) { score += 10; positives.push(`${txCount} transactions`); }
  else if (txCount > 10) { score += 5; }
  else { score -= 15; flags.push(`only ${txCount} transactions (low activity)`); }

  // Token transfers count
  const tokenTxCount = counters?.token_transfers_count ? parseInt(counters.token_transfers_count) : 0;
  if (tokenTxCount > 100) { score += 5; positives.push("diverse token activity"); }
  else if (tokenTxCount === 0) { score -= 5; flags.push("no token transfers"); }

  // Contract interactions
  if (info?.is_contract) { score -= 20; flags.push("address is a contract, not EOA"); }

  // Has ENS or name
  if (info?.ens_domain_name) { score += 10; positives.push(`ENS: ${info.ens_domain_name}`); }
  if (info?.name) { score += 5; positives.push(`labeled: ${info.name}`); }

  // Verified/known labels
  if (info?.is_verified) { score += 10; positives.push("verified on Blockscout"); }

  // Clamp
  score = Math.max(0, Math.min(100, score));

  let riskLevel;
  if (score >= 75) riskLevel = "low";
  else if (score >= 50) riskLevel = "medium";
  else if (score >= 25) riskLevel = "high";
  else riskLevel = "critical";

  return { score, riskLevel, flags, positives };
}

export async function analyzeWallet(address) {
  let info, counters, balance;
  try {
    [info, counters, balance] = await Promise.all([
      fetchAddressInfo(address),
      fetchTxCount(address),
      rpcCall("eth_getBalance", [address, "latest"]),
    ]);
  } catch (err) {
    const e = new Error(`upstream fetch failed: ${err.message}`);
    e.httpStatus = 502;
    e.code = "upstream_failed";
    throw e;
  }

  const result = scoreWallet(info, counters, balance);

  return {
    address,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    riskScore: result.score,
    riskLevel: result.riskLevel,
    flags: result.flags,
    positives: result.positives,
    details: {
      ethBalance: balance ? (Number(BigInt(balance)) / 1e18).toFixed(6) : "0",
      transactionCount: counters?.transactions_count || "0",
      tokenTransferCount: counters?.token_transfers_count || "0",
      isContract: info?.is_contract || false,
      ens: info?.ens_domain_name || null,
      label: info?.name || null,
    },
  };
}
