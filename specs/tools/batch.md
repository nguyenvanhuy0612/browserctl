# `batch`

Status: approved (2026-12-23: run a sequence of tool steps in one call with verbatim eval quoting)
Depends on: `interface.md`, `sessions.md`, `errors.md`

## Purpose

Execute multiple predictable tool steps in a single round trip, stopping at the first failed step.
Accepts either structured JSON `steps` (`[{tool, params}]`) or compact newline-separated `commands`
lines (with verbatim backslash preservation for `evaluate` / `eval` so JavaScript regexes and
escapes like `\n`, `\d`, `\u00a0` are not corrupted).

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `steps` | `{tool: string, params?: object}[]` | no | | 1 to 50 items; mutually exclusive with `commands` | structured tool steps to run in order |
| `commands` | string | no | | non-empty multi-line command string; mutually exclusive with `steps` | compact line-per-step DSL (`click e5`, `type #email "a@b.c"`, `evaluate "() => /\\d+/.test(document.title)"`, etc.) |
| `tab` | integer | no | session's current tab | owned tab | default `tab` passed to steps that accept `tab` and omit it |

## Behaviour

1. Require exactly one of `steps` or `commands` (`INVALID_PARAMS` if neither or both). Refuse
   nested `batch` calls (`INVALID_PARAMS`).
2. When `commands` is given, parse every non-blank, non-`#` line upfront before running step 1 so a
   syntax/quoting error runs nothing:
   - Double-quoted and single-quoted arguments decode JSON escapes, **except** for `evaluate` /
     `eval` where backslashes are preserved verbatim (only the enclosing quote's own escape is
     decoded, keeping JS escapes such as `\d`, `\n`, `\u00a0` intact).
   - Balanced brackets (`(...)`, `[...]`, `{...}`) keep Playwright locators and JSON objects as a
     single token even with spaces inside.
   - Supported line shorthands map directly to registered tools: `navigate`/`goto <url>`,
     `click <target>`, `hover <target>`, `drag <source> <target>`, `type <target> "<text>"`,
     `press_key`/`press <key> [<target>]`, `scroll <to|target>`, `wait_for`/`wait <seconds|text>`,
     `snapshot`, `read`, `get <what> <target>`, `evaluate`/`eval "<fn>"`, `pdf [<path>]`, or any
     `<tool> <json-object>`.
3. Execute steps sequentially under the calling session (injecting top-level `tab` when the step's
   tool accepts `tab` and the step omitted it).
4. Stop immediately on the first step that returns `ok: false`. Return `{ ok: true, results,
   completed, total }` when every step succeeds, or `{ ok: true, results, completed, total, failed:
   { index, tool, error } }` when a step fails after earlier steps ran (so the agent sees exactly
   what succeeded and where it stopped; if step 1 fails before any work ran, still returns
   `failed: { index: 0, tool, error }` with `completed: 0`).

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `completed` | integer | yes | number of steps that succeeded |
| `total` | integer | yes | total parsed steps |
| `results` | `{index, tool, ok, result?, error?}[]` | yes | per-step results up to the stopping point |
| `failed` | `{index, tool, error}` | when a step fails | first failing step |

## Errors

`INVALID_PARAMS` when neither or both of `steps`/`commands` are provided, `commands` fails to
parse, an unknown tool or nested `batch` is requested. Individual step failures are reported in
`results` and `failed`.

## Tool description (what the agent reads)

```text
Run multiple tool steps in one call, stopping at the first error. Pass steps: [{tool, params}] or newline commands (e.g. click e5, type #q "hi", eval "() => /\d+/").
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| BAT-U01 | unit | `commands` parser: quoted strings, balanced locator tokens, `#` comments, verbatim backslashes in `evaluate`/`eval` (`\d`, `\n`, `\u00a0`), unbalanced quotes/brackets error before running | exact tokens and JS strings preserved verbatim; parse error returns `INVALID_PARAMS` without running any step |
| BAT-U02 | unit | `batch` with structured `steps`, top-level `tab` forwarding, stopping on first failing step, refusing nested `batch` | stops on failure with `completed` and `failed`; rejects nested `batch` with `INVALID_PARAMS` |
| BAT-E01 | live | multi-step `commands` batch (`navigate`, `type`, `click`, `evaluate` with `\d+` regex) on fixture page in a single call | all steps succeed in one tool call and regex evaluates intact in the page |

## Edge cases left out

| Case | Why |
| --- | --- |
| Parallel execution of steps inside one `batch` | actions on a tab are serialized by design (`sessions.md`) |

## Open questions

None.
