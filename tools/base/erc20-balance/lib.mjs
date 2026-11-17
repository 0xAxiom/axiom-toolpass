/**
 * erc20-balance — ERC-20 balances for one address across one or more tokens.
 *
 * Pure eth_call balanceOf + decimals. Each token resolves independently, so
 * one bad address cannot fail the whole request.
 */
import {
  ethCall, rpcOrigin, normalizeAddress, decodeAbiString, formatUnits,
  padAddressArg, SELECTORS,
} from "../_shared-rpc.mjs";

const MAX_TOKENS = 10;

export async function getErc20Balances({ address, tokens }) {
  const owner = normalizeAddress(address, "address");
  // Accept a comma-separated string as well as an array. A declared array
  // input cannot survive Vercel's GET query parsing, and the published GET
  // example is what agents copy, so the scalar form is the primary contract.
  const list = (Array.isArray(tokens)
    ? tokens
    : String(tokens ?? "").split(",")
  ).map(t => String(t).trim()).filter(Boolean);
  if (list.length === 0) {
    const e = new Error("at least one token address is required");
    e.httpStatus = 400;
    e.code = "bad_input";
    throw e;
  }
  if (list.length > MAX_TOKENS) {
    const e = new Error(`at most ${MAX_TOKENS} tokens per call`);
    e.httpStatus = 400;
    e.code = "too_many_tokens";
    throw e;
  }

  let rpcSeen = null;
  const balances = await Promise.all(list.map(async (raw) => {
    let token;
    try {
      token = normalizeAddress(raw, "token");
    } catch {
      return { token: String(raw), error: "invalid_address" };
    }
    const [bal, dec, sym] = await Promise.all([
      ethCall(token, SELECTORS.balanceOf + padAddressArg(owner))
        .then(r => { rpcSeen = rpcSeen || r.rpcUrl; return BigInt(r.result).toString(); })
        .catch(() => null),
      ethCall(token, SELECTORS.decimals).then(r => parseInt(r.result, 16)).catch(() => null),
      ethCall(token, SELECTORS.symbol).then(r => decodeAbiString(r.result)).catch(() => null),
    ]);
    if (bal == null) return { token, error: "balance_unavailable" };
    const d = Number.isFinite(dec) ? dec : null;
    return {
      token,
      symbol: sym,
      decimals: d,
      raw: bal,
      balance: d != null ? formatUnits(bal, d) : null,
      isZero: bal === "0",
    };
  }));

  return {
    address: owner,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    tokenCount: balances.length,
    balances,
    evidence: { method: "eth_call balanceOf", rpc: rpcSeen ? rpcOrigin(rpcSeen) : null },
  };
}
