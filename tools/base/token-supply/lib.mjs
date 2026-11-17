/**
 * token-supply — ERC-20 identity and supply from the contract itself.
 *
 * Pure eth_call: name, symbol, decimals, totalSupply. No indexer, so nothing
 * here can go stale or lose a data provider.
 */
import {
  rpc, ethCall, rpcOrigin, normalizeAddress, decodeAbiString, formatUnits, SELECTORS,
} from "../_shared-rpc.mjs";

export async function getTokenSupply(tokenInput) {
  const token = normalizeAddress(tokenInput, "token");

  const [name, symbol, decimals, supply, code] = await Promise.all([
    ethCall(token, SELECTORS.name).then(r => decodeAbiString(r.result)).catch(() => null),
    ethCall(token, SELECTORS.symbol).then(r => decodeAbiString(r.result)).catch(() => null),
    ethCall(token, SELECTORS.decimals).then(r => parseInt(r.result, 16)).catch(() => null),
    ethCall(token, SELECTORS.totalSupply).then(r => ({ raw: BigInt(r.result).toString(), url: r.rpcUrl })).catch(() => null),
    rpc("eth_getCode", [token, "latest"]).catch(() => ({ result: "0x" })),
  ]);

  const isContract = typeof code?.result === "string" && code.result !== "0x";
  if (!isContract) {
    const e = new Error("address has no contract code on Base");
    e.httpStatus = 404;
    e.code = "not_a_contract";
    throw e;
  }
  // totalSupply() is the one call that defines an ERC-20 supply. Without it we
  // have nothing to sell, so fail rather than return a hollow 200.
  if (!supply) {
    const e = new Error("contract did not answer totalSupply(); not an ERC-20");
    e.httpStatus = 422;
    e.code = "not_erc20";
    throw e;
  }

  const dec = Number.isFinite(decimals) ? decimals : null;
  return {
    token,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    name,
    symbol,
    decimals: dec,
    totalSupplyRaw: supply.raw,
    // null, not 0, when decimals() is absent: we cannot scale what we cannot read.
    totalSupply: dec != null ? formatUnits(supply.raw, dec) : null,
    evidence: { method: "eth_call", rpc: rpcOrigin(supply.url) },
  };
}
