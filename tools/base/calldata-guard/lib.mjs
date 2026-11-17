/**
 * calldata-guard — explain what a transaction payload will do, and flag the
 * payloads that drain wallets, BEFORE it is signed.
 *
 * An agent handed calldata by a third party (a router, a dapp, another agent)
 * is signing something it cannot read. The dangerous payloads are not exotic:
 * an unlimited approve, setApprovalForAll(true), transferOwnership, an
 * upgrade, a permit. Each looks like opaque hex. This names the function from
 * the contract's ABI and scores the specific patterns that cause losses.
 *
 * Static analysis only — nothing is executed, so it is safe to call on
 * payloads from untrusted sources.
 */
import { normalizeAddress, rpc } from "../_shared-rpc.mjs";
import { decodeFunctionCall } from "../_abi-decode.mjs";

const MAX_UINT256 = (1n << 256n) - 1n;
const INFINITE_THRESHOLD = (1n << 255n);   // anything this large is "unlimited" in practice

// Selectors that hand over control or value rather than performing a trade.
const SENSITIVE = {
  "0x095ea7b3": { name: "approve", risk: "token_spend_authorization" },
  "0xa22cb465": { name: "setApprovalForAll", risk: "collection_wide_nft_authorization" },
  "0xf2fde38b": { name: "transferOwnership", risk: "ownership_transfer" },
  "0x715018a6": { name: "renounceOwnership", risk: "ownership_renounce" },
  "0x3659cfe6": { name: "upgradeTo", risk: "proxy_upgrade" },
  "0x4f1ef286": { name: "upgradeToAndCall", risk: "proxy_upgrade" },
  "0xd505accf": { name: "permit", risk: "offchain_spend_authorization" },
  "0x39509351": { name: "increaseAllowance", risk: "token_spend_authorization" },
  "0x42842e0e": { name: "safeTransferFrom", risk: "nft_transfer" },
  "0x23b872dd": { name: "transferFrom", risk: "pull_transfer" },
  "0x5c975abb": { name: "paused", risk: null },
};

export async function guardCalldata({ to, data }) {
  const target = normalizeAddress(to, "to");
  const payload = String(data || "").trim().toLowerCase();
  if (!/^0x([0-9a-f]{2})*$/.test(payload) || payload.length < 10) {
    const e = new Error("data must be 0x-prefixed hex containing at least a 4-byte selector");
    e.httpStatus = 400;
    e.code = "bad_input";
    throw e;
  }

  const selector = payload.slice(0, 10);
  const [decoded, codeRes] = await Promise.all([
    decodeFunctionCall(payload, target),
    rpc("eth_getCode", [target, "latest"]).catch(() => null),
  ]);
  const code = typeof codeRes?.result === "string" ? codeRes.result : "0x";
  const targetIsContract = code !== "0x";

  const flags = [];
  const sensitive = SENSITIVE[selector] || null;

  // Unlimited spend approval is the single most common drain vector, so it is
  // detected from the decoded amount rather than from the selector alone.
  if (selector === "0x095ea7b3" || selector === "0x39509351") {
    const amountArg = decoded?.inputs?.find(i => /amount|value|wad/i.test(i.name || "")) || decoded?.inputs?.[1];
    let amount = null;
    try { amount = amountArg?.value != null ? BigInt(amountArg.value) : null; } catch { amount = null; }
    if (amount != null && amount >= INFINITE_THRESHOLD) {
      flags.push({
        severity: "critical",
        code: "unlimited_approval",
        detail: amount === MAX_UINT256
          ? "approves the maximum uint256, an unlimited and permanent spend allowance"
          : "approves an effectively unlimited spend allowance",
      });
    } else if (amount != null && amount > 0n) {
      flags.push({ severity: "info", code: "bounded_approval", detail: `approves a finite allowance of ${amount.toString()}` });
    }
  }
  if (selector === "0xa22cb465") {
    const approvedArg = decoded?.inputs?.find(i => /approved/i.test(i.name || "")) || decoded?.inputs?.[1];
    const on = String(approvedArg?.value).toLowerCase() === "true";
    if (on) flags.push({ severity: "critical", code: "approval_for_all",
      detail: "grants an operator transfer rights over EVERY token the signer owns in this collection, now and in future" });
  }
  if (sensitive?.risk === "ownership_transfer") {
    flags.push({ severity: "critical", code: "ownership_transfer", detail: "transfers contract ownership away from the current owner" });
  }
  if (sensitive?.risk === "ownership_renounce") {
    flags.push({ severity: "high", code: "ownership_renounce", detail: "permanently removes the contract owner; owner-only functions become uncallable" });
  }
  if (sensitive?.risk === "proxy_upgrade") {
    flags.push({ severity: "critical", code: "proxy_upgrade", detail: "replaces the implementation behind a proxy, changing all contract behaviour" });
  }
  if (selector === "0xd505accf") {
    flags.push({ severity: "high", code: "permit_signature",
      detail: "an EIP-2612 permit authorizes spending via an off-chain signature; it does not appear as an on-chain approval" });
  }
  if (!targetIsContract) {
    flags.push({ severity: "high", code: "target_not_a_contract",
      detail: "the target address has no code, so this calldata cannot execute and value sent may be unrecoverable" });
  }
  if (!decoded?.resolved) {
    flags.push({ severity: "medium", code: "unidentified_function",
      detail: "the function could not be resolved from a published ABI or the known token standards; the payload's effect is unverified" });
  }

  const order = { critical: 3, high: 2, medium: 1, info: 0 };
  const worst = flags.reduce((acc, f) => Math.max(acc, order[f.severity] ?? 0), -1);
  const verdict = worst >= 3 ? "DANGEROUS" : worst === 2 ? "CAUTION" : worst === 1 ? "UNVERIFIED" : "ROUTINE";

  return {
    chain: "base",
    fetchedAt: new Date().toISOString(),
    to: target,
    selector,
    verdict,
    // Deliberately evidence, not instruction: we report what the payload does.
    decodedCall: decoded,
    targetIsContract,
    flags,
    flagCount: flags.length,
    evidence: { analysis: "static", methods: ["eth_getCode", "etherscan getabi"] },
  };
}
