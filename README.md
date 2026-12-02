# Fine Print

**Read the hackathon rules before they read you.** Paste a competition's official rules; four agents read them for *you* — your country, your time zone — and return a verdict (can I enter?), the blockers, the perks that close *before* the submission deadline, a timeline in your local time, a checklist and an `.ics` calendar. Every claim carries the exact sentence that proves it, and a verifier agent rejects anything whose quote isn't in the source.

**Live demo:** https://dietnewbi.github.io/fine-print/ — no sign-in, no key needed. Press one of the three samples.

## Why

Rules pages are long, and the sentence that costs you the entry is never in the headline:

- A free-credits request window that closed **three days before** the submission deadline.
- A data competition open **only to residents of a short list of countries**.
- A "hackathon" that turns out to be **in-person** in another city.

All three happened to us in one week. Each is one sentence in a 50,000-character page. Fine Print finds that sentence, converts its date to your time zone, and tells you before it's too late.

## How it works

```mermaid
flowchart LR
  T[Rules text] --> R1[Reader · offline<br/>rule-based, always on]
  T --> R2[Reader · LLM<br/>optional, your key]
  R2 -. fails .-> FB[Fallback: offline only]
  R1 --> D[Deadline agent<br/>date + time + zone → UTC]
  R2 --> D
  D --> V[Verifier<br/>quote must appear verbatim]
  V --> P[Planner<br/>verdict · blockers · early perks · timeline · checklist · .ics]
  P --> UI[Result + agent trace]
```

| Agent | File | What it does |
|---|---|---|
| Reader (offline) | `js/agents/rules.js` | Splits text into sentences; extracts eligibility, excluded **and** allowed countries, deliverables, perks, team size, judging weights, in-person requirements and every dated sentence with its kind (perk / registration / submission / event / judging / results). Detects ranges ("Oct 13 – Dec 4") so the opening date isn't mistaken for a deadline. |
| Reader (LLM) | `js/agents/llm.js` | Optional. Anthropic, Gemini or any OpenAI-compatible endpoint (incl. a local Ollama). Chunks long text, asks for a strict JSON array with **verbatim quotes**, repairs fenced replies, filters unknown fields, retries 429/5xx with exponential backoff (honours `Retry-After`), fails fast on other 4xx, times out each call. |
| Deadline | `js/agents/time.js` | Parses "Dec 4, 2026 @ 2:00pm PST", "December 7, 2026 (5:00 pm Eastern Time)", "13 December 2026 at 23:59 GMT+3", "2027-01-19 23:59:59 UTC", "2026년 12월 7일 @ 2:00pm GMT+9"; applies US daylight saving for PT/ET; **never guesses** — a date without a time zone stays unresolved and becomes a warning. LLM-reported dates are re-parsed here, not trusted. |
| Verifier | `js/agents/verify.js` | Normalises whitespace/quotes/case and looks for each quote in the source. A deadline's own date must appear inside its quote. Unverified findings are shown (struck) but never reach the planner. |
| Planner | `js/agents/plan.js` | Your country vs exclusions and whitelists; in-person vs your choice; perks/registration that close before submission; anything already closed; checklist; RFC 5545 calendar with a 1-day alarm. |
| Orchestrator | `js/orchestrator.js` | Runs the agents, times each step, records the trace shown in the UI, and falls back when the LLM path fails. |
| Trust test | `js/agents/quiz.js` | A short game for first-time AI users: four real clauses and two invented ones (one number, country or "not" changed — never shown next to their source). You mark each "real" or "invented"; the verifier, not the card label, gives the answer. |

## Run it

No build step, no dependencies.

```
python -m http.server 8766        # then open http://localhost:8766
npm test                           # Node 20+
```

## Tests

`tests/agents.test.js` covers time-zone and daylight-saving conversion, sentence splitting, exclusion vs whitelist parsing, range detection, verification of real vs fabricated quotes, all planner verdicts on the three samples, `.ics` output, and the LLM path with injected responses: a 429 that succeeds on retry, a 401 that fails fast, a fenced reply, a reply with unknown fields, a 503 that triggers the fallback, and an LLM that **invents** an exclusion of the user's country — which the verifier rejects, so the verdict stays "go".

We also ran the offline reader on a real, 51,000-character hackathon rules page (not included here for copyright reasons): it found the credit-request deadline that closes three days before submission, converted every date to Asia/Seoul correctly, and recognised the registration and submission *periods* as ranges.

## Privacy

There is no server. The rules text never leaves your browser unless you add an LLM key, in which case it goes only to the provider you pick. The key is kept in `sessionStorage` for this tab.

## Built with

Vanilla JavaScript (ES modules), HTML, CSS, Node's built-in test runner. Optional LLM providers: Anthropic, Google Gemini, OpenAI-compatible APIs. Built during the Zyrelyx Global AI Hackathon sprint (Dec 1–7, 2026) with Claude Code as a coding assistant. Sample rules in `js/samples.js` were written for this project.

## License

MIT
