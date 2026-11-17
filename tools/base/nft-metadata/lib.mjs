/**
 * nft-metadata — resolve an ERC-721 token's owner and metadata from the
 * contract, decoding fully on-chain tokenURIs.
 *
 * Marketplace APIs answer this from their own index, which lags a fresh mint
 * and omits collections they have not ingested. tokenURI() + ownerOf() are
 * authoritative the moment the mint lands.
 */
import {
  ethCall, rpcOrigin, normalizeAddress, decodeAbiString, padUintArg, SELECTORS,
} from "../_shared-rpc.mjs";

const MAX_INLINE_METADATA_BYTES = 64_000;

/** data: URIs are fully on-chain, so resolve them here. http(s) is not fetched. */
function decodeDataUri(uri) {
  if (typeof uri !== "string" || !uri.startsWith("data:")) return null;
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const header = uri.slice(5, comma);
  const payload = uri.slice(comma + 1);
  try {
    const raw = header.includes(";base64")
      ? Buffer.from(payload, "base64").toString("utf8")
      : decodeURIComponent(payload);
    if (Buffer.byteLength(raw, "utf8") > MAX_INLINE_METADATA_BYTES) return null;
    if (!header.includes("json")) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function classifyUri(uri) {
  if (typeof uri !== "string" || !uri) return "none";
  if (uri.startsWith("data:")) return "onchain";
  if (uri.startsWith("ipfs://")) return "ipfs";
  if (uri.startsWith("ar://")) return "arweave";
  if (uri.startsWith("http://")) return "http-insecure";
  if (uri.startsWith("https://")) return "https";
  return "other";
}

export async function getNftMetadata({ contract, tokenId }) {
  const address = normalizeAddress(contract, "contract");
  let idArg;
  try {
    idArg = padUintArg(tokenId);
  } catch {
    const e = new Error("tokenId must be a non-negative integer");
    e.httpStatus = 400;
    e.code = "bad_input";
    throw e;
  }

  const [uriRes, ownerRes, name, symbol] = await Promise.all([
    ethCall(address, SELECTORS.tokenURI + idArg).catch(() => null),
    ethCall(address, SELECTORS.ownerOf + idArg).catch(() => null),
    ethCall(address, SELECTORS.name).then(r => decodeAbiString(r.result)).catch(() => null),
    ethCall(address, SELECTORS.symbol).then(r => decodeAbiString(r.result)).catch(() => null),
  ]);

  // Both reverting means the token does not exist (or is not ERC-721).
  if (!uriRes && !ownerRes) {
    const e = new Error("token not found: ownerOf and tokenURI both reverted");
    e.httpStatus = 404;
    e.code = "token_not_found";
    throw e;
  }

  const tokenUri = uriRes ? decodeAbiString(uriRes.result) : null;
  const ownerRaw = ownerRes?.result;
  const owner = ownerRaw && ownerRaw !== "0x" ? `0x${ownerRaw.slice(-40).toLowerCase()}` : null;
  const metadata = decodeDataUri(tokenUri);
  const storage = classifyUri(tokenUri);

  return {
    contract: address,
    tokenId: String(BigInt(tokenId)),
    chain: "base",
    fetchedAt: new Date().toISOString(),
    collection: { name, symbol },
    owner,
    tokenUri,
    storage,
    // Only populated for data: URIs. An off-chain URI is reported, never
    // fetched, so this field never reflects something we did not verify.
    metadata,
    metadataResolved: metadata !== null,
    evidence: {
      methods: ["eth_call tokenURI", "eth_call ownerOf"],
      rpc: rpcOrigin((uriRes || ownerRes).rpcUrl),
    },
  };
}
