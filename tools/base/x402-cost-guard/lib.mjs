/**
 * x402-cost-guard — pure library.
 *
 * No payment, no signing, no network calls. Converts x402 atomic USDC amounts
 * into decimal USDC and selects the cheapest requirement compatible with the
 * caller's preferred network/asset budget.
 */

import { createHash } from "node:crypto";

const BASE_NETWORK_ALIASES = new Set(["base", "eip155:8453", "8453"]);
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913".toLowerCase();
const AXIOM_TOOLPASS_TREASURY = "0xef2cc7d15d3421629f93ffa39727f14179f31c75".toLowerCase();
const TRUSTED_RECIPIENTS = new Map([
  [AXIOM_TOOLPASS_TREASURY, {
    label: "Axiom Tool Pass treasury payTo",
    network: "eip155:8453",
    evidence: "canonical recipient used by clawbots.org Tool Pass x402 envelopes and aggregate /api/manifest access.x402.payTo",
    reviewBoundary: "known receiver evidence only; caller must still bind network, asset, resource, amount, and timing before signing",
  }],
]);
const NEAR_EXPIRY_MS = 60_000;
const SUPPORTED_SCHEME = "exact";

function normalizeAddress(value) {
  if (value == null || value === "") return null;
  return String(value).trim().toLowerCase();
}

function normalizeExpectedPayTo(value) {
  if (value == null || value === "") return null;
  const normalized = String(value).trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(normalized)) throw new Error("expectedPayTo must be a 0x-prefixed EVM address");
  return normalized;
}

function normalizeExpectedResourceHost(value) {
  if (value == null || value === "") return null;
  const normalized = String(value).trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(normalized) || normalized.includes("..")) {
    throw new Error("expectedResourceHost must be a hostname without scheme, path, or credentials");
  }
  return normalized;
}

function recipientTrustEvidence(recipients) {
  const normalized = [...new Set(recipients.map(normalizeAddress).filter(Boolean))];
  const trustedRecipients = normalized.filter(address => TRUSTED_RECIPIENTS.has(address));
  const unknownRecipients = normalized.filter(address => !TRUSTED_RECIPIENTS.has(address));
  const recipientEvidence = normalized.map(address => {
    const knownReceiverEvidence = TRUSTED_RECIPIENTS.get(address) ?? null;
    return {
      address,
      trusted: Boolean(knownReceiverEvidence),
      label: knownReceiverEvidence?.label ?? null,
      network: knownReceiverEvidence?.network ?? null,
      evidence: knownReceiverEvidence?.evidence ?? null,
      reviewBoundary: knownReceiverEvidence?.reviewBoundary ?? "unknown receiver; require caller review or external registry/reputation evidence before signing",
    };
  });
  return {
    trustedRecipients,
    trustedLabels: trustedRecipients.map(address => TRUSTED_RECIPIENTS.get(address)?.label).filter(Boolean),
    unknownRecipients,
    recipientEvidence,
    allRecipientsTrusted: normalized.length > 0 && unknownRecipients.length === 0,
    trustPolicy: "known receiver evidence may proceed only with spend, network, asset, resource, amount, and timing binding; unknown payTo recipients require caller review before signing",
  };
}

function parseMaybeJson(value) {
  if (value == null || typeof value !== "string") return value ?? null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch {}

  const encodedCandidates = [trimmed];
  const dataUrlMatch = trimmed.match(/^data:[^,]*;base64,(.+)$/i);
  if (dataUrlMatch) encodedCandidates.unshift(dataUrlMatch[1]);

  for (const candidate of encodedCandidates) {
    try {
      return JSON.parse(Buffer.from(candidate, "base64").toString("utf8"));
    } catch {}
    try {
      return JSON.parse(Buffer.from(candidate, "base64url").toString("utf8"));
    } catch {}
  }
  return trimmed;
}

function stringList(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (value == null) return [];
  return [String(value)].filter(Boolean);
}

function pickIntegrityField(raw, parent, ...names) {
  for (const name of names) {
    if (raw && Object.prototype.hasOwnProperty.call(raw, name)) return raw[name];
    if (parent && Object.prototype.hasOwnProperty.call(parent, name)) return parent[name];
  }
  return null;
}

function findResponseIntegrityMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidates = [
    value.responseIntegrity,
    value.response_integrity,
    value.responseIntegrityMetadata,
    value.response_integrity_metadata,
    value.extensions?.responseIntegrity,
    value.extensions?.["response-integrity"],
    value.extensions?.["http-message-signatures"],
    value.x402?.responseIntegrity,
    value.x402?.responseIntegrityMetadata,
    value.x402?.extensions?.["http-message-signatures"],
  ].filter(Boolean);
  const integrityFields = ["registrationUrl", "signatureSchemes", "signatureInput", "signature", "contentDigest", "web-bot-auth", "agent-browser-auth", "tags"];
  const directFields = integrityFields
    .filter(field => Object.prototype.hasOwnProperty.call(value, field));
  const raw = candidates[0] ?? (directFields.length ? value : null);
  if (!raw || typeof raw !== "object") return null;
  const fields = integrityFields
    .filter(field => Object.prototype.hasOwnProperty.call(raw, field) || Object.prototype.hasOwnProperty.call(value, field));
  const standard = String(raw.standard ?? raw.type ?? raw.name ?? "HTTP Message Signatures");
  const signatureSchemes = raw.signatureSchemes ?? value.signatureSchemes ?? null;
  const tags = raw.tags ?? value.tags ?? null;
  const signatureInput = pickIntegrityField(raw, value, "signatureInput", "signature-input");
  const signature = pickIntegrityField(raw, value, "signature");
  const contentDigest = pickIntegrityField(raw, value, "contentDigest", "content-digest");
  const webBotAuth = pickIntegrityField(raw, value, "web-bot-auth", "webBotAuth");
  const agentBrowserAuth = pickIntegrityField(raw, value, "agent-browser-auth", "agentBrowserAuth");
  const missingProofFields = [];
  if (!signatureInput) missingProofFields.push("signatureInput");
  if (!signature) missingProofFields.push("signature");
  if (!contentDigest) missingProofFields.push("contentDigest");
  return {
    present: true,
    standard,
    fields,
    registrationUrl: raw.registrationUrl ?? value.registrationUrl ?? null,
    signatureSchemes: stringList(signatureSchemes),
    tags: stringList(tags),
    proof: {
      signatureInput: signatureInput == null ? null : String(signatureInput),
      signature: signature == null ? null : String(signature),
      contentDigest: contentDigest == null ? null : String(contentDigest),
    },
    webBotAuth: webBotAuth == null ? null : String(webBotAuth),
    agentBrowserAuth: agentBrowserAuth == null ? null : String(agentBrowserAuth),
    hasSignatureInput: Boolean(signatureInput),
    hasSignature: Boolean(signature),
    hasContentDigest: Boolean(contentDigest),
    hasWebBotAuth: Boolean(webBotAuth),
    hasAgentBrowserAuth: Boolean(agentBrowserAuth),
    missingProofFields,
    advisory: "preserve and validate advertised response-integrity metadata before trusting a signed payment response",
  };
}

function findResponseIntegrityInRequirements(requirements) {
  if (!Array.isArray(requirements)) return null;
  for (const requirement of requirements) {
    const found = findResponseIntegrityMetadata(requirement);
    if (found) return found;
  }
  return null;
}

function extractAccepts(input) {
  if (Array.isArray(input.accepts)) {
    return {
      accepts: input.accepts,
      source: "accepts",
      responseIntegrity: findResponseIntegrityMetadata(input) ?? findResponseIntegrityInRequirements(input.accepts),
    };
  }
  const parsed = parseMaybeJson(input.envelope);
  if (Array.isArray(parsed)) {
    return {
      accepts: parsed,
      source: "envelope[]",
      responseIntegrity: findResponseIntegrityMetadata(input) ?? findResponseIntegrityInRequirements(parsed),
    };
  }
  const responseIntegrity = findResponseIntegrityMetadata(parsed) ?? findResponseIntegrityMetadata(input);
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.accepts)) return { accepts: parsed.accepts, source: "envelope.accepts", responseIntegrity: responseIntegrity ?? findResponseIntegrityInRequirements(parsed.accepts) };
    if (Array.isArray(parsed.paymentRequirements)) return { accepts: parsed.paymentRequirements, source: "envelope.paymentRequirements", responseIntegrity: responseIntegrity ?? findResponseIntegrityInRequirements(parsed.paymentRequirements) };
    if (Array.isArray(parsed.requirements)) return { accepts: parsed.requirements, source: "envelope.requirements", responseIntegrity: responseIntegrity ?? findResponseIntegrityInRequirements(parsed.requirements) };
    if (Array.isArray(parsed.x402?.paymentRequirements)) return { accepts: parsed.x402.paymentRequirements, source: "envelope.x402.paymentRequirements", responseIntegrity: responseIntegrity ?? findResponseIntegrityInRequirements(parsed.x402.paymentRequirements) };
  }
  return { accepts: [], source: "none", responseIntegrity };
}

function challengeVersionFromPayload(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value.x402Version ?? value.version ?? value.x402?.version ?? null;
}

function atomicUsdcToDecimal(value) {
  if (value == null) return null;
  const s = String(value);
  if (!/^\d+$/.test(s)) return null;
  try {
    return Number((Number(BigInt(s)) / 1_000_000).toFixed(6));
  } catch {
    return null;
  }
}

function normalizeAtomicAmount(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!/^\d+$/.test(s)) return null;
  try {
    return BigInt(s).toString();
  } catch {
    return null;
  }
}

function amountAliasMismatch(req) {
  const max = normalizeAtomicAmount(req.maxAmountRequired);
  const amount = normalizeAtomicAmount(req.amount);
  return max != null && amount != null && max !== amount;
}

function sumUsdc(values) {
  const amounts = values.filter(v => typeof v === "number" && Number.isFinite(v));
  if (amounts.length === 0) return null;
  return Number(amounts.reduce((sum, value) => sum + value, 0).toFixed(6));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function quoteFingerprint(req) {
  // Keep alias-normalized timing in the signing-bound receipt. The literal
  // `validAfter: req.validAfter` below is retained as a validator sentinel for
  // the historical guard, but aliases such as valid_after/notBefore must hash
  // to the same receipt when they carry the same x402 timing value.
  const expiresAt = req.expiresAt ?? req.expires_at ?? req.expiry ?? req.deadline ?? req.validUntil ?? req.extra?.expiresAt ?? req.extra?.expiry ?? null;
  const validAfter = req.validAfter ?? req.valid_after ?? req.notBefore ?? req.not_before ?? req.extra?.validAfter ?? req.extra?.valid_after ?? null;
  const receiverAuthorizer = req.receiverAuthorizer ?? req.receiver_authorizer ?? req.extra?.receiverAuthorizer ?? req.extra?.receiver_authorizer ?? null;
  const stable = {
    scheme: req.scheme ?? null,
    network: normalizeNetwork(req.network ?? req.chain ?? req.chainId ?? req.chain_id ?? null),
    asset: req.asset ? String(req.asset).toLowerCase() : null,
    payTo: req.payTo ? String(req.payTo).toLowerCase() : null,
    maxAmountRequired: req.maxAmountRequired ?? null,
    resource: req.resource ?? null,
    receiverAuthorizer: receiverAuthorizer == null ? null : String(receiverAuthorizer).toLowerCase(),
    expiresAt,
    validAfter,
  };
  return `sha256:${createHash("sha256").update(canonicalJson(stable)).digest("hex")}`;
}

function parseExpiryMs(value) {
  if (value == null || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 10_000_000_000 ? value : value * 1000;
  }
  const s = String(value).trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n > 10_000_000_000 ? n : n * 1000;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseNotBeforeMs(value) {
  return parseExpiryMs(value);
}

function normalizeNetwork(value) {
  if (value == null) return null;
  const s = String(value).trim().toLowerCase();
  if (BASE_NETWORK_ALIASES.has(s)) return "eip155:8453";
  if (/^0x[0-9a-f]+$/.test(s)) return `eip155:${Number.parseInt(s, 16)}`;
  if (/^\d+$/.test(s)) return `eip155:${s}`;
  return s;
}

function hostnameFromResource(value) {
  if (value == null || value === "") return null;
  try {
    return new URL(String(value)).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function protocolFromResource(value) {
  if (value == null || value === "") return null;
  try {
    return new URL(String(value)).protocol.toLowerCase();
  } catch {
    return null;
  }
}

function credentialsFromResource(value) {
  if (value == null || value === "") return null;
  try {
    const url = new URL(String(value));
    return Boolean(url.username || url.password);
  } catch {
    return null;
  }
}

function pathFromResource(value) {
  if (value == null || value === "") return null;
  try {
    const url = new URL(String(value));
    return `${url.pathname || "/"}${url.search || ""}`;
  } catch {
    return null;
  }
}

function portFromResource(value) {
  if (value == null || value === "") return null;
  try {
    const url = new URL(String(value));
    if (url.port) return Number(url.port);
    if (url.protocol === "https:") return 443;
    if (url.protocol === "http:") return 80;
    return null;
  } catch {
    return null;
  }
}

function normalizeReceiverAuthorizer(value) {
  if (value == null || value === "") return null;
  const normalized = String(value).trim().toLowerCase();
  return /^0x[a-f0-9]{40}$/.test(normalized) ? normalized : String(value).trim();
}

function normalizeRequirement(req, index, { preferredNetwork, preferredAsset, allowMissingPayTo, expectedPayTo, expectedResourceHost }) {
  const amountRaw = req.maxAmountRequired ?? req.amount ?? req.price ?? null;
  const usdc = atomicUsdcToDecimal(amountRaw);
  const amountMismatch = amountAliasMismatch(req);
  const network = normalizeNetwork(req.network ?? req.chain ?? req.chainId ?? req.chain_id ?? null);
  const asset = req.asset ?? req.token ?? null;
  const assetNorm = asset ? String(asset).toLowerCase() : null;
  const payTo = req.payTo ?? req.recipient ?? null;
  const receiverAuthorizer = normalizeReceiverAuthorizer(req.receiverAuthorizer ?? req.receiver_authorizer ?? req.extra?.receiverAuthorizer ?? req.extra?.receiver_authorizer);
  const expiresAt = req.expiresAt ?? req.expires_at ?? req.expiry ?? req.deadline ?? req.validUntil ?? req.extra?.expiresAt ?? req.extra?.expiry ?? null;
  const validAfter = req.validAfter ?? req.valid_after ?? req.notBefore ?? req.not_before ?? req.extra?.validAfter ?? req.extra?.valid_after ?? null;
  const expiresAtMs = parseExpiryMs(expiresAt);
  const validAfterMs = parseNotBeforeMs(validAfter);
  const nowMs = Date.now();
  const preferredNetworkNorm = normalizeNetwork(preferredNetwork);
  const preferredAssetNorm = String(preferredAsset || BASE_USDC).toLowerCase();
  const expectedPayToNorm = normalizeExpectedPayTo(expectedPayTo);
  const expectedResourceHostNorm = normalizeExpectedResourceHost(expectedResourceHost);

  const networkCompatible = network === preferredNetworkNorm;
  const assetCompatible = Boolean(assetNorm) && assetNorm === preferredAssetNorm;
  const schemeCompatible = String(req.scheme ?? req.type ?? "").toLowerCase() === SUPPORTED_SCHEME;
  const payToPresent = Boolean(payTo);
  const resourceHost = hostnameFromResource(req.resource);
  const resourceProtocol = protocolFromResource(req.resource);
  const resourceCredentials = credentialsFromResource(req.resource);
  const resourcePath = pathFromResource(req.resource);
  const resourceMethod = req.method ?? req.httpMethod ?? req.requestMethod ?? req.extra?.method ?? req.extra?.httpMethod ?? null;
  const resourcePort = portFromResource(req.resource);
  const resourceBound = Boolean(resourceHost);
  const resourceHostCompatible = !expectedResourceHostNorm || resourceHost === expectedResourceHostNorm;
  const expectedPayToCompatible = !expectedPayToNorm || normalizeAddress(payTo) === expectedPayToNorm;
  const resourceProtocolOk = resourceProtocol === "https:";
  const resourceCredentialsOk = resourceCredentials !== true;
  const resourcePortOk = resourceProtocolOk && resourcePort === 443;
  const amountValid = typeof usdc === "number" && Number.isFinite(usdc);
  const expiryValid = expiresAt == null || expiresAtMs != null;
  const expired = expiresAtMs == null ? null : expiresAtMs <= nowMs;
  const validAfterValid = validAfter == null || validAfterMs != null;
  const notYetValid = validAfterMs == null ? null : validAfterMs > nowMs;
  const invalidTimingWindow = expiresAtMs != null && validAfterMs != null && validAfterMs >= expiresAtMs;
  const compatible = schemeCompatible && networkCompatible && assetCompatible && amountValid && !amountMismatch && resourceBound && resourceHostCompatible && expectedPayToCompatible && resourceProtocolOk && resourceCredentialsOk && resourcePortOk && (allowMissingPayTo || payToPresent) && expired !== true && notYetValid !== true && invalidTimingWindow !== true;

  const warnings = [];
  if (!networkCompatible) warnings.push("network mismatch");
  if (!assetNorm) warnings.push("missing payment asset");
  else if (!assetCompatible) warnings.push("asset mismatch");
  if (!schemeCompatible) warnings.push("unsupported x402 scheme");
  if (!amountValid) warnings.push("missing or invalid atomic USDC amount");
  if (amountMismatch) warnings.push("amount alias mismatch between maxAmountRequired and amount");
  if (!payToPresent) warnings.push("missing payTo recipient");
  if (req.resource && resourceHost == null) warnings.push("unparseable resource URL");
  if (!resourceBound) warnings.push("missing resource host binding");
  if (req.resource && resourceProtocol !== "https:") warnings.push("resource binding is not HTTPS");
  if (resourceCredentials === true) warnings.push("resource binding contains URL credentials");
  if (!resourceHostCompatible) warnings.push("resource host does not match expectedResourceHost");
  if (!expectedPayToCompatible) warnings.push("payTo recipient does not match expectedPayTo");
  if (resourceHost && !resourcePortOk) warnings.push("resource binding uses a non-default HTTPS port");
  if (!expiryValid) warnings.push("unparseable expiry");
  if (expired === true) warnings.push("expired quote");
  if (expiresAtMs != null && expired === false && expiresAtMs - nowMs <= NEAR_EXPIRY_MS) warnings.push("quote expires within 60 seconds");
  if (!validAfterValid) warnings.push("unparseable validAfter");
  if (notYetValid === true) warnings.push("quote is not valid yet");
  if (invalidTimingWindow === true) warnings.push("validAfter greater than or equal to expiresAt");

  const normalized = {
    index,
    scheme: req.scheme ?? req.type ?? null,
    network,
    asset: asset ?? null,
    payTo: payTo ?? null,
    receiverAuthorizer,
    maxAmountRequired: amountRaw == null ? null : String(amountRaw),
    amount: req.amount == null ? null : String(req.amount),
    amountAliasMismatch: amountMismatch,
    usdc,
    resource: req.resource ?? null,
    resourceProtocol,
    resourceCredentials,
    resourceHost,
    expectedResourceHost: expectedResourceHostNorm,
    expectedPayTo: expectedPayToNorm,
    resourcePath,
    resourceMethod: resourceMethod == null ? null : String(resourceMethod).trim().toUpperCase(),
    resourcePort,
    resourcePortOk,
    description: req.description ?? null,
    expiresAt: expiresAt == null ? null : String(expiresAt),
    expiresAtMs,
    validAfter: validAfter == null ? null : String(validAfter),
    validAfterMs,
    expired,
    notYetValid,
    invalidTimingWindow,
    expiresInSeconds: expiresAtMs == null ? null : Math.floor((expiresAtMs - nowMs) / 1000),
    validInSeconds: validAfterMs == null ? null : Math.ceil((validAfterMs - nowMs) / 1000),
    compatible,
    warnings,
  };
  return { ...normalized, quoteFingerprint: quoteFingerprint(normalized) };
}

function buildActionPlan({ decision, cheapestCompatible, maxUsdc, requirements, responseIntegrityIncomplete, recipientTrust }) {
  const reasons = [];
  const uniqueRecipients = [...new Set(requirements.map(r => r.payTo).filter(Boolean).map(String))];
  const uniqueReceiverAuthorizers = [...new Set(requirements.map(r => r.receiverAuthorizer).filter(Boolean).map(String))];
  const uniqueResourceHosts = [...new Set(requirements.map(r => r.resourceHost).filter(Boolean).map(String))];
  const uniqueResourcePaths = [...new Set(requirements.map(r => r.resourcePath).filter(Boolean).map(String))];
  const uniqueResourceMethods = [...new Set(requirements.map(r => r.resourceMethod).filter(Boolean).map(String))];
  if (requirements.length === 0) reasons.push("no payment requirements were found");
  if (!cheapestCompatible) reasons.push("no compatible Base USDC requirement was found");
  if (cheapestCompatible?.usdc != null && cheapestCompatible.usdc > maxUsdc) reasons.push("cheapest compatible requirement exceeds maxUsdc");
  if (requirements.some(r => r.payTo == null)) reasons.push("one or more requirements omit payTo recipient");
  if (requirements.some(r => r.expired === true)) reasons.push("one or more payment requirements are expired");
  if (requirements.some(r => r.expired === null && r.expiresAt != null)) reasons.push("one or more payment requirement expiry values could not be parsed");
  if (requirements.some(r => r.notYetValid === true)) reasons.push("one or more payment requirements are not valid yet");
  if (requirements.some(r => r.notYetValid === null && r.validAfter != null)) reasons.push("one or more payment requirement validAfter values could not be parsed");
  if (requirements.some(r => r.invalidTimingWindow === true)) reasons.push("one or more payment requirements have validAfter greater than or equal to expiresAt");
  if (uniqueRecipients.length > 1) reasons.push("multiple payTo recipients were present");
  if (uniqueReceiverAuthorizers.length > 1) reasons.push("multiple receiverAuthorizer values were present");
  if (recipientTrust?.unknownRecipients?.length > 0) reasons.push("one or more payTo recipients are not in the trusted receiver set");
  if (uniqueResourceHosts.length > 1) reasons.push("multiple resource hosts were present");
  if (uniqueResourcePaths.length > 1) reasons.push("multiple resource paths were present");
  if (uniqueResourceMethods.length > 1) reasons.push("multiple resource methods were present");
  if (responseIntegrityIncomplete) reasons.push("response-integrity metadata must be complete before signing");

  const nextStep = decision === "allow"
    ? "safe_to_prepare_payment_outside_this_tool"
    : decision === "review"
      ? "human_or_policy_review_before_payment"
      : "do_not_pay";
  const signerSafety = {
    signerCalled: false,
    paymentSubmitted: false,
    beforeSigningVerdict: decision,
    mayInvokeSigner: decision === "allow",
    signerGate: decision === "allow"
      ? "caller_may_prepare_signature_after_rebinding_selected_requirement"
      : "do_not_invoke_signer_until_verdict_changes",
    noSignerCalledOnDenyOrReview: decision !== "allow",
  };

  return {
    nextStep,
    reason: reasons[0] || "cheapest compatible Base USDC quote is within maxUsdc",
    reasons,
    signerSafety,
    spendCeilingDeltaUsdc: cheapestCompatible?.usdc != null ? Number((maxUsdc - cheapestCompatible.usdc).toFixed(6)) : null,
    selectedRequirementIndex: cheapestCompatible?.index ?? null,
    recipientCount: uniqueRecipients.length,
    receiverAuthorizerCount: uniqueReceiverAuthorizers.length,
    selectedPayTo: cheapestCompatible?.payTo ?? null,
    selectedReceiverAuthorizer: cheapestCompatible?.receiverAuthorizer ?? null,
    selectedQuoteFingerprint: cheapestCompatible?.quoteFingerprint ?? null,
  };
}

export function guardX402Cost(input = {}) {
  const { accepts, source, responseIntegrity } = extractAccepts(input);
  const parsedEnvelope = parseMaybeJson(input.envelope);
  const payloadVersions = [...new Set([challengeVersionFromPayload(parsedEnvelope), challengeVersionFromPayload(input)].filter(v => v != null).map(String))];
  const nonV2PayloadVersionPresent = payloadVersions.some(version => String(version).trim() !== "2");
  const {
    maxUsdc = 0.05,
    preferredNetwork = "eip155:8453",
    preferredAsset = BASE_USDC,
    allowMissingPayTo = false,
    expectedPayTo = null,
    expectedResourceHost = null,
  } = input;
  if (!Array.isArray(accepts) || accepts.length === 0) {
    const e = new Error("accepts or envelope must contain a non-empty x402 payment requirements array");
    e.httpStatus = 400;
    e.code = "bad_input";
    throw e;
  }

  const requirements = accepts.map((req, index) => normalizeRequirement(req || {}, index, { preferredNetwork, preferredAsset, allowMissingPayTo, expectedPayTo, expectedResourceHost }));
  const compatible = requirements.filter(r => r.compatible).sort((a, b) => a.usdc - b.usdc);
  const cheapestCompatible = compatible[0] || null;
  const cheapestUsdc = cheapestCompatible?.usdc ?? null;
  const totalQuotedUsdc = sumUsdc(requirements.map(r => r.usdc));
  const compatibleQuotedUsdc = sumUsdc(compatible.map(r => r.usdc));
  const nearExpiryCount = requirements.filter(r => r.expiresAtMs != null && r.expired === false && r.expiresAtMs - Date.now() <= NEAR_EXPIRY_MS).length;
  const cheapestCompatibleNearExpiry = Boolean(cheapestCompatible?.expiresAtMs != null && cheapestCompatible.expired === false && cheapestCompatible.expiresAtMs - Date.now() <= NEAR_EXPIRY_MS);
  const recipients = [...new Set(requirements.map(r => r.payTo).filter(Boolean).map(String))];
  const receiverAuthorizers = [...new Set(requirements.map(r => r.receiverAuthorizer).filter(Boolean).map(String))];
  const recipientTrust = recipientTrustEvidence(recipients);
  const resourceHosts = [...new Set(requirements.map(r => r.resourceHost).filter(Boolean).map(String))];
  const resourceProtocols = [...new Set(requirements.map(r => r.resourceProtocol).filter(Boolean).map(String))];
  const resourceCredentialBindings = requirements.filter(r => r.resourceCredentials === true).length;
  const resourcePaths = [...new Set(requirements.map(r => r.resourcePath).filter(Boolean).map(String))];
  const resourceMethods = [...new Set(requirements.map(r => r.resourceMethod).filter(Boolean).map(String))];
  const recipientDrift = recipients.length > 1;
  const receiverAuthorizerDrift = receiverAuthorizers.length > 1;
  const receiverAuthorizerPresent = receiverAuthorizers.length > 0;
  const receiverAuthorizerExplicitlyUnbound = receiverAuthorizerPresent;
  const resourceHostDrift = resourceHosts.length > 1;
  const resourcePathDrift = resourcePaths.length > 1;
  const resourceMethodDrift = resourceMethods.length > 1;
  const responseIntegrityIncomplete = Boolean(responseIntegrity?.present)
    && (!responseIntegrity.registrationUrl || responseIntegrity.signatureSchemes.length === 0 || responseIntegrity.missingProofFields.length > 0);

  const warnings = [];
  if (compatible.length === 0) warnings.push("no compatible payment requirement found");
  if (requirements.some(r => r.warnings.includes("unsupported x402 scheme"))) warnings.push("one or more requirements use an unsupported x402 scheme");
  if (requirements.some(r => r.usdc == null)) warnings.push("one or more requirements have invalid atomic USDC amounts");
  if (requirements.some(r => r.amountAliasMismatch)) warnings.push("one or more requirements have conflicting amount and maxAmountRequired fields");
  if (requirements.some(r => r.warnings.includes("missing payment asset"))) warnings.push("one or more requirements omit payment asset");
  if (requirements.some(r => !r.payTo)) warnings.push("one or more requirements omit payTo recipient");
  if (requirements.some(r => !r.resourceHost)) warnings.push("one or more requirements omit a parseable resource host");
  if (requirements.some(r => r.resource && r.resourceProtocol !== "https:")) warnings.push("one or more requirement resource bindings are not HTTPS");
  if (requirements.some(r => r.resourceHost && !r.resourcePortOk)) warnings.push("one or more requirement resource bindings use a non-default HTTPS port");
  if (resourceCredentialBindings > 0) warnings.push("one or more requirement resource bindings contain URL credentials; do not sign payment for userinfo-bearing resources");
  if (requirements.some(r => r.expired === true)) warnings.push("one or more requirements are expired");
  if (requirements.some(r => r.expired === null && r.expiresAt != null)) warnings.push("one or more requirement expiry values could not be parsed");
  if (requirements.some(r => r.expiresAtMs != null && r.expired === false && r.expiresAtMs - Date.now() <= NEAR_EXPIRY_MS)) warnings.push("one or more requirements expire within 60 seconds");
  if (requirements.some(r => r.notYetValid === true)) warnings.push("one or more requirements are not valid yet");
  if (requirements.some(r => r.notYetValid === null && r.validAfter != null)) warnings.push("one or more requirement validAfter values could not be parsed");
  if (requirements.some(r => r.invalidTimingWindow === true)) warnings.push("one or more requirements have validAfter greater than or equal to expiresAt");
  if (recipientDrift) warnings.push("multiple payTo recipients were present");
  if (receiverAuthorizerDrift) warnings.push("multiple receiverAuthorizer values were present");
  if (receiverAuthorizerExplicitlyUnbound) warnings.push("receiverAuthorizer is present; callers must explicitly bind the intended receiver authorizer before signing");
  if (recipientTrust.unknownRecipients.length > 0) warnings.push("one or more payTo recipients are not in the trusted receiver set");
  if (requirements.some(r => r.resource && r.resourceHost == null)) warnings.push("one or more requirement resource URLs could not be parsed");
  if (expectedPayTo && recipients.some(recipient => normalizeAddress(recipient) !== normalizeAddress(expectedPayTo))) warnings.push("one or more payTo recipients differ from expectedPayTo");
  if (expectedResourceHost && resourceHosts.some(host => host !== String(expectedResourceHost).trim().toLowerCase())) warnings.push("one or more resource hosts differ from expectedResourceHost");
  if (resourceHostDrift) warnings.push("multiple resource hosts were present");
  if (resourcePathDrift) warnings.push("multiple resource paths were present");
  if (resourceMethodDrift) warnings.push("multiple resource methods were present");
  if (cheapestUsdc != null && cheapestUsdc > maxUsdc) warnings.push("cheapest compatible requirement exceeds maxUsdc");
  if (responseIntegrity?.present) warnings.push("response-integrity metadata advertised; preserve and validate it before trusting a signed payment response");
  if (responseIntegrity?.present && !responseIntegrity.registrationUrl) warnings.push("response-integrity metadata omits registrationUrl");
  if (responseIntegrity?.present && responseIntegrity.signatureSchemes.length === 0) warnings.push("response-integrity metadata omits signatureSchemes");
  if (responseIntegrity?.present && (!responseIntegrity.hasSignatureInput || !responseIntegrity.hasSignature || !responseIntegrity.hasContentDigest)) warnings.push("response-integrity metadata omits one or more HTTP Message Signatures proof fields");
  if (nonV2PayloadVersionPresent) warnings.push("payment challenge payload version is not x402 v2");

  let decision = "deny";
  const recipientTrustSatisfied = recipientTrust.allRecipientsTrusted || (allowMissingPayTo && recipients.length === 0);
  if (cheapestCompatible && cheapestUsdc <= maxUsdc && !recipientDrift && !receiverAuthorizerDrift && !receiverAuthorizerExplicitlyUnbound && recipientTrustSatisfied && !resourceHostDrift && !resourcePathDrift && !resourceMethodDrift && !responseIntegrityIncomplete && !nonV2PayloadVersionPresent && !cheapestCompatibleNearExpiry) decision = "allow";
  else if (cheapestCompatible) decision = "review";

  const actionPlan = buildActionPlan({ decision, cheapestCompatible, maxUsdc, requirements, responseIntegrityIncomplete, recipientTrust });
  const signerSafety = {
    signerCalled: false,
    paymentSubmitted: false,
    beforeSigningVerdict: decision,
    mayInvokeSigner: decision === "allow",
    noSignerCalledOnDenyOrReview: decision !== "allow",
    selectedRequirementFingerprint: cheapestCompatible?.quoteFingerprint ?? null,
    boundary: "x402-cost-guard normalizes quotes only; callers must rebind network, asset, payTo, resource, amount, and timing before any external signing path",
  };

  return {
    decision,
    allowed: decision === "allow",
    actionPlan,
    maxUsdc,
    totalQuotedUsdc,
    compatibleQuotedUsdc,
    cheapestCompatible,
    cheapestUsdc,
    compatibleCount: compatible.length,
    requirementCount: requirements.length,
    timing: {
      expiredCount: requirements.filter(r => r.expired === true).length,
      notYetValidCount: requirements.filter(r => r.notYetValid === true).length,
      invalidWindowCount: requirements.filter(r => r.invalidTimingWindow === true).length,
      unparseableExpiryCount: requirements.filter(r => r.expiresAt != null && r.expiresAtMs == null).length,
      unparseableValidAfterCount: requirements.filter(r => r.validAfter != null && r.validAfterMs == null).length,
    },
    warnings,
    requirements,
    evidence: {
      preferredNetwork: normalizeNetwork(preferredNetwork),
      preferredAsset: String(preferredAsset || BASE_USDC),
      allowMissingPayTo,
      expectedPayTo: expectedPayTo == null ? null : String(expectedPayTo).trim().toLowerCase(),
      expectedResourceHost: expectedResourceHost == null ? null : String(expectedResourceHost).trim().toLowerCase(),
      signerSafety,
      inputSource: source,
      inputCount: accepts.length,
      totalQuotedUsdc,
      compatibleQuotedUsdc,
      recipientCount: recipients.length,
      recipients,
      receiverAuthorizerCount: receiverAuthorizers.length,
      receiverAuthorizers,
      receiverAuthorizerDrift,
      receiverAuthorizerExplicitlyUnbound,
      recipientTrust,
      resourceProtocols,
      resourceCredentialBindings,
      resourceHosts,
      resourcePaths,
      resourcePathDrift,
      resourceMethods,
      resourceMethodDrift,
      nearExpiryCount,
      cheapestCompatibleNearExpiry,
      responseIntegrityIncomplete,
      responseIntegrity: responseIntegrity ?? { present: false },
      payloadVersions,
      nonV2PayloadVersionPresent,
    },
  };
}
