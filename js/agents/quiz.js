// Trust test — a short game for people who are about to trust an AI's reading of the rules for the first time.
// We show six clauses: four real ones the verifier confirmed, two invented by changing a number, a country or a negation.
// The player marks each "real" or "invented"; the answer comes from the same verifier (locate) the planner relies on.
import { locate } from './verify.js';
import { COUNTRIES } from './rules.js';

const IMPORTANT = ['eligibility', 'excluded_country', 'allowed_country', 'in_person', 'deadline', 'perk', 'team_size', 'deliverable'];

/** Small seeded random so a round can be replayed in tests. **Pure.** */
export function rng(seed = 1) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/** Invent a plausible clause from a real one — change a number, swap a country, or flip a negation. Returns null if none applies. **Pure.** */
export function invent(quote, r = Math.random) {
  const tries = [
    (q) => (/\b\d{1,4}\b/.test(q) ? q.replace(/\b(\d{1,4})\b/, (m) => String(Number(m) + (Number(m) > 31 ? 1 : 3))) : null),
    (q) => { const c = COUNTRIES.find((x) => q.includes(x)); if (!c) return null; const others = COUNTRIES.filter((x) => x !== c && !q.includes(x)); return q.replace(c, others[Math.floor(r() * others.length)]); },
    (q) => (/\bnot\b/i.test(q) ? q.replace(/\bnot\s+/i, '') : /\b(is|are|may|must|will)\b/.test(q) ? q.replace(/\b(is|are|may|must|will)\b/, '$1 not') : null),
  ];
  const start = Math.floor(r() * tries.length);
  for (let i = 0; i < tries.length; i++) { const out = tries[(start + i) % tries.length](quote); if (out && out !== quote) return out; }
  return null;
}

/** One round: up to 4 real verified clauses + up to 2 invented ones, shuffled. Invented text is checked to be absent from the source. **Pure.** */
export function makeRound(source, findings = [], r = Math.random) {
  const seen = new Set();
  const pool = findings.filter((f) => f.verified && f.quote && f.quote.length >= 30 && f.quote.length <= 260)
    .sort((a, b) => (IMPORTANT.indexOf(a.field) + 1 || 99) - (IMPORTANT.indexOf(b.field) + 1 || 99))
    .filter((f) => !seen.has(f.quote) && seen.add(f.quote));
  // An invented clause never sits next to the sentence it came from — otherwise the round is a spot-the-difference.
  const fake = [], used = new Set();
  for (const f of pool) {
    if (fake.length >= 2) break;
    const t = invent(f.quote, r);
    if (t && locate(source, t) < 0) { fake.push({ text: t, real: false, from: f.quote }); used.add(f.quote); }
  }
  const real = pool.filter((f) => !used.has(f.quote)).slice(0, 4);
  const cards = [...real.map((f) => ({ text: f.quote, real: true })), ...fake];
  for (let i = cards.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [cards[i], cards[j]] = [cards[j], cards[i]]; }
  return cards;
}

/** Judge one answer with the verifier itself (not with the card's label). **Pure.** */
export function judge(source, card, saysReal) {
  const found = locate(source, card.text) >= 0;
  return { correct: saysReal === found, found };
}
