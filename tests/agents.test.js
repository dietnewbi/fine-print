import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findDates, zoneOf, clockOf, usDst } from '../js/agents/time.js';
import { readRules, sentences, excludedCountries, allowedCountries } from '../js/agents/rules.js';
import { verify, locate } from '../js/agents/verify.js';
import { plan, ics } from '../js/agents/plan.js';
import { parseReply, readChunk, chunks, request } from '../js/agents/llm.js';
import { run, timeLLM } from '../js/orchestrator.js';
import { SAMPLES } from '../js/samples.js';

const utc = (s) => findDates(s)[0]?.utc;

test('time — zones, daylight saving, clock forms', () => {
  assert.equal(utc('Deadline: Dec 4, 2026 @ 2:00pm PST'), '2026-12-04T22:00:00.000Z');
  assert.equal(utc('December 7, 2026 (5:00 pm Eastern Time)'), '2026-12-07T22:00:00.000Z');
  assert.equal(utc('July 4, 2026 at 9:00 am PT'), '2026-07-04T16:00:00.000Z');          // PDT in summer
  assert.equal(utc('2026년 12월 7일 @ 2:00pm GMT+9'), '2026-12-07T05:00:00.000Z');
  assert.equal(utc('Registration closes 2027-01-19 23:59:59 UTC'), '2027-01-19T23:59:00.000Z');
  assert.equal(utc('13 December 2026 at 23:59 GMT+3'), '2026-12-13T20:59:00.000Z');
  assert.equal(utc('Winners announced December 18, 2026'), null);                       // no time → no guess
  assert.equal(clockOf('at 12:00 am'), 0); assert.equal(clockOf('in 2026'), null);
  assert.equal(usDst(2026, 2, 8, 3), true); assert.equal(usDst(2026, 10, 1, 3), false);
  assert.equal(zoneOf('KST').offset(), 9);
});

test('reader — sentences keep "/.kiro", countries: exclusions vs whitelists', () => {
  assert.equal(sentences('Repo must contain the /.kiro directory at the root. Next.').length, 2);
  assert.deepEqual(excludedCountries('Open to everyone except residents of Italy, North Korea and Russia.'), ['Italy', 'North Korea', 'Russia']);
  assert.deepEqual(excludedCountries('Open to residents of South Korea aged 19 or older.'), []);
  assert.deepEqual(allowedCountries('Open to residents of South Korea aged 19 or older.'), ['South Korea']);
  const f = readRules(SAMPLES.credits.text);
  const kinds = f.filter((x) => x.field === 'deadline').map((x) => x.kind);
  assert.deepEqual(kinds, ['event', 'submission', 'perk', 'expiry', 'results']);
  assert.ok(f.some((x) => x.field === 'team_max' && x.value === 4));
});

test('verifier — exact quote required, fabricated quote rejected', () => {
  const src = 'Credit requests must be submitted by Tuesday, December 1, 2026 at 12:00 pm Pacific Time.';
  const v = verify(src, [
    { field: 'perk', value: 'credits', quote: 'Credit requests must be submitted by Tuesday,  December 1, 2026' },
    { field: 'perk', value: 'credits', quote: 'Credits are unlimited for everyone.' },
    { field: 'deadline', value: 'January 9, 2027', quote: src },
  ]);
  assert.deepEqual(v.map((x) => x.verified), [true, false, false]);   // 3rd: quote real, but its date isn't in it
  assert.equal(locate(src, 'short'), -1);
});

test('planner — blockers, early perk, missed perk, .ics', () => {
  const now = '2026-11-20T00:00:00Z';
  const mk = (text, profile) => plan(verify(text, readRules(text)), { tz: 'Asia/Seoul', now, ...profile });
  assert.equal(mk(SAMPLES.whitelist.text, { country: 'South Korea' }).verdict, 'blocked');
  assert.equal(mk(SAMPLES.whitelist.text, { country: 'Kenya' }).verdict, 'go');
  assert.equal(mk(SAMPLES.inperson.text, { country: 'South Korea' }).verdict, 'blocked');
  assert.equal(mk(SAMPLES.inperson.text, { country: 'South Korea', inPersonOk: true }).verdict, 'go');
  const c = mk(SAMPLES.credits.text, { country: 'South Korea' });
  assert.equal(c.verdict, 'go');
  assert.ok(c.warnings.some((w) => w.early && /perk/.test(w.why)));
  const late = plan(verify(SAMPLES.credits.text, readRules(SAMPLES.credits.text)), { country: 'South Korea', tz: 'Asia/Seoul', now: '2026-12-02T03:00:00Z' });
  assert.equal(late.verdict, 'check');
  assert.ok(late.warnings.some((w) => w.missed));
  const cal = ics(c.timeline, 'Jam');
  assert.match(cal, /BEGIN:VCALENDAR/); assert.match(cal, /DTSTART:20261201T200000Z/);
});

test('LLM reader — retries 429, fails fast on 401, repairs fenced JSON, schema-filters', async () => {
  const reply = (status, body, headers = {}) => ({ status, ok: status < 300, headers: { get: (k) => headers[k] }, json: async () => body });
  const good = { content: [{ text: '```json\n[{"field":"perk","value":"4,000 credits","quote":"Each entrant may request a one-time allotment"},{"field":"bogus","quote":"xxxxxxxxxx"}]\n```' }] };
  let calls = 0;
  const flaky = async () => (++calls === 1 ? reply(429, {}, { 'retry-after': '0' }) : reply(200, good));
  const out = await readChunk('anthropic', { key: 'k' }, 'text', { fetchFn: flaky, wait: async () => {} });
  assert.equal(calls, 2); assert.equal(out.length, 1); assert.equal(out[0].field, 'perk');
  await assert.rejects(readChunk('anthropic', { key: 'bad' }, 'text', { fetchFn: async () => reply(401, {}), wait: async () => {} }), /401/);
  assert.throws(() => parseReply('sorry, I cannot help'), /no JSON/);
  assert.equal(chunks('a\n\n'.repeat(5000), 1000).every((c) => c.length <= 1000), true);
  assert.match(request('openai', { key: 'k', base: 'http://localhost:11434/v1/' }, 't').url, /^http:\/\/localhost:11434\/v1\/chat\/completions$/);
});

test('orchestrator — LLM failure falls back, LLM fabrications are rejected, deadlines re-timed', async () => {
  const down = async () => ({ status: 503, ok: false, headers: { get: () => null }, json: async () => ({}) });
  const r = await run({ text: SAMPLES.credits.text, profile: { country: 'South Korea', tz: 'Asia/Seoul', now: '2026-11-20T00:00:00Z' }, llm: { provider: 'gemini', key: 'k' }, env: { fetchFn: down, wait: async () => {} } });
  assert.ok(r.trace.some((t) => t.agent === 'Fallback'));
  assert.equal(r.plan.verdict, 'go');
  const lying = async () => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => ({ choices: [{ message: { content: '[{"field":"excluded_country","value":"South Korea","quote":"Residents of South Korea may not enter."}]' } }] }) });
  const r2 = await run({ text: SAMPLES.credits.text, profile: { country: 'South Korea', tz: 'Asia/Seoul', now: '2026-11-20T00:00:00Z' }, llm: { provider: 'openai', key: 'k' }, env: { fetchFn: lying } });
  assert.equal(r2.plan.verdict, 'go');                                  // the hallucinated exclusion never reaches the planner
  assert.ok(r2.findings.some((f) => f.source === 'llm' && !f.verified));
  assert.equal(timeLLM([{ field: 'deadline', value: 'Dec 4, 2026 @ 2:00pm PST', quote: 'x' }])[0].utc, '2026-12-04T22:00:00.000Z');
  await assert.rejects(run({ text: 'too short', profile: {} }), /Paste the full rules/);
});

// ---- Trust test (quiz) ----
import { makeRound, invent, judge, rng } from '../js/agents/quiz.js';

test('trust test: real cards are in the rules, invented cards are not — and the verifier is the judge', async () => {
  const s = SAMPLES[Object.keys(SAMPLES)[0]];
  const r = await run({ text: s.text, profile: { country: 'South Korea', tz: 'Asia/Seoul', inPersonOk: false, now: '2026-12-01T00:00:00Z' } });
  const cards = makeRound(s.text, r.findings, rng(7));
  assert.ok(cards.length >= 4 && cards.length <= 6);
  assert.ok(cards.some((c) => !c.real), 'at least one invented clause');
  for (const c of cards) {
    assert.equal(locate(s.text, c.text) >= 0, c.real, c.text);
    assert.equal(judge(s.text, c, c.real).correct, true);
    assert.equal(judge(s.text, c, !c.real).correct, false);
  }
});

test('invent changes a number, a country or a negation', () => {
  assert.equal(invent('Teams may have up to 4 members.', () => 0), 'Teams may have up to 7 members.');
  assert.notEqual(invent('Residents of Kenya are not eligible.', () => 0.4), 'Residents of Kenya are not eligible.');
  assert.equal(invent('Residents of Kenya are not eligible.', () => 0.9), 'Residents of Kenya are eligible.');
});

test('trust test never shows an invented clause next to its source sentence', async () => {
  for (const s of Object.values(SAMPLES)) {
    const r = await run({ text: s.text, profile: { country: 'South Korea', tz: 'Asia/Seoul', inPersonOk: false, now: '2026-12-01T00:00:00Z' } });
    for (let seed = 1; seed < 20; seed++) {
      const cards = makeRound(s.text, r.findings, rng(seed));
      const shown = new Set(cards.filter((c) => c.real).map((c) => c.text));
      for (const c of cards.filter((x) => !x.real)) assert.ok(!shown.has(c.from), c.from);
    }
  }
});
