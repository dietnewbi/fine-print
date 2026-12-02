// Reader agent (LLM) — optional. Runs only when the user pastes their own API key (kept in this tab, never stored server-side;
// there is no server). Long rules are read in chunks; each call asks for findings with VERBATIM quotes in a strict JSON shape.
// Failure handling: per-call timeout, exponential backoff on 429/5xx, JSON repair + schema check, and the orchestrator falls
// back to the offline reader if every attempt fails. The verifier then checks every quote against the source.

export const FIELDS = ['deadline', 'eligibility', 'excluded_country', 'deliverable', 'perk', 'in_person', 'team_max', 'judging', 'originality', 'format'];
export const KINDS = ['perk', 'registration', 'submission', 'event', 'judging', 'results', 'date'];

export const PROMPT = `You read hackathon / competition rules for a participant.
Return ONLY a JSON array. Each item: {"field": one of ${JSON.stringify(FIELDS)}, "kind": (deadlines only) one of ${JSON.stringify(KINDS)}, "value": short normalised value, "quote": the EXACT sentence from the text that proves it, copied character for character}.
Rules: never invent; if the text does not say it, leave it out. For deadlines, "value" is the date/time exactly as written (with its time zone). For excluded_country, one item per country. "quote" must be verbatim — it will be machine-checked against the text.`;

/** Split long text into ≤ max-char chunks on paragraph boundaries. **Pure.** */
export function chunks(text = '', max = 12000) {
  const out = []; let cur = '';
  for (const p of text.split(/\n{2,}/)) {
    if ((cur + '\n\n' + p).length > max && cur) { out.push(cur); cur = ''; }
    cur = cur ? `${cur}\n\n${p}` : p;
    while (cur.length > max) { out.push(cur.slice(0, max)); cur = cur.slice(max); }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** Model reply → findings array (tolerates code fences / prose around the JSON) with schema check. **Pure.** */
export function parseReply(text = '') {
  const s = String(text);
  const a = s.indexOf('['), b = s.lastIndexOf(']');
  if (a < 0 || b <= a) throw new Error('no JSON array in reply');
  const arr = JSON.parse(s.slice(a, b + 1));
  if (!Array.isArray(arr)) throw new Error('reply is not an array');
  return arr.filter((x) => x && FIELDS.includes(x.field) && typeof x.quote === 'string' && x.quote.length >= 8)
    .map((x) => ({ field: x.field, kind: x.field === 'deadline' ? (KINDS.includes(x.kind) ? x.kind : 'date') : undefined, value: x.field === 'team_max' ? Number(x.value) : x.field === 'in_person' ? true : String(x.value ?? ''), quote: x.quote, source: 'llm' }));
}

/** Provider → { url, headers, body, pick(json) }. **Pure.** */
export function request(provider, { key, model, base }, text) {
  const user = `${PROMPT}\n\n--- RULES TEXT ---\n${text}`;
  if (provider === 'anthropic') return {
    url: 'https://api.anthropic.com/v1/messages',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
    body: { model: model || 'claude-haiku-5-5', max_tokens: 4000, messages: [{ role: 'user', content: user }] },
    pick: (j) => (j.content || []).map((c) => c.text || '').join(''),
  };
  if (provider === 'gemini') return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model || 'gemini-2.5-flash')}:generateContent?key=${encodeURIComponent(key)}`,
    headers: { 'content-type': 'application/json' },
    body: { contents: [{ role: 'user', parts: [{ text: user }] }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } },
    pick: (j) => (((j.candidates || [])[0] || {}).content?.parts || []).map((p) => p.text || '').join(''),
  };
  // any OpenAI-compatible endpoint (OpenAI, OpenRouter, a local Ollama / LM Studio server …)
  return {
    url: `${(base || 'https://api.openai.com/v1').replace(/\/+$/, '')}/chat/completions`,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: { model: model || 'gpt-4o-mini', temperature: 0, messages: [{ role: 'user', content: user }] },
    pick: (j) => ((j.choices || [])[0] || {}).message?.content || '',
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * One chunk → findings, with timeout + retries. `fetchFn` is injectable for tests.
 * Retries on network errors, 429 and 5xx (honours Retry-After), up to `tries` attempts; 4xx other than 429 fail fast.
 */
export async function readChunk(provider, opts, text, { fetchFn = fetch, tries = 3, timeoutMs = 45000, log = () => {}, wait = sleep } = {}) {
  const req = request(provider, opts, text);
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
      let r;
      try { r = await fetchFn(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: ctl.signal }); } finally { clearTimeout(t); }
      if (r.status === 429 || r.status >= 500) {
        const ra = Number(r.headers?.get?.('retry-after')) || 0;
        last = new Error(`HTTP ${r.status}`); log(`attempt ${i + 1}: HTTP ${r.status} — backing off`);
        await wait(ra ? ra * 1000 : 800 * 2 ** i); continue;
      }
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { fatal: true });
      return parseReply(req.pick(await r.json()));
    } catch (e) {
      last = e;
      if (e.fatal) throw e;
      log(`attempt ${i + 1}: ${e.name === 'AbortError' ? 'timeout' : e.message}`);
      if (i < tries - 1) await wait(800 * 2 ** i);
    }
  }
  throw last || new Error('LLM failed');
}

/** Whole text → findings from every chunk. */
export async function readWithLLM(provider, opts, text, env = {}) {
  const all = [];
  for (const c of chunks(text)) all.push(...await readChunk(provider, opts, c, env));
  return all;
}
