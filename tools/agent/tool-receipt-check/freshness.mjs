export function manifestFreshnessProblems({ initial, recheck, initialHash, recheckHash } = {}) {
  const problems = [];
  if (!initial || !recheck) {
    problems.push("payment-time manifest re-fetch failed");
    return problems;
  }
  if (!recheck.ok || !recheck.json) problems.push("payment-time manifest re-fetch was not a valid 2xx JSON response");
  if (!initial.bodySha256 || !recheck.bodySha256) {
    problems.push("payment-time manifest bytes fingerprint missing");
  } else if (initial.bodySha256 !== recheck.bodySha256) {
    problems.push("served manifest bytes changed between trust and payment-time re-fetch");
  }
  if (!initialHash || !recheckHash) {
    problems.push("payment-time manifest hash fingerprint missing");
  } else if (initialHash.toLowerCase() !== recheckHash.toLowerCase()) {
    problems.push("manifest hash changed between trust and payment-time re-fetch");
  }
  if (initial.status !== recheck.status) problems.push("manifest HTTP status changed between trust and payment-time re-fetch");
  return problems;
}
