// UI — wires the page to the orchestrator. All rendering uses textContent (pasted rules are never injected as HTML).
import { run } from './orchestrator.js';
import { ics } from './agents/plan.js';
import { COUNTRIES } from './agents/rules.js';
import { SAMPLES } from './samples.js';
import { makeRound, judge } from './agents/quiz.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

// ---- profile defaults ----
const PLACES = COUNTRIES.filter((c) => !['Korea', 'UAE', 'Crimea', 'Donetsk', 'Luhansk', 'Antarctica', 'Quebec', 'Western Sahara'].includes(c)).sort();
const tzGuess = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const COUNTRY_BY_TZ = { 'Asia/Seoul': 'South Korea', 'Asia/Tokyo': 'Japan', 'Europe/London': 'United Kingdom', 'Europe/Berlin': 'Germany', 'Europe/Paris': 'France', 'Asia/Kolkata': 'India', 'Asia/Singapore': 'Singapore', 'Africa/Lagos': 'Nigeria', 'Africa/Nairobi': 'Kenya' };
const countryGuess = COUNTRY_BY_TZ[tzGuess] || (tzGuess.startsWith('America/') ? 'United States' : tzGuess.startsWith('Australia/') ? 'Australia' : 'United States');
for (const c of PLACES) { const o = el('option', null, c); o.value = c; if (c === countryGuess) o.selected = true; $('country').append(o); }
$('tz').value = tzGuess;
try { for (const z of Intl.supportedValuesOf('timeZone')) { const o = document.createElement('option'); o.value = z; $('tzs').append(o); } } catch { /* older browsers: free text */ }

// ---- LLM settings live in this tab only ----
for (const k of ['provider', 'model', 'base', 'key']) {
  const v = sessionStorage.getItem(`fp.${k}`); if (v) $(k).value = v;
  $(k).addEventListener('change', () => sessionStorage.setItem(`fp.${k}`, $(k).value));
}

// ---- samples ----
for (const [id, s] of Object.entries(SAMPLES)) {
  const b = el('button', 'chip', s.title); b.type = 'button';
  b.addEventListener('click', () => { $('rules').value = s.text; go(); });
  $('samples').append(b);
}

let last = null;

function flag(kind, why, quote) { const d = el('div', `flag ${kind}`); d.append(el('b', null, why)); if (quote) d.append(el('span', 'quote', quote)); return d; }

function render({ findings, plan, trace }) {
  $('empty').hidden = true; $('result').hidden = false;
  const V = { go: ['go', 'You can enter', 'No blocker found in the verified clauses.'], check: ['check', 'Enter — but check the warnings', 'Something already closed or a date is unclear.'], blocked: ['blocked', 'You cannot enter as you are', 'A verified clause rules you out.'] }[plan.verdict];
  const v = $('verdict'); v.className = `verdict ${V[0]}`; v.replaceChildren(document.createTextNode(V[1]), el('small', null, V[2]));
  $('blockers').replaceChildren(...plan.blockers.map((b) => flag('block', b.why, b.quote)));
  $('warnings').replaceChildren(...plan.warnings.map((w) => flag('warn', w.why, w.quote)));
  $('timeline').replaceChildren(...(plan.timeline.length ? plan.timeline.map((t) => {
    const li = el('li', t.past ? 'past' : null); li.append(el('span', `kind ${t.kind}`, t.kind), el('b', null, t.local), document.createTextNode(` — ${t.action}${t.past ? ' (closed)' : ''}`), el('span', 'quote', t.quote)); return li;
  }) : [el('li', null, 'No date with a clear time zone was found.')]));
  $('checklist').replaceChildren(...(plan.checklist.length ? plan.checklist.map((c) => { const li = el('li'); li.append(el('b', null, c.todo), document.createTextNode(c.when ? ` — by ${c.when}` : ''), el('span', 'quote', c.quote)); return li; }) : [el('li', null, 'Nothing left to do before a future deadline.')]));
  const ok = findings.filter((f) => f.verified).length;
  $('tally').textContent = `${ok} verified · ${findings.length - ok} rejected`;
  // One line per (field, quote, verified, source): five countries from one sentence → "Ghana, Kenya, …" under one quote
  const groups = new Map();
  for (const f of findings) {
    const k = `${f.field}|${f.kind || ''}|${f.quote}|${f.verified}|${f.source || ''}`;
    const g = groups.get(k) || { ...f, values: [] };
    if (!(typeof f.value === 'string' && f.value === f.quote)) g.values.push(String(f.value));
    groups.set(k, g);
  }
  $('evidence').replaceChildren(...[...groups.values()].map((f) => {
    const li = el('li'); li.append(el('span', f.verified ? 'ok' : 'no', f.verified ? '✓ ' : '✗ '), el('span', `kind ${f.kind || ''}`, f.field.replace('_', ' ')), document.createTextNode(f.values.length ? ` ${[...new Set(f.values)].join(', ')}` : ''), el('span', 'quote', f.quote)); if (f.source === 'llm') li.append(el('small', null, ' (LLM)')); if (!f.verified) li.append(el('small', 'no', ' — quote not found in the rules, ignored')); return li;
  }));
  $('trace').replaceChildren(...trace.map((t) => el('li', null, `${t.ok ? '✓' : '✗'} ${t.agent} — ${t.ms} ms — ${t.note}`)));
  quiz();
}

// ---- Trust test: real vs invented clauses, judged by the verifier ----
function quiz() {
  if (!last) return;
  const source = $('rules').value, cards = makeRound(source, last.findings);
  let done = 0, right = 0;
  $('quiz-score').textContent = cards.length ? '' : 'Not enough verified clauses for a round.';
  $('quiz').replaceChildren(...cards.map((c) => {
    const li = el('li'); li.append(el('span', 'q', c.text));
    const answer = (saysReal) => {
      const j = judge(source, c, saysReal); done++; if (j.correct) right++;
      li.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      li.append(el('span', j.correct ? 'ok' : 'no', j.correct ? ' ✓ ' : ' ✗ '), el('small', null, j.found ? 'The verifier found this sentence in the rules.' : 'Not in the rules — the verifier would have rejected it.'));
      if (done === cards.length) $('quiz-score').textContent = `${right} / ${cards.length} — Fine Print only acts on sentences it can find.`;
    };
    const a = el('button', null, 'Real'), b = el('button', null, 'Invented'); a.type = b.type = 'button';
    a.addEventListener('click', () => answer(true)); b.addEventListener('click', () => answer(false));
    li.append(a, b); return li;
  }));
}

async function go() {
  $('err').textContent = ''; $('run').disabled = true; $('run').textContent = 'Reading…';
  try {
    const llm = $('key').value.trim() ? { provider: $('provider').value, key: $('key').value.trim(), model: $('model').value.trim(), base: $('base').value.trim() } : null;
    last = await run({ text: $('rules').value, profile: { country: $('country').value, tz: $('tz').value || 'UTC', inPersonOk: $('inperson').checked, now: new Date().toISOString() }, llm });
    render(last);
  } catch (e) { $('err').textContent = String(e.message || e); }
  finally { $('run').disabled = false; $('run').textContent = 'Read the fine print'; }
}

$('run').addEventListener('click', go);
$('quiz-new').addEventListener('click', quiz);
$('ics').addEventListener('click', () => {
  if (!last) return;
  const blob = new Blob([ics(last.plan.timeline, 'Hackathon')], { type: 'text/calendar' });
  const a = el('a'); a.href = URL.createObjectURL(blob); a.download = 'fine-print-deadlines.ics'; a.click(); URL.revokeObjectURL(a.href);
});
