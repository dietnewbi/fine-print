// Verifier agent — trusts nothing it can't find. Every finding (from the offline reader or an LLM) must quote the rules
// verbatim; the quote is located in the source after normalising whitespace, quotes and case. Findings whose quote isn't
// there are kept but marked unverified, and the planner never builds a deadline or a blocker on an unverified finding.

/** Normalise for matching: collapse whitespace, unify quotes/dashes, lower-case. **Pure.** */
export function norm(s = '') {
  return String(s).replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"').replace(/[–—−]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Where (character index in the normalised source) does the quote appear, or -1. **Pure.** */
export function locate(source, quote) {
  const q = norm(quote);
  if (q.length < 8) return -1;                 // too short to prove anything
  return norm(source).indexOf(q);
}

/**
 * findings → same findings with { verified, at }; also drops exact duplicates (same field + value + quote).
 * A deadline must additionally have its date text inside its own quote.
 * **Pure.**
 */
export function verify(source, findings = []) {
  const seen = new Set();
  const out = [];
  for (const f of findings) {
    const key = `${f.field}|${norm(f.value)}|${norm(f.quote)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const at = locate(source, f.quote || '');
    let verified = at >= 0;
    if (verified && f.field === 'deadline' && f.value && !norm(f.quote).includes(norm(f.value).slice(0, 12))) verified = false;
    out.push({ ...f, verified, at });
  }
  return out;
}

/** Summary for the trace. **Pure.** */
export function tally(findings = []) {
  const v = findings.filter((f) => f.verified).length;
  return { total: findings.length, verified: v, rejected: findings.length - v };
}
