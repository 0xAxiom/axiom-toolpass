/**
 * Shared ABI resolution and revert decoding for the transaction-safety tools.
 *
 * Why this exists: a bare `eth_call` failure tells an agent "execution
 * reverted" and nothing else, because modern Solidity reverts with a 4-byte
 * custom-error selector and no message. Resolving that selector to a name and
 * arguments needs the contract's ABI, which is the work an agent will not do
 * itself — and is why this is worth charging for.
 *
 * Etherscan V2's `contract` module is the one module that works on Base at the
 * free tier (account/token/stats/proxy all require a paid plan), so ABI lookup
 * is available while bulk indexer data is not.
 */
import { decodeAbiParameters, toFunctionSelector } from "viem";

/**
 * Token standards, used when Etherscan has no ABI for an address OR when the
 * published ABI does not contain the selector. Both are routine: most major
 * tokens are proxies, so getabi returns the PROXY's ABI, which has no
 * transfer()/balanceOf() in it. USDC on Base is exactly this case.
 */
const STANDARD_ABI = [
  { type: "function", name: "transfer", inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }], stateMutability: "nonpayable" },
  { type: "function", name: "transferFrom", inputs: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "amount", type: "uint256" }], stateMutability: "nonpayable" },
  { type: "function", name: "approve", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], stateMutability: "nonpayable" },
  { type: "function", name: "balanceOf", inputs: [{ name: "account", type: "address" }], stateMutability: "view" },
  { type: "function", name: "allowance", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], stateMutability: "view" },
  { type: "function", name: "totalSupply", inputs: [], stateMutability: "view" },
  { type: "function", name: "decimals", inputs: [], stateMutability: "view" },
  { type: "function", name: "symbol", inputs: [], stateMutability: "view" },
  { type: "function", name: "name", inputs: [], stateMutability: "view" },
  { type: "function", name: "safeTransferFrom", inputs: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "tokenId", type: "uint256" }], stateMutability: "nonpayable" },
  { type: "function", name: "setApprovalForAll", inputs: [{ name: "operator", type: "address" }, { name: "approved", type: "bool" }], stateMutability: "nonpayable" },
  { type: "function", name: "ownerOf", inputs: [{ name: "tokenId", type: "uint256" }], stateMutability: "view" },
  { type: "function", name: "tokenURI", inputs: [{ name: "tokenId", type: "uint256" }], stateMutability: "view" },
  // OpenZeppelin v5 custom errors, which is what most modern reverts are.
  { type: "error", name: "ERC20InsufficientBalance", inputs: [{ name: "sender", type: "address" }, { name: "balance", type: "uint256" }, { name: "needed", type: "uint256" }] },
  { type: "error", name: "ERC20InsufficientAllowance", inputs: [{ name: "spender", type: "address" }, { name: "allowance", type: "uint256" }, { name: "needed", type: "uint256" }] },
  { type: "error", name: "ERC20InvalidSender", inputs: [{ name: "sender", type: "address" }] },
  { type: "error", name: "ERC20InvalidReceiver", inputs: [{ name: "receiver", type: "address" }] },
  { type: "error", name: "ERC721NonexistentToken", inputs: [{ name: "tokenId", type: "uint256" }] },
  { type: "error", name: "ERC721IncorrectOwner", inputs: [{ name: "sender", type: "address" }, { name: "tokenId", type: "uint256" }, { name: "owner", type: "address" }] },
  { type: "error", name: "ERC721InsufficientApproval", inputs: [{ name: "operator", type: "address" }, { name: "tokenId", type: "uint256" }] },
  { type: "error", name: "OwnableUnauthorizedAccount", inputs: [{ name: "account", type: "address" }] },
  { type: "error", name: "EnforcedPause", inputs: [] },
];

const ETHERSCAN = "https://api.etherscan.io/v2/api";
const BASE_CHAIN_ID = 8453;
const ABI_TTL_MS = 10 * 60 * 1000;
const _abiCache = new Map(); // address -> { abi, ts }

/** Solidity Panic(uint256) codes, per the language spec. */
export const PANIC_CODES = {
  0x00: "generic compiler panic",
  0x01: "assert(false)",
  0x11: "arithmetic overflow or underflow",
  0x12: "division or modulo by zero",
  0x21: "conversion to a non-existent enum value",
  0x22: "incorrectly encoded storage byte array",
  0x31: "pop() on an empty array",
  0x32: "array index out of bounds",
  0x41: "allocated memory too large / out of memory",
  0x51: "call to an uninitialized internal function",
};

export async function fetchContractAbi(address, { timeoutMs = 10_000 } = {}) {
  const key = String(address).toLowerCase();
  const hit = _abiCache.get(key);
  if (hit && Date.now() - hit.ts < ABI_TTL_MS) return hit.abi;

  const apiKey = process.env.ETHERSCAN_API_KEY;
  if (!apiKey) return null;

  const url = `${ETHERSCAN}?chainid=${BASE_CHAIN_ID}&module=contract&action=getabi`
    + `&address=${key}&apikey=${apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: controller.signal });
    if (!res.ok) return null;
    const body = await res.json();
    if (body?.status !== "1" || typeof body.result !== "string") return null;
    const abi = JSON.parse(body.result);
    if (!Array.isArray(abi)) return null;
    _abiCache.set(key, { abi, ts: Date.now() });
    return abi;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Error and function selectors are both the first 4 bytes of keccak256 over
 * the BARE signature. Do not prefix it: viem's toFunctionSelector hashes
 * whatever string it is given, so "error Foo(uint256)" yields 0x5d75d149
 * instead of Foo's real selector and nothing ever matches.
 */
function selectorOf(_kind, name, inputs) {
  const sig = `${name}(${(inputs || []).map(i => i.type).join(",")})`;
  try { return { sel: toFunctionSelector(sig), sig }; } catch { return null; }
}

/** Render decoded args as `name=value`, falling back to positional types. */
function renderArgs(inputs, values) {
  return (inputs || []).map((input, i) => {
    const v = values?.[i];
    return `${input.name || input.type}=${typeof v === "bigint" ? v.toString() : String(v)}`;
  });
}

/**
 * Turn raw revert data into something a human or an agent can act on.
 * Never throws: an undecodable revert is reported as such, not as a success.
 */
export async function decodeRevert(revertData, contractAddress) {
  if (!revertData || revertData === "0x") {
    return { decoded: false, kind: "no_return_data", reason: null,
             note: "the call reverted without returning data (often an out-of-gas, a bare require(), or a non-contract address)" };
  }
  const sel = revertData.slice(0, 10);
  const payload = `0x${revertData.slice(10)}`;

  if (sel === "0x08c379a0") {            // Error(string)
    try {
      const [message] = decodeAbiParameters([{ type: "string" }], payload);
      return { decoded: true, kind: "error_string", reason: message, selector: sel };
    } catch { /* fall through to unknown */ }
  }

  if (sel === "0x4e487b71") {            // Panic(uint256)
    try {
      const [code] = decodeAbiParameters([{ type: "uint256" }], payload);
      const n = Number(code);
      return {
        decoded: true, kind: "panic", selector: sel,
        panicCode: `0x${n.toString(16).padStart(2, "0")}`,
        reason: PANIC_CODES[n] || "unknown panic code",
      };
    } catch { /* fall through */ }
  }

  const published = await fetchContractAbi(contractAddress);
  const abi = [...(published || []), ...STANDARD_ABI];
  {
    for (const entry of abi) {
      if (entry.type !== "error") continue;
      const s = selectorOf("error", entry.name, entry.inputs);
      if (!s || s.sel !== sel) continue;
      let values = [];
      try { values = decodeAbiParameters(entry.inputs || [], payload); } catch { /* keep empty */ }
      const args = renderArgs(entry.inputs, values);
      return {
        decoded: true, kind: "custom_error", selector: sel,
        errorName: entry.name, signature: s.sig, args,
        reason: `${entry.name}(${args.join(", ")})`,
      };
    }
    return {
      decoded: false, kind: "unknown_custom_error", selector: sel, reason: null,
      abiPublished: Boolean(published),
      note: published
        ? "the contract ABI is published but defines no error with this selector; it may originate in a contract this one called"
        : "no published ABI for this address and the selector is not a known standard error, so it cannot be named",
    };
  }
}

/** Resolve a function selector against a contract's ABI. */
export async function decodeFunctionCall(data, contractAddress) {
  if (!data || data === "0x" || data.length < 10) return null;
  const sel = data.slice(0, 10);
  const published = await fetchContractAbi(contractAddress);
  const abi = [...(published || []), ...STANDARD_ABI];
  for (const entry of abi) {
    if (entry.type !== "function") continue;
    const s = selectorOf("function", entry.name, entry.inputs);
    if (!s || s.sel !== sel) continue;
    let values = [];
    try { values = decodeAbiParameters(entry.inputs || [], `0x${data.slice(10)}`); } catch { /* keep empty */ }
    return {
      selector: sel, resolved: true, name: entry.name, signature: s.sig,
      stateMutability: entry.stateMutability || null,
      args: renderArgs(entry.inputs, values),
      inputs: (entry.inputs || []).map((inp, i) => ({
        name: inp.name || null, type: inp.type,
        value: typeof values[i] === "bigint" ? values[i].toString() : values[i] === undefined ? null : String(values[i]),
      })),
    };
  }
  return { selector: sel, resolved: false, abiPublished: Boolean(published) };
}
