// Planner agent — turns verified findings into a decision for one participant: can I enter, what blocks me,
// and which dates come first in MY time zone. It only ever reads verified findings.
import { local } from './time.js';

const KIND_ORDER = { perk: 0, registration: 1, submission: 2, expiry: 3, event: 4, judging: 5, results: 6, date: 7 };
const ACTION = {
  perk: 'Claim the participant perk (credits / free access)',
  expiry: 'Use / redeem the perk before it expires',
  registration: 'Register / join',
  submission: 'Submit',
  event: 'Event',
  judging: 'Judging',
  results: 'Results announced',
  date: 'Date mentioned',
};

/**
 * @param findings verified findings from verify()
 * @param profile { country: 'South Korea', tz: 'Asia/Seoul', inPersonOk: false, now: ISO }
 * @returns { verdict, blockers, warnings, timeline, checklist }
 * **Pure.**
 */
export function plan(findings = [], profile = {}) {
  const { country = '', tz = 'UTC', inPersonOk = false, now = new Date().toISOString() } = profile;
  const ok = findings.filter((f) => f.verified);
  const blockers = [], warnings = [];

  const me = country.toLowerCase();
  const myCountryHit = ok.find((f) => f.field === 'excluded_country' && me && (
    f.value.toLowerCase() === me || (me === 'south korea' && f.value === 'Korea') || (me.endsWith(f.value.toLowerCase()) && !/north/.test(f.value.toLowerCase()))));
  if (myCountryHit) blockers.push({ why: `Residents of ${myCountryHit.value} are excluded`, quote: myCountryHit.quote });
  // Whitelist ("open only to residents of …"): if the rules name allowed countries and mine isn't one of them, I'm out.
  const allowed = ok.filter((f) => f.field === 'allowed_country');
  const same = (v) => v.toLowerCase() === me || (me === 'south korea' && v === 'Korea');
  if (me && allowed.length && !allowed.some((f) => same(f.value))) blockers.push({ why: `Only residents of ${[...new Set(allowed.map((f) => f.value))].join(', ')} may enter — ${country} is not on the list`, quote: allowed[0].quote });

  const inPerson = ok.find((f) => f.field === 'in_person');
  if (inPerson && !inPersonOk) blockers.push({ why: 'Requires in-person attendance', quote: inPerson.quote });

  const dated = ok.filter((f) => f.field === 'deadline');
  for (const f of dated.filter((d) => !d.utc && ['perk', 'registration', 'submission'].includes(d.kind))) warnings.push({ why: `Date without a clear time or time zone: "${f.value}" — ask the organiser before you rely on it`, quote: f.quote });

  const timeline = dated.filter((d) => d.utc).map((d) => ({ kind: d.kind, utc: d.utc, local: local(d.utc, tz), past: d.utc < now, action: ACTION[d.kind] || ACTION.date, quote: d.quote }))
    .sort((a, b) => a.utc.localeCompare(b.utc) || (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9));

  const submit = timeline.filter((t) => t.kind === 'submission').at(-1);
  for (const t of timeline.filter((x) => !x.past && (x.kind === 'perk' || x.kind === 'registration') && submit && x.utc < submit.utc)) {
    warnings.push({ why: `${t.action} closes ${t.local} — before the submission deadline (${submit.local})`, quote: t.quote, early: true });
  }
  for (const t of timeline.filter((x) => x.past && (x.kind === 'perk' || x.kind === 'registration'))) {
    warnings.push({ why: `${t.action} already closed (${t.local})`, quote: t.quote, missed: true });
  }

  const checklist = [];
  for (const t of timeline.filter((x) => !x.past && ['perk', 'registration', 'submission', 'expiry'].includes(x.kind))) checklist.push({ when: t.local, utc: t.utc, todo: t.action, quote: t.quote });
  for (const f of ok.filter((x) => x.field === 'deliverable' && !/\boptional\b|not required|may (also )?include/i.test(x.quote))) checklist.push({ when: submit ? submit.local : '', utc: submit ? submit.utc : '', todo: `Prepare: ${f.value}`, quote: f.quote });

  // No submission AND no registration deadline found → we can't tell you when to act → "check"
  const actionable = timeline.some((t) => t.kind === 'submission' || t.kind === 'registration');
  const verdict = blockers.length ? 'blocked' : warnings.some((w) => w.missed) || (!actionable && dated.length) ? 'check' : 'go';
  return { verdict, blockers, warnings, timeline, checklist };
}

/** checklist/timeline → an .ics calendar (one event per future dated item). **Pure.** */
export function ics(timeline = [], title = 'Hackathon') {
  const stamp = (iso) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s) => String(s).replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const ev = timeline.filter((t) => !t.past).map((t, i) => [
    'BEGIN:VEVENT', `UID:fine-print-${i}-${stamp(t.utc)}@fineprint`, `DTSTAMP:${stamp(new Date(0).toISOString())}`,
    `DTSTART:${stamp(t.utc)}`, `DTEND:${stamp(t.utc)}`, `SUMMARY:${esc(`${title}: ${t.action}`)}`, `DESCRIPTION:${esc(t.quote)}`,
    'BEGIN:VALARM', 'TRIGGER:-P1D', 'ACTION:DISPLAY', `DESCRIPTION:${esc(t.action)}`, 'END:VALARM', 'END:VEVENT'].join('\r\n'));
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fine Print//EN', ...ev, 'END:VCALENDAR'].join('\r\n') + '\r\n';
}
