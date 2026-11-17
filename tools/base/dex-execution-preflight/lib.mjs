/**
 * dex-execution-preflight — can this token actually be bought AND sold, at
 * the size I intend, right now, from my address?
 *
 * Every free honeypot checker reads the token's bytecode and reports what it
 * CLAIMS. This executes a real buy and a real sell against live liquidity in
 * a single atomic eth_call and reports what actually happened: measured
 * round-trip loss (which captures tax plus pool fee together, whatever the
 * bytecode says), whether the sell leg reverts, gas for each leg, and
 * fee-on-transfer residue left behind.
 *
 * Nothing is deployed and no key is used: the simulator contract is injected
 * with a state override, which every Base RPC we tested supports (Infura,
 * base.org, publicnode, drpc, tenderly all returned byte-identical results).
 *
 * The part nothing free can do: `asAddress` injects the simulator at the
 * CALLER's own address, so per-address blacklists, cooldowns and max-wallet
 * limits are evaluated for the wallet that will really trade.
 */
import { decodeAbiParameters, encodeFunctionData } from "viem";
import { rpc, rpcOrigin, normalizeAddress, formatUnits, ADDRESS_RE } from "../_shared-rpc.mjs";
import { SIM_BYTECODE } from "./bytecode.mjs";

const AERODROME_ROUTER  = "0xcf77a3ba9a5ca399b7c97c74d54e5b1beb874e43";
const AERODROME_FACTORY = "0x420dd381b31aef6683db6b902084cb0ffece40da";
const WETH_BASE         = "0x4200000000000000000000000000000000000006";
// Scratch address the simulator is injected at when the caller gives no
// address of their own. Deliberately not a real account.
const SCRATCH = "0x00000000000000000000000000000000000051b0a".slice(0, 42);

const SIM_ABI = [{
  type: "function", name: "roundTrip", stateMutability: "nonpayable",
  inputs: [
    { name: "router", type: "address" }, { name: "weth", type: "address" },
    { name: "token", type: "address" }, { name: "factory", type: "address" },
    { name: "stable", type: "bool" }, { name: "ethIn", type: "uint256" },
  ],
  outputs: [{
    name: "r", type: "tuple", components: [
      { name: "buyOk", type: "bool" }, { name: "sellOk", type: "bool" },
      { name: "tokensReceived", type: "uint256" }, { name: "ethReturned", type: "uint256" },
      { name: "gasBuy", type: "uint256" }, { name: "gasSell", type: "uint256" },
      { name: "balanceAfterSell", type: "uint256" },
      { name: "buyErr", type: "string" }, { name: "sellErr", type: "string" },
    ],
  }],
}];

const MAX_SIZES = 4;

function parseSizes(input) {
  const raw = (Array.isArray(input) ? input : String(input ?? "0.01,0.1,1").split(","))
    .map(s => String(s).trim()).filter(Boolean);
  if (raw.length === 0 || raw.length > MAX_SIZES) {
    const e = new Error(`provide between 1 and ${MAX_SIZES} ETH sizes`);
    e.httpStatus = 400; e.code = "bad_input"; throw e;
  }
  return raw.map(s => {
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0 || n > 100) {
      const e = new Error(`size "${s}" must be a positive number of ETH no greater than 100`);
      e.httpStatus = 400; e.code = "bad_input"; throw e;
    }
    // Decimal ETH -> wei without floating point drift.
    const [whole, frac = ""] = s.split(".");
    const wei = BigInt(whole || "0") * 10n ** 18n
      + BigInt((frac + "0".repeat(18)).slice(0, 18) || "0");
    return { label: s, wei };
  });
}

async function runOne({ token, stable, wei, simAt }) {
  const data = encodeFunctionData({
    abi: SIM_ABI, functionName: "roundTrip",
    args: [AERODROME_ROUTER, WETH_BASE, token, AERODROME_FACTORY, stable, wei],
  });
  // Fund the simulator with the trade size plus headroom for gas accounting.
  const funding = `0x${(wei + 10n ** 18n).toString(16)}`;
  const res = await rpc("eth_call", [
    { from: simAt, to: simAt, data },
    "latest",
    { [simAt]: { code: SIM_BYTECODE, balance: funding } },
  ], { timeoutMs: 20_000 });
  const [r] = decodeAbiParameters(SIM_ABI[0].outputs, res.result);
  return { r, rpcUrl: res.rpcUrl };
}

export async function preflightDexExecution({ token, sizes, stable = false, asAddress }) {
  const asset = normalizeAddress(token, "token");
  const plan = parseSizes(sizes);
  let simAt = SCRATCH;
  let simulatedAs = null;
  if (asAddress != null && String(asAddress).trim() !== "") {
    simAt = normalizeAddress(asAddress, "asAddress");
    simulatedAs = simAt;
  }
  if (!ADDRESS_RE.test(simAt)) simAt = SCRATCH;

  // Cheap pre-check. An address with no code cannot be a token, and the
  // injected simulator cannot report that cleanly: calling balanceOf on a
  // codeless address returns empty data, and the resulting decode failure
  // reverts the whole simulation, which would surface as a bare "execution
  // reverted" and tell the caller nothing.
  const codeRes = await rpc("eth_getCode", [asset, "latest"]).catch(() => null);
  const assetCode = typeof codeRes?.result === "string" ? codeRes.result : "0x";
  if (assetCode === "0x") {
    return {
      token: asset,
      chain: "base",
      fetchedAt: new Date().toISOString(),
      venue: { dex: "aerodrome", router: AERODROME_ROUTER, factory: AERODROME_FACTORY, stable },
      simulatedAs,
      verdict: "NOT_A_TOKEN",
      sizes: [],
      depthDecayPct: null,
      medianRoundTripLossPct: null,
      notes: ["the address has no contract code on Base, so it is not a token and no route can exist"],
      evidence: { method: "eth_getCode", rpc: codeRes ? rpcOrigin(codeRes.rpcUrl) : null },
    };
  }

  let rpcSeen = null;
  const results = [];
  for (const { label, wei } of plan) {
    try {
      const { r, rpcUrl } = await runOne({ token: asset, stable, wei, simAt });
      rpcSeen = rpcSeen || rpcUrl;
      const tokens = r.tokensReceived;
      const back = r.ethReturned;
      // Round-trip loss folds buy tax, sell tax and both pool fees into one
      // number the agent can actually act on. Comparing it ACROSS sizes is
      // what separates a fixed tax from thin liquidity.
      const lossPct = (r.buyOk && r.sellOk && wei > 0n)
        ? Number(((wei - back) * 1000000n) / wei) / 10000
        : null;
      const tokensPerEth = (r.buyOk && wei > 0n)
        ? Number(tokens) / Number(wei) : null;
      results.push({
        sizeEth: label,
        buyOk: r.buyOk, sellOk: r.sellOk,
        tokensReceivedRaw: tokens.toString(),
        ethReturnedRaw: back.toString(),
        ethReturned: formatUnits(back.toString(), 18),
        roundTripLossPct: lossPct,
        gasBuy: Number(r.gasBuy), gasSell: Number(r.gasSell),
        feeOnTransferResidueRaw: r.balanceAfterSell.toString(),
        buyError: r.buyErr || null, sellError: r.sellErr || null,
        tokensPerEth,
      });
    } catch (err) {
      results.push({ sizeEth: label, buyOk: false, sellOk: false, error: err?.message?.slice(0, 160) || "simulation failed" });
    }
  }

  const ok = results.filter(r => r.buyOk && r.sellOk);
  const anyBuy = results.some(r => r.buyOk);
  // Depth: how far the per-ETH token yield at the largest successful size
  // falls short of the smallest. A linear pool holds this near zero.
  let depthDecayPct = null;
  if (ok.length >= 2) {
    const first = ok[0], last = ok[ok.length - 1];
    if (first.tokensPerEth && last.tokensPerEth) {
      depthDecayPct = Number((((first.tokensPerEth - last.tokensPerEth) / first.tokensPerEth) * 100).toFixed(4));
    }
  }

  const verdict = !anyBuy ? "NO_ROUTE"
    : ok.length === 0 ? "CANNOT_SELL"
    : ok.length < results.length ? "SIZE_LIMITED"
    : "TRADEABLE";

  const notes = [];
  if (verdict === "NO_ROUTE") notes.push("no Aerodrome route for this token at any requested size; it may trade only on another venue");
  if (verdict === "CANNOT_SELL") notes.push("the buy leg succeeded and the sell leg reverted in the same atomic call — the classic honeypot signature");
  if (verdict === "SIZE_LIMITED") notes.push("the round trip succeeded at some sizes and failed at others; treat the largest successful size as the practical ceiling");
  if (results.some(r => r.feeOnTransferResidueRaw && r.feeOnTransferResidueRaw !== "0")) {
    notes.push("tokens remained after selling the full balance, which indicates a fee-on-transfer or rebasing token");
  }
  if (depthDecayPct != null && depthDecayPct > 20) {
    notes.push(`per-ETH yield falls ${depthDecayPct.toFixed(1)}% from the smallest to the largest size, so liquidity is thin relative to the size requested`);
  }
  notes.push("venue is Aerodrome only (volatile pools unless stable=true); a NO_ROUTE verdict is not evidence the token is untradeable elsewhere");

  return {
    token: asset,
    chain: "base",
    fetchedAt: new Date().toISOString(),
    venue: { dex: "aerodrome", router: AERODROME_ROUTER, factory: AERODROME_FACTORY, stable },
    // Present only when the caller asked to be simulated as themselves.
    simulatedAs,
    verdict,
    sizes: results,
    depthDecayPct,
    medianRoundTripLossPct: ok.length
      ? ok.map(r => r.roundTripLossPct).filter(v => v != null).sort((a, b) => a - b)[Math.floor(ok.length / 2)] ?? null
      : null,
    notes,
    evidence: {
      method: "eth_call with injected simulator bytecode (state override); nothing deployed on chain",
      simulatorAt: simAt,
      rpc: rpcSeen ? rpcOrigin(rpcSeen) : null,
    },
  };
}
