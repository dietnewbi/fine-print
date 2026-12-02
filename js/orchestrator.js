// Orchestrator — runs the agents in order and keeps a trace (agent, what it did, how long) for the UI.
//   1. Reader   — offline rule reader always; LLM reader too when a key is given (falls back on failure)
//   2. Deadline — every dated finding gets an absolute UTC time (dates the LLM reports are re-parsed here, not trusted)
//   3. Verifier — every quote must be found verbatim in the source
//   4. Planner  — verdict, blockers, early-closing perks/registration, timeline and checklist in the user's zone
import { readRules } from './agents/rules.js';
import { findDates } from './agents/time.js';
import { verify, tally } from './agents/verify.js';
import { plan } from './agents/plan.js';
import { readWithLLM } from './agents/llm.js';

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** LLM deadline findings → add utc/zone by parsing their own value text (no trust in the model's arithmetic). **Pure.** */
export function timeLLM(findings = []) {
  return findings.map((f) => {
    if (f.field !== 'deadline') return f;
    const d = findDates(f.value)[0] || findDates(f.quote)[0];
    return { ...f, utc: d ? d.utc : null, zone: d ? d.zone : null };
  });
}

/**
 * @param {{ text: string, profile: object, llm?: { provider, key, model, base }, env?: object }} input
 * @returns {Promise<{ findings, plan, trace }>}
 */
export async function run({ text, profile, llm, env = {} }) {
  const trace = [];
  const step = async (agent, fn) => { const t = now(); try { const r = await fn(); trace.push({ agent, ms: Math.round(now() - t), ok: true, note: r.note }); return r.value; } catch (e) { trace.push({ agent, ms: Math.round(now() - t), ok: false, note: String(e.message || e) }); throw e; } };

  if (!text || text.trim().length < 40) throw new Error('Paste the full rules text (at least a few sentences).');

  const offline = await step('Reader · offline', () => { const v = readRules(text); return { value: v, note: `${v.length} findings from ${text.length.toLocaleString()} chars` }; });

  let fromLLM = [];
  if (llm && llm.key) {
    try {
      fromLLM = await step(`Reader · ${llm.provider}`, async () => {
        const logs = [];
        const v = timeLLM(await readWithLLM(llm.provider, llm, text, { ...env, log: (m) => logs.push(m) }));
        return { value: v, note: `${v.length} findings${logs.length ? ` · ${logs.join(' · ')}` : ''}` };
      });
    } catch {
      trace.push({ agent: 'Fallback', ms: 0, ok: true, note: 'LLM reader failed — continuing with the offline reader only' });
    }
  }

  const checked = await step('Verifier', () => { const v = verify(text, [...fromLLM, ...offline]); const t = tally(v); return { value: v, note: `${t.verified} verified · ${t.rejected} rejected (quote not found in source)` }; });
  const result = await step('Planner', () => { const v = plan(checked, profile); return { value: v, note: `verdict ${v.verdict} · ${v.blockers.length} blockers · ${v.warnings.length} warnings · ${v.timeline.length} dated items` }; });
  return { findings: checked, plan: result, trace };
}
