/**
 * approval-exposure — how much of a wallet's balance a given set of spenders
 * can currently take, read live from the chain.
 *
 * Deliberately takes the spender list from the caller. Enumerating every
 * historical approval needs an indexer we do not have, and a tool that
 * silently returns a PARTIAL approval list would be worse than none: an agent
 * would read "no approvals" as safe. So this answers a question it can answer
 * completely and says so.
 */
import {
  ethCall, rpc, rpcOrigin, normalizeAddress, decodeAbiString, formatUnits,
  padAddressArg, SELECTORS,
} from "../_shared-rpc.mjs";

const ALLOWANCE = "0xdd62ed3e";   // allowance(address,address)
const IS_APPROVED_FOR_ALL = "0xe985e9c5";   // isApprovedForAll(address,address)
const INFINITE_THRESHOLD = (1n << 255n);
const MAX_SPENDERS = 10;

export async function getApprovalExposure({ owner, token, spenders }) {
  const holder = normalizeAddress(owner, "owner");
  const asset = normalizeAddress(token, "token");
  const list = (Array.isArray(spenders) ? spenders : String(spenders ?? "").split(","))
    .map(s => String(s).trim()).filter(Boolean);
  if (list.length === 0) {
    const e = new Error("at least one spender address is required");
    e.httpStatus = 400; e.code = "bad_input"; throw e;
  }
  if (list.length > MAX_SPENDERS) {
    const e = new Error(`at most ${MAX_SPENDERS} spenders per call`);
    e.httpStatus = 400; e.code = "too_many_spenders"; throw e;
  }

  const [symbol, decimalsRaw, balanceRaw] = await Promise.all([
    ethCall(asset, SELECTORS.symbol).then(r => decodeAbiString(r.result)).catch(() => null),
    ethCall(asset, SELECTORS.decimals).then(r => parseInt(r.result, 16)).catch(() => null),
    ethCall(asset, SELECTORS.balanceOf + padAddressArg(holder)).then(r => BigInt(r.result)).catch(() => null),
  ]);
  const decimals = Number.isFinite(decimalsRaw) ? decimalsRaw : null;

  let rpcSeen = null;
  const approvals = await Promise.all(list.map(async (raw) => {
    let spender;
    try { spender = normalizeAddress(raw, "spender"); }
    catch { return { spender: String(raw), error: "invalid_address" }; }

    const [allowance, operatorAll] = await Promise.all([
      ethCall(asset, ALLOWANCE + padAddressArg(holder) + padAddressArg(spender))
        .then(r => { rpcSeen = rpcSeen || r.rpcUrl; return BigInt(r.result); }).catch(() => null),
      ethCall(asset, IS_APPROVED_FOR_ALL + padAddressArg(holder) + padAddressArg(spender))
        .then(r => BigInt(r.result) === 1n).catch(() => null),
    ]);

    if (allowance == null && operatorAll == null) return { spender, error: "no_allowance_interface" };

    const unlimited = allowance != null && allowance >= INFINITE_THRESHOLD;
    // Exposure is what the spender can actually take right now: the allowance
    // capped by the balance. An unlimited allowance over a zero balance is a
    // future risk, not a present one, and conflating them cries wolf.
    const atRisk = (allowance != null && balanceRaw != null)
      ? (allowance < balanceRaw ? allowance : balanceRaw) : null;

    return {
      spender,
      allowanceRaw: allowance != null ? allowance.toString() : null,
      allowance: allowance != null && decimals != null ? formatUnits(allowance.toString(), decimals) : null,
      unlimited,
      approvedForAll: operatorAll,
      exposureRaw: atRisk != null ? atRisk.toString() : null,
      exposure: atRisk != null && decimals != null ? formatUnits(atRisk.toString(), decimals) : null,
      severity: operatorAll ? "critical" : unlimited && (balanceRaw ?? 0n) > 0n ? "critical"
                : unlimited ? "high" : (atRisk ?? 0n) > 0n ? "medium" : "none",
    };
  }));

  const worst = approvals.reduce((acc, a) => {
    const rank = { critical: 3, high: 2, medium: 1, none: 0 };
    return Math.max(acc, rank[a.severity] ?? 0);
  }, 0);

  return {
    owner: holder,
    token: asset,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    symbol,
    decimals,
    balanceRaw: balanceRaw != null ? balanceRaw.toString() : null,
    balance: balanceRaw != null && decimals != null ? formatUnits(balanceRaw.toString(), decimals) : null,
    spendersChecked: approvals.length,
    approvals,
    worstSeverity: ["none", "medium", "high", "critical"][worst],
    // Stated plainly so nobody reads this as a full audit.
    coverage: "only the spender addresses supplied in this request were checked; this is not an exhaustive list of the wallet's approvals",
    evidence: { methods: ["eth_call allowance", "eth_call isApprovedForAll", "eth_call balanceOf"], rpc: rpcSeen ? rpcOrigin(rpcSeen) : null },
  };
}
