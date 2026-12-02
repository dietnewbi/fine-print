// Deadline agent — finds dates with times and time zones in rules text and converts them to absolute UTC instants.
// Pure functions only: they run in the browser and under `node --test`.

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/**
 * Time-zone words → offset rule. Numbers are fixed offsets in hours; "us-*" follow US daylight saving.
 * Order matters: longer phrases first.
 */
const ZONES = [
  [/pacific (standard |daylight )?time|\bP[SD]?T\b/i, 'us-pacific'],
  [/eastern (standard |daylight )?time|\bE[SD]?T\b/i, 'us-eastern'],
  [/central (standard |daylight )?time|\bC[SD]T\b/i, 'us-central'],
  [/mountain (standard |daylight )?time|\bM[SD]T\b/i, 'us-mountain'],
  [/\b(UTC|GMT)\s*([+\-−]\s*\d{1,2})(?::?(\d{2}))?/i, 'offset'],
  [/\b(UTC|GMT)\b|coordinated universal time/i, 0],
  [/\bKST\b|korea standard time/i, 9],
  [/\bJST\b|japan standard time/i, 9],
  [/\bCEST\b/i, 2], [/\bCET\b/i, 1], [/\bBST\b/i, 1], [/\bIST\b/i, 5.5], [/\bSGT\b/i, 8], [/\bAEDT\b/i, 11], [/\bAEST\b/i, 10],
];

/** US daylight saving: second Sunday of March 02:00 → first Sunday of November 02:00 local. **Pure.** */
export function usDst(y, m, d, h = 12) {
  const nthSunday = (month, n) => { const first = new Date(Date.UTC(y, month, 1)).getUTCDay(); return 1 + ((7 - first) % 7) + 7 * (n - 1); };
  const start = nthSunday(2, 2), end = nthSunday(10, 1);
  if (m < 2 || m > 10) return false;
  if (m > 2 && m < 10) return true;
  if (m === 2) return d > start || (d === start && h >= 2);
  return d < end || (d === end && h < 2);
}

const US_STD = { 'us-pacific': -8, 'us-mountain': -7, 'us-central': -6, 'us-eastern': -5 };

/** Zone text (e.g. "PST", "Eastern Time", "GMT+9") → { label, offset(y,m,d,h) } or null. **Pure.** */
export function zoneOf(text = '') {
  for (const [re, rule] of ZONES) {
    const m = re.exec(text);
    if (!m) continue;
    if (rule === 'offset') {
      const sign = /[-−]/.test(m[2]) ? -1 : 1;
      const h = Number(m[2].replace(/[^\d]/g, '')), min = Number(m[3] || 0);
      const off = sign * (h + min / 60);
      return { label: m[0].replace(/\s+/g, ''), offset: () => off };
    }
    if (typeof rule === 'number') return { label: m[0], offset: () => rule };
    // "PST"/"EST" = standard time, "PDT"/"EDT" = daylight time, "PT"/"Pacific Time" = whatever the calendar says.
    const word = m[0].toUpperCase();
    if (/^[PECM]ST$/.test(word)) return { label: word, offset: () => US_STD[rule] };
    if (/^[PECM]DT$/.test(word)) return { label: word, offset: () => US_STD[rule] + 1 };
    return { label: m[0], offset: (y, mo, d, h) => US_STD[rule] + (usDst(y, mo, d, h) ? 1 : 0) };
  }
  return null;
}

/** "5:00 pm" / "14:00" / "2pm" / "11:59:59 PM" → minutes after midnight, or null. **Pure.** */
export function clockOf(text = '') {
  const m = /\b(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(a\.?m\.?|p\.?m\.?)?(?![\d/])/i.exec(text);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]); const min = Number(m[2] || 0); const ap = (m[3] || '').toLowerCase().replace(/\./g, '');
  if (h > 23 || min > 59) return null;
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h * 60 + min;
}

// Date shapes: "December 7, 2026" · "Dec 4, 2026" · "7 December 2026" · "2026-12-07" · "2026년 12월 7일"
const DATE_RES = [
  [/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/gi, (m) => [Number(m[3]), MONTHS[m[1].toLowerCase().slice(0, 3)], Number(m[2])]],
  [/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})/gi, (m) => [Number(m[3]), MONTHS[m[2].toLowerCase().slice(0, 3)], Number(m[1])]],
  [/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => [Number(m[1]), Number(m[2]) - 1, Number(m[3])]],
  [/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/g, (m) => [Number(m[1]), Number(m[2]) - 1, Number(m[3])]],
];

/**
 * Every date in the text, with the clock time and zone found right after it (same sentence, ≤ 90 chars)
 * or just before it. Returns [{ index, text, y, m, d, minutes|null, zone|null, utc|null }];
 * utc is an ISO string only when date + time + zone are all present — no guessing.
 * **Pure.**
 */
export function findDates(text = '') {
  const out = [];
  for (const [re, parse] of DATE_RES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const [y, mo, d] = parse(m);
      if (mo == null || d < 1 || d > 31) continue;
      const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 90).split(/[.;\n](?:\s|$)/)[0];
      const head = (text.slice(Math.max(0, m.index - 30), m.index).split(/[.;\n]/).pop()) || '';
      const minutes = clockOf(tail) ?? clockOf(head);
      const zone = zoneOf(tail) || zoneOf(head);
      let utc = null;
      if (minutes != null && zone) {
        const h = Math.floor(minutes / 60), mi = minutes % 60;
        utc = new Date(Date.UTC(y, mo, d, h, mi) - zone.offset(y, mo, d, h) * 3600 * 1000).toISOString();
      }
      out.push({ index: m.index, text: (m[0] + tail).trim(), y, m: mo, d, minutes, zone: zone && zone.label, utc });
    }
  }
  out.sort((a, b) => a.index - b.index);
  return out.filter((x, i) => !(i > 0 && Math.abs(out[i - 1].index - x.index) < 3));
}

/** UTC ISO → "Mon 7 Dec 2026, 14:00 (Asia/Seoul)" in the user's zone. */
export function local(utc, tz = 'UTC') {
  if (!utc) return '';
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${f.format(new Date(utc))} (${tz})`;
}
