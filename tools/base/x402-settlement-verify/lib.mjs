/**
 * x402-settlement-verify — prove an x402 payment actually settled the way the
 * 402 envelope said it would.
 *
 * An agent that pays for an HTTP call gets back a settlement transaction hash
 * and is expected to trust it. Nothing in the protocol makes the facilitator's
 * claim self-verifying: the transfer could have gone to a different recipient,
 * moved less than quoted, used a different asset, or reverted outright while
 * the response still looked successful. This reads the receipt and the ERC-20
 * Transfer logs and compares them against what was quoted.
 *
 * Useful in both directions — a buyer reconciling what it was charged, and a
 * seller confirming a call was really paid for before honouring it.
 */
import { rpc, rpcOrigin, normalizeAddress, formatUnits } from "../_shared-rpc.mjs";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const USDC_BASE = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const USDC_DECIMALS = 6;

function normalizeHash(value) {
  const s = String(value || "").trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(s)) {
    const e = new Error("txHash must be a 0x-prefixed 32-byte transaction hash");
    e.httpStatus = 400; e.code = "bad_input"; throw e;
  }
  return s;
}

function atomicAmount(value, field) {
  if (value == null || value === "") return null;
  try {
    const v = BigInt(value);
    if (v < 0n) throw new Error("negative");
    return v;
  } catch {
    const e = new Error(`${field} must be a non-negative integer in the asset's smallest unit`);
    e.httpStatus = 400; e.code = "bad_input"; throw e;
  }
}

export async function verifyX402Settlement({ txHash, payTo, amount, asset, payer }) {
  const hash = normalizeHash(txHash);
  const expectedTo = payTo ? normalizeAddress(payTo, "payTo") : null;
  const expectedAsset = asset ? normalizeAddress(asset, "asset") : USDC_BASE;
  const expectedPayer = payer ? normalizeAddress(payer, "payer") : null;
  const expectedAmount = atomicAmount(amount, "amount");

  const [receiptRes, headRes] = await Promise.all([
    rpc("eth_getTransactionReceipt", [hash]),
    rpc("eth_blockNumber", []).catch(() => null),
  ]);
  const receipt = receiptRes.result;
  if (!receipt) {
    return {
      txHash: hash, chain: "base", fetchedAt: new Date().toISOString(),
      verdict: "NOT_FOUND",
      notes: ["no receipt for this hash: the transaction is unmined, dropped, or on another chain"],
      evidence: { methods: ["eth_getTransactionReceipt"], rpc: rpcOrigin(receiptRes.rpcUrl) },
    };
  }

  const mined = parseInt(receipt.blockNumber, 16);
  const head = headRes ? parseInt(headRes.result, 16) : null;
  const succeeded = receipt.status === "0x1";

  // Every ERC-20 Transfer in the transaction, on the expected asset.
  const transfers = (receipt.logs || [])
    .filter(l => String(l.address).toLowerCase() === expectedAsset
              && (l.topics || [])[0] === TRANSFER_TOPIC
              && (l.topics || []).length >= 3)
    .map(l => ({
      from: `0x${l.topics[1].slice(-40)}`,
      to: `0x${l.topics[2].slice(-40)}`,
      valueRaw: BigInt(l.data || "0x0").toString(),
    }));

  const decimals = expectedAsset === USDC_BASE ? USDC_DECIMALS : null;
  const matching = transfers.filter(t =>
    (!expectedTo || t.to === expectedTo) && (!expectedPayer || t.from === expectedPayer));
  const settled = matching.reduce((acc, t) => acc + BigInt(t.valueRaw), 0n);

  const notes = [];
  let verdict;
  if (!succeeded) {
    verdict = "TX_REVERTED";
    notes.push("the transaction reverted, so no payment settled regardless of what the response claimed");
  } else if (transfers.length === 0) {
    verdict = "NO_TRANSFER";
    notes.push(`the transaction succeeded but contains no ${expectedAsset === USDC_BASE ? "USDC" : "asset"} Transfer event; it did not move the expected asset`);
  } else if (matching.length === 0) {
    verdict = "RECIPIENT_MISMATCH";
    notes.push("the asset moved, but not to the recipient (or not from the payer) that was quoted");
  } else if (expectedAmount != null && settled < expectedAmount) {
    verdict = "UNDERPAID";
    notes.push("less was transferred than the 402 envelope quoted");
  } else if (expectedAmount != null && settled > expectedAmount) {
    verdict = "OVERPAID";
    notes.push("more was transferred than quoted; the surplus is not recoverable through the protocol");
  } else {
    verdict = "SETTLED";
  }

  if (head != null && head - mined < 2) {
    notes.push("fewer than 2 confirmations; a reorg could still undo this settlement");
  }
  if (!expectedTo) notes.push("no payTo was supplied, so the recipient was not checked — pass payTo from the 402 envelope for a real verification");
  if (expectedAmount == null) notes.push("no amount was supplied, so the quoted price was not checked");

  return {
    txHash: hash,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    verdict,
    transactionSucceeded: succeeded,
    blockNumber: mined,
    confirmations: head != null ? Math.max(0, head - mined) : null,
    gasUsed: receipt.gasUsed ? parseInt(receipt.gasUsed, 16) : null,
    asset: expectedAsset,
    expected: {
      payTo: expectedTo,
      payer: expectedPayer,
      amountRaw: expectedAmount != null ? expectedAmount.toString() : null,
      amount: expectedAmount != null && decimals != null ? formatUnits(expectedAmount.toString(), decimals) : null,
    },
    observed: {
      transferCount: transfers.length,
      matchingTransferCount: matching.length,
      settledRaw: settled.toString(),
      settled: decimals != null ? formatUnits(settled.toString(), decimals) : null,
      transfers: transfers.slice(0, 10),
    },
    notes,
    evidence: { methods: ["eth_getTransactionReceipt", "eth_blockNumber"], rpc: rpcOrigin(receiptRes.rpcUrl) },
  };
}
