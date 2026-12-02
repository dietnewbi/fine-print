// Reader agent (offline) — splits rules text into sentences and pulls out the facts a participant can't afford to miss.
// Every finding carries the exact sentence it came from (`quote`), so the verifier can prove it against the source.
// No network, no key: this is the agent judges can run instantly, and the fallback when an LLM call fails.
import { findDates } from './time.js';

/** Text → sentences with their start index (keeps bullet lines separate). **Pure.** */
export function sentences(text = '') {
  const out = [];
  // A dot only ends a sentence when whitespace (or the end) follows — "/.kiro", "v1.2", "e.g.x" stay inside
  const re = /(?:[^.!?\n]|[.!?](?!\s|$))+(?:[.!?]+(?=\s|$)|\n|$)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const s = m[0].trim();
    if (s.length > 3) out.push({ text: s, index: m.index + m[0].indexOf(s) });
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return out;
}

const KIND_OF_DATE = [
  ['expiry', /expire|expiry|expiration|must be (redeemed|used) by|valid until/i],
  ['perk',/credit|voucher|promo|coupon|free (trial|access)|request (form|access)/i],
  ['registration', /regist|sign[- ]?up|entry deadline|join|enrol|apply|application|team (merger|formation)|teams? must be formed/i],
  ['results', /winners?|results?|announc|notified/i],
  ['submission', /submi|deadline|closes|due|upload|final (entry|version)/i],
  ['judging', /judg|evaluat|review/i],
  ['event', /kick[- ]?off|start|opens?|begin|livestream|workshop|runs|held|takes place/i],
];

export const COUNTRIES = ['Afghanistan', 'Algeria', 'Angola', 'Antarctica', 'Argentina', 'Australia', 'Belarus', 'Benin', 'Botswana', 'Brazil', 'Burkina Faso', 'Cameroon', 'Canada', 'China', 'Crimea', 'Cuba', "Côte d'Ivoire", 'Djibouti', 'Donetsk', 'Egypt', 'Ethiopia', 'France', 'Germany', 'Ghana', 'India', 'Indonesia', 'Iran', 'Iraq', 'Italy', 'Japan', 'Kazakhstan', 'Kenya', 'Luhansk', 'Malawi', 'Mexico', 'Morocco', 'Mozambique', 'Myanmar', 'Namibia', 'Nigeria', 'North Korea', 'Pakistan', 'Philippines', 'Quebec', 'Russia', 'Rwanda', 'Saudi Arabia', 'Senegal', 'Singapore', 'Somalia', 'South Africa', 'South Korea', 'Korea', 'Spain', 'Sudan', 'Syria', 'Tanzania', 'Tunisia', 'Turkey', 'Uganda', 'Ukraine', 'United Arab Emirates', 'UAE', 'United Kingdom', 'United States', 'Venezuela', 'Vietnam', 'Western Sahara', 'Zambia', 'Zimbabwe'];

const COUNTRY_RE = (c) => new RegExp(`(^|[^A-Za-z])${c.replace(/ /g, '\\s+').replace(/'/g, "['’]")}([^A-Za-z]|$)`, 'i');

/** One sentence → countries named as the ONLY ones allowed (whitelist), e.g. "open only to residents of Kenya, Nigeria …". **Pure.** */
export function allowedCountries(sentence = '') {
  if (!/(open|available|restricted|limited) (only )?to (citizens|residents|nationals)|only (citizens|residents|nationals) of|eligible countries|must (reside|be resident) in/i.test(sentence)) return [];
  if (/except|excluded|not eligible|void/i.test(sentence)) return [];
  const hits = COUNTRIES.filter((c) => COUNTRY_RE(c).test(sentence));
  return hits.filter((c) => !(c === 'Korea' && hits.some((h) => /(north|south) korea/i.test(h))));
}

const RULES = [
  ['eligibility', /eligib|open to|residents? of|void where|age of majority|must be (at least|\d+)|students? only|employees? of|not eligible|excluded|except for/i],
  ['deliverable', /must (submit|include|provide|contain)|submission must|required:? |video|demo (link|url)|repositor|\brepo\b|readme|license|\.kiro|slide|deck|notebook|write-?up/i],
  ['perk', /credits?\b|free (trial|tier|access)|promo code|voucher|coupon|api key will be|request (form|access)/i],
  ['format', /in[- ]person|on[- ]site|venue|attend(ance)?|online|virtual|remote/i],
  ['team', /teams? of (up to )?\d+|up to \d+ (members|participants)|individuals? (or|and) teams?|team size/i],
  ['judging', /\d{1,3}\s*%|judging criteria|scored|rubric|weighted/i],
  ['originality', /new(ly)? (created|built|developed)|pre-?existing|during the (submission|sprint|hackathon) (period|window)|starter|boiler ?plate/i],
];

/** One sentence → excluded country names it lists (only when the sentence talks about exclusion). **Pure.** */
export function excludedCountries(sentence = '') {
  // "residents of" alone is not an exclusion — "Open to residents of South Korea" is a whitelist (allowedCountries)
  if (!/except|excluded|not eligible|not open to|void|prohibit|sanction/i.test(sentence)) return [];
  const hits = COUNTRIES.filter((c) => COUNTRY_RE(c).test(sentence));
  // "North Korea" listed → don't also report plain "Korea"
  return hits.filter((c) => !(c === 'Korea' && hits.some((h) => /(north|south) korea/i.test(h))));
}

/**
 * Rules text → findings [{ field, value, quote, index, utc? }]. Dates carry their absolute UTC time when the text gives a zone.
 * **Pure.**
 */
export function readRules(text = '') {
  const found = [];
  const sents = sentences(text);
  const dates = findDates(text);
  for (const s of sents) {
    // A bare heading ("Eligibility.") proves nothing — only real sentences become findings
    if (s.text.split(/\s+/).length >= 3) for (const [field, re] of RULES) if (re.test(s.text)) found.push({ field, value: s.text, quote: s.text, index: s.index });
    for (const c of excludedCountries(s.text)) found.push({ field: 'excluded_country', value: c, quote: s.text, index: s.index });
    for (const c of allowedCountries(s.text)) found.push({ field: 'allowed_country', value: c, quote: s.text, index: s.index });
    const tm = /teams? of (?:up to )?(\d+)|up to (\d+) (?:members|participants)/i.exec(s.text);
    if (tm) found.push({ field: 'team_max', value: Number(tm[1] || tm[2]), quote: s.text, index: s.index });
    if (/in[- ]person|on[- ]site|must attend|at the venue/i.test(s.text) && !/not (required|necessary)|no in[- ]person|online/i.test(s.text)) found.push({ field: 'in_person', value: true, quote: s.text, index: s.index });
  }
  // Ranges — "October 13, 2026 (8:30 am PT) – December 4, 2026 (2:00 pm PT)": the first date of a range is when it OPENS
  const starts = new Set();
  for (let i = 0; i + 1 < dates.length; i++) {
    const between = text.slice(dates[i].index, dates[i + 1].index);
    if (between.length < 90 && /\s(–|—|-|to|through|thru|until|till)\s+(\w+day,?\s+)?$/i.test(between.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').replace(/^.*?\d{4}/, ' '))) starts.add(dates[i].index);
  }
  for (const d of dates) {
    const s = sents.find((x) => d.index >= x.index && d.index < x.index + x.text.length) || { text: d.text, index: d.index };
    if (starts.has(d.index)) { found.push({ field: 'deadline', kind: 'event', value: d.text, utc: d.utc, zone: d.zone, quote: s.text, index: s.index, opens: true }); continue; }
    // "… begins on Nov 1 … and ends on Dec 4 …": the words just before THIS date decide (start vs end), then the sentence
    const near = s.text.slice(Math.max(0, d.index - s.index - 40), d.index - s.index);
    const kind = /\b(begins?|starts?|opens?|from)\b[^,;]*$/i.test(near) && !/\b(ends?|closes?|until|by|deadline)\b[^,;]*$/i.test(near) ? 'event'
      : (KIND_OF_DATE.find(([, re]) => re.test(s.text)) || ['date'])[0];
    found.push({ field: 'deadline', kind, value: d.text, utc: d.utc, zone: d.zone, quote: s.text, index: s.index });
  }
  return found;
}
