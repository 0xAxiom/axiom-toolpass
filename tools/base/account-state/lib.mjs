/**
 * account-state — the four facts an agent needs before it sends a transaction,
 * in one call: nonce, native balance, whether the address has code, and
 * whether it is an EIP-7702 delegated EOA.
 *
 * The 7702 check is the part other nonce endpoints miss. Since Pectra an EOA
 * can carry code — exactly `0xef0100 || address`, 23 bytes — so the old
 * "code means contract" test now mislabels delegated wallets. An agent that
 * treats a delegated EOA as a contract (or vice versa) builds the wrong
 * transaction. Verified against a live delegated account on Base.
 */
import {
  rpc, rpcOrigin, normalizeAddress, formatUnits,
} from "../_shared-rpc.mjs";

const DELEGATION_PREFIX = "ef0100";

export async function getAccountState(addressInput) {
  const address = normalizeAddress(addressInput, "address");

  const [nonceRes, balanceRes, codeRes] = await Promise.all([
    rpc("eth_getTransactionCount", [address, "latest"]),
    rpc("eth_getBalance", [address, "latest"]),
    rpc("eth_getCode", [address, "latest"]),
  ]);

  const code = typeof codeRes.result === "string" ? codeRes.result : "0x";
  const codeHex = code.startsWith("0x") ? code.slice(2) : code;
  const codeSize = Math.floor(codeHex.length / 2);
  const hasCode = codeSize > 0;

  // EIP-7702: code is exactly the 3-byte prefix plus a 20-byte delegate.
  const isDelegated = codeHex.length === 46 && codeHex.toLowerCase().startsWith(DELEGATION_PREFIX);
  const delegatedTo = isDelegated ? `0x${codeHex.slice(6).toLowerCase()}` : null;

  const balanceWei = BigInt(balanceRes.result).toString();
  const nonce = parseInt(nonceRes.result, 16);

  return {
    address,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    nonce,
    balanceWei,
    balanceEth: formatUnits(balanceWei, 18),
    hasCode,
    codeSize,
    // A delegated EOA still signs its own transactions, so it is NOT a contract
    // for the purpose of building one — which is why these are separate fields.
    accountType: isDelegated ? "eip7702-delegated-eoa" : hasCode ? "contract" : "eoa",
    eip7702: { delegated: isDelegated, delegatedTo },
    canSendTransactions: !hasCode || isDelegated,
    evidence: {
      methods: ["eth_getTransactionCount", "eth_getBalance", "eth_getCode"],
      rpc: rpcOrigin(nonceRes.rpcUrl),
    },
  };
}
