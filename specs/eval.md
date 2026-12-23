# Eval harness (`tests/eval/`)

Status: approved (2026-12-23: real-LLM and scripted benchmark harness on hard web fixtures)
Depends on: `architecture.md`, `interface.md`

## Purpose

Measure end-to-end agent effectiveness and token cost on realistic hard web tasks (dynamic forms,
cross-origin iframes, nested shadow DOM, SPA pushState rerenders, key-event autocomplete, pointer
drag, confirm dialogs, script-opened tabs) using server-side ground-truth verification rather than
self-reported model answers.

## Components

- `tests/eval/fixtures.js`: local HTTP fixture server serving hard task pages on `127.0.0.1` (and
  `localhost` for cross-origin iframe isolation) plus deterministic `POST /submit/<task>` ground-truth
  verifiers.
- `tests/eval/scripted.js`: scripted baseline solutions driving `browserctl` through its HTTP API
  without any LLM API key, verifying all fixtures, ground-truth checkers, and baseline character/CDP
  budgets.
- `tests/eval/run.js`: CLI runner supporting `--scripted` (no key needed) and live LLM evaluation
  (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY` via built-in `fetch`, zero extra npm dependencies),
  reporting `success`, `turns`, `inputTokens`, `outputTokens`, `toolOutputChars`, `cdpCalls`, and
  writing JSON reports under `tests/eval/runs/` (git-ignored).

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| EVH-U01 | unit | eval fixture server serves all hard task pages and validates ground-truth submissions + report formatting | every task page returns 200 HTML, valid submissions pass ground-truth checks, invalid submissions fail, summary table formats metrics cleanly |
