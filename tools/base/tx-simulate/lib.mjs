/**
 * tx-simulate — answer "will this transaction succeed?" before it is signed.
 *
 * The value is entirely in the failure case. A raw eth_call tells an agent
 * "execution reverted" and stops; modern Solidity reverts with a bare 4-byte
 * custom-error selector carrying no message, so the agent learns nothing
 * actionable and either retries blindly or gives up. This resolves the
 * selector against the contract's published ABI and returns the error name
 * and arguments, plus the gas and native-balance checks that catch the other
 * common pre-send failures.
 *
 * Called once per outbound transaction, by an agent that is about to spend
 * its principal's money. That is why it is priced like insurance rather than
 * like a chain read.
 */
import { rpc, rpcOrigin, normalizeAddress, formatUnits, EvmExecutionError } from "../_shared-rpc.mjs";
import { decodeRevert, decodeFunctionCall } from "../_abi-decode.mjs";

function toQuantity(value, field) {
  if (value == null || value === "") return undefined;
  try {
    const v = BigInt(value);
    if (v < 0n) throw new Error("negative");
    return `0x${v.toString(16)}`;
  } catch {
    const e = new Error(`${field} must be a non-negative integer (wei)`);
    e.httpStatus = 400;
    e.code = "bad_input";
    throw e;
  }
}

function normalizeData(data) {
  if (data == null || data === "") return undefined;
  const s = String(data).trim();
  if (!/^0x([0-9a-fA-F]{2})*$/.test(s)) {
    const e = new Error("data must be 0x-prefixed even-length hex");
    e.httpStatus = 400;
    e.code = "bad_input";
    throw e;
  }
  return s.toLowerCase();
}

export async function simulateTransaction({ from, to, data, value, gas }) {
  const sender = normalizeAddress(from, "from");
  const target = normalizeAddress(to, "to");
  const callData = normalizeData(data);
  const valueHex = toQuantity(value, "value");
  const gasHex = toQuantity(gas, "gas");

  const tx = { from: sender, to: target };
  if (callData) tx.data = callData;
  if (valueHex) tx.value = valueHex;
  if (gasHex) tx.gas = gasHex;

  // Context reads first: they explain WHY a simulation failed, and they are
  // cheap. A non-contract target with calldata is a common agent bug.
  const [codeRes, balRes, gasPriceRes] = await Promise.all([
    rpc("eth_getCode", [target, "latest"]).catch(() => null),
    rpc("eth_getBalance", [sender, "latest"]).catch(() => null),
    rpc("eth_gasPrice", []).catch(() => null),
  ]);
  const code = typeof codeRes?.result === "string" ? codeRes.result : "0x";
  const targetIsContract = code !== "0x";
  const senderBalance = balRes ? BigInt(balRes.result) : null;
  const gasPrice = gasPriceRes ? BigInt(gasPriceRes.result) : null;

  let simulation;
  let revert = null;
  let returnData = null;
  try {
    const res = await rpc("eth_call", [tx, "latest"]);
    simulation = { willSucceed: true, rpc: rpcOrigin(res.rpcUrl) };
    returnData = res.result ?? null;
  } catch (err) {
    // An EVM refusal is a PREDICTION (the transaction would fail) and must be
    // reported as such. A transport failure is not a prediction, and must not
    // be dressed up as one, so it propagates.
    if (err instanceof EvmExecutionError || err?.isExecutionError) {
      revert = await decodeRevert(err.revertData, target);
      // Some refusals carry no revert payload at all (out-of-funds, intrinsic
      // gas). The node's own message is then the only explanation there is, so
      // surface it as the reason rather than leaving the caller with null.
      if (err.message) revert.nodeMessage = String(err.message).slice(0, 200);
      if (!revert.reason && revert.nodeMessage) revert.reason = revert.nodeMessage;
      simulation = { willSucceed: false, rpc: null };
    } else {
      throw err;
    }
  }

  let gasEstimate = null;
  let gasCostWei = null;
  if (simulation.willSucceed) {
    try {
      const g = await rpc("eth_estimateGas", [tx]);
      gasEstimate = parseInt(g.result, 16);
      if (gasPrice != null) gasCostWei = (BigInt(gasEstimate) * gasPrice).toString();
    } catch { /* a successful call can still fail to estimate; leave null */ }
  }

  const decodedCall = callData ? await decodeFunctionCall(callData, target) : null;

  // Warnings are things that are true regardless of the simulation verdict,
  // and are the checks agents most often skip.
  const warnings = [];
  if (callData && !targetIsContract) {
    warnings.push("calldata was supplied but `to` has no contract code, so the data will be ignored");
  }
  if (valueHex && senderBalance != null) {
    const need = BigInt(valueHex) + (gasCostWei ? BigInt(gasCostWei) : 0n);
    if (senderBalance < need) {
      warnings.push(`sender balance ${formatUnits(senderBalance.toString(), 18)} ETH is below value plus estimated gas`);
    }
  }
  if (simulation.willSucceed && gasEstimate == null) {
    warnings.push("the call succeeded but gas could not be estimated; treat the gas figure as unknown rather than zero");
  }
  if (decodedCall && decodedCall.resolved === false) {
    warnings.push("the target has no published ABI, so the function being called could not be named");
  }

  return {
    chain: "base",
    fetchedAt: new Date().toISOString(),
    request: {
      from: sender, to: target,
      hasData: Boolean(callData),
      valueWei: valueHex ? BigInt(valueHex).toString() : "0",
    },
    willSucceed: simulation.willSucceed,
    revert,
    returnData,
    gas: {
      estimate: gasEstimate,
      gasPriceWei: gasPrice != null ? gasPrice.toString() : null,
      estimatedCostWei: gasCostWei,
      estimatedCostEth: gasCostWei ? formatUnits(gasCostWei, 18) : null,
    },
    target: { isContract: targetIsContract, codeSize: Math.max(0, (code.length - 2) / 2) },
    sender: {
      balanceWei: senderBalance != null ? senderBalance.toString() : null,
      balanceEth: senderBalance != null ? formatUnits(senderBalance.toString(), 18) : null,
    },
    decodedCall,
    warnings,
    evidence: { methods: ["eth_call", "eth_estimateGas", "eth_getCode", "eth_getBalance"] },
  };
}
