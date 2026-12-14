# `evaluate`

Status: approved (2026-12-14: unified `lane` with automatic CDP fallback, closed-shadow-root CDP piercing, `init` `document_start` script, `action` + `wait`, `arg`, `frame`, Web-types serializer, transparent >16 MB chunking)
Depends on: `dom-lane.md`, `targets.md`, `relay.md`, `actions.md`, `errors.md`

## Purpose

Run the agent's JavaScript in the page, with the page's own globals, when no tool fits. Always
available; never refused because a tool exists for the job.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `function` | string | yes | | a JavaScript function, `() => ...`, `async (el, arg) => ...`, or an expression | the code |
| `arg` | any | no | | any JSON value | passed as `(arg) => ...`, or `(el, arg) => ...` when `target` is given |
| `target` | string | no | | ref or selector | element passed as the function's first argument |
| `frame` | integer \| string | no | `0` | frameId (`0`, `2`), frame prefix (`"f2"`), URL substring, or `"all"` | target frame(s); `"all"` runs across all frames |
| `init` | boolean | no | `false` | not with `target`, `frame`, or `lane: "dom"` | register to run at `document_start` in the MAIN world on future loads of this tab |
| `action` | boolean | no | `false` | | run as a serialized tab action and report `outcome` after settle (`settle.md`) |
| `wait` | object | no | none | one `wait_for` condition plus `timeout` | wait after the call (or after `action` settles) (`actions.md`) |
| `timeout` | number | no | `30` | 1 to 300 seconds | how long the code may run, promise included |
| `lane` | string | no | `"auto"` | `"auto"`, `"dom"`, `"cdp"` | `"auto"` runs DOM first and falls back to CDP when needed; `"dom"` forbids CDP; `"cdp"` forces CDP |
| `tab` | integer | no | session's current tab | owned tab | which tab |

The parameter is named `function`, as in playwright-mcp, which agents already know.

## Behaviour

1. Resolve the tab. Refuse `frame: "all"` combined with `target`, `init` combined with `target` or
   `frame`, or `init` with `lane: "dom"` (`INVALID_PARAMS`).
2. `init: true`: registers `function` (with `arg` if provided) via CDP `addInitScript` on the tab
   and pins the attachment under `"init"` until the tab is closed, released, or the session ends, so
   the script runs at `document_start` in every frame of that tab only (never touching unowned user
   tabs). Returns `{ lane: "cdp", registered: true }`.
3. Frame resolution:
   - `"all"`: lists frames, executes in each scriptable frame, and returns `{ lane, frames: [{ frameId, url, value, type, truncated }] }`. Both lanes report reusable Chrome frame IDs, not Playwright array indices.
   - An explicit frame scopes `target` resolution to that document, even when sibling documents contain the same selector.
   - Integer or `"f<N>"`: targets that `frameId` (disambiguating duplicate `about:blank` iframes via a temporary root marker in the CDP lane).
   - Other string: resolves as a URL substring across the tab's frames, throwing `TARGET_NOT_FOUND` when unmatched.
4. Lane execution:
   - **DOM lane** (`lane: "auto"` or `"dom"`): runs via `chrome.userScripts.execute` in the `MAIN`
     world without Chrome's debugging bar. `function` is placed at the top level of the script source
     (no runtime `eval` or `new Function`, bypassing page CSP; wrapper names are not in scope). If
     `target` is given, marks the element in the isolated world and cleans the mark in `finally`.
     Payloads over 16 MB are transparently staged in `globalThis.__bctlChunks[id]` (with a 60 s
     self-cleaning timer), read in 16 MB slices, and deleted immediately.
   - **Automatic CDP fallback** (`lane: "auto"`): if the DOM lane fails with `USER_SCRIPTS_OFF`,
     `PAGE_UNSCRIPTABLE`, or a `target` inside a closed shadow root (`notFoundMark`), automatically
     executes on the CDP lane (`lane: "cdp"` in the result). With `lane: "dom"`, those errors are
     returned directly without attaching the debugger.
   - **CDP lane** (`lane: "cdp"` or fallback): runs through Playwright / CDP in the `MAIN` world
     using the exact same runner and serializer. When `target` is inside a closed shadow root (where
     standard CSS selectors cannot see `[data-bctl-target]`), pierces the closed shadow tree via CDP
     `DOM.performSearch({ includeUserAgentShadowDOM: true })` + `DOM.resolveNode` + `Runtime.callFunctionOn`.
5. Unified serializer (`describe`):
   - JSON primitives as they are; `undefined` as `null` with `type: "undefined"`; `BigInt` as string;
     `Date` as ISO string; `RegExp` as string; `URL` as `href`; `Headers` and `URLSearchParams` as
     plain objects (multi-value keys preserved as arrays); `FormData` as plain object (files as
     `{ __type: "file", name, size, type }`, multi-value keys as arrays); top-level `Blob` as
     `{ __type: "bytes", base64, byteLength, mimeType }` with `type: "bytes"` (nested `Blob` as
     `{ __type: "blob", size, type }`); `ArrayBuffer` and typed arrays (`Uint8Array`, etc.) as
     `{ __type: "bytes", base64, byteLength }` with `type: "bytes"`; `Map` as plain object; `Set` as
     array; `Node` as `{ __type: "node", preview }` with full `outerHTML` and `type: "node"`; `Error`
     as `{ __type: "error", name, message, stack, cause? }`; functions and symbols as descriptions;
     circular references as `"[circular]"` (shared non-cyclic DAG references memoized).
   - Output is always unlimited (`truncated: false`).
6. `action: true` runs inside `daemon.act()`, waiting for the page to settle and returning `outcome`.
   `wait` waits for one `wait_for` condition after evaluation (or after settle) and attaches `waited`
   and `hint`.
7. A thrown error or rejected promise -> `EVAL_ERROR` with the page's message and stack line. Code
   still running after `timeout` -> `TIMEOUT` naming `evaluate` and the limit.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` \| `"cdp"` | yes | which lane ran |
| `value` | any JSON | normal call | the result |
| `type` | string | normal call | `typeof` of the original value, `"node"` for DOM nodes, `"bytes"` for binary buffers |
| `truncated` | boolean | normal call | always `false` (unlimited output) |
| `frames` | `{frameId, url, value, type, truncated}[]` | with `frame: "all"` | per-frame results |
| `registered` | boolean | with `init: true` | `true` when `document_start` script was registered |
| `outcome` | object | with `action: true` | what changed, as in `click` |
| `waited`, `hint` | object \| null, string \| null | with `wait` | `wait` outcome (`actions.md`) |

## Errors

`NO_TAB`, `TAB_NOT_OWNED`, `TAB_CLOSED`, `PAGE_UNSCRIPTABLE`, `REF_NOT_FOUND`,
`TARGET_NOT_FOUND`, `AMBIGUOUS_TARGET`, `INVALID_TARGET`, `EVAL_ERROR`, `USER_SCRIPTS_OFF`,
`TIMEOUT`, `DEBUGGER_CANCELED`, `DEBUGGER_BUSY`, `INVALID_PARAMS`.

## Tool description (what the agent reads)

```text
Run JS in the page: "() => ...", "(arg) => ...", or "(el, arg) => ..." with target. Supports frame (id, "f2", URL substring, "all"), init (document_start), action (settle outcome), wait, and lane ("auto" falls back to CDP when userScripts is off or target is in a closed shadow root).
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| EVAL-U01 | unit | serialization: undefined, node (full `outerHTML`), cycle, deep nesting, Web types (`Headers`, `URLSearchParams`, `URL`, `RegExp`, `FormData`, `Uint8Array`/`ArrayBuffer`, `Map`, `Set`, `BigInt`, `Date`, `Error`), >1 MB string returned whole | `type`, full preview, Web types, `truncated: false` |
| EVAL-U02 | unit | `arg` passed to `(arg) => ...` and `(el, arg) => ...` with `target` | structured arg received in both forms |
| EVAL-U03 | unit | closed shadow root missing mark with no CDP (or `lane: "dom"`) calls `unmark` and throws `EVAL_ERROR`; `USER_SCRIPTS_OFF` when unavailable | unmark called and hint present; `USER_SCRIPTS_OFF` |
| EVAL-U04 | unit | `frame`: integer `frameId`, `"f2"` prefix, URL substring via `dom.frames`, `"all"` returning `{lane, frames}`, missing URL substring | resolved frameId, frames array, `TARGET_NOT_FOUND` |
| EVAL-U05 | unit | transparent IPC chunking reassembles >16 MB staged payload from `__bctlChunks` and cleans up | chunked payload reassembled and staging deleted |
| EVAL-U06 | unit | `lane: "auto"` falls back to CDP on `USER_SCRIPTS_OFF` and closed shadow root; `lane: "dom"` refuses fallback; `init: true` registers tab-scoped `document_start` script; `action: true` + `wait` | `lane: "cdp"` on fallback and `init`; `USER_SCRIPTS_OFF` on `lane: "dom"`; `outcome` and `waited` returned |
| EVAL-E01 | live | `() => document.title` | value |
| EVAL-E13 | live | removed iframe followed by two same-URL children, same selector in all documents | `frame: "all"` returns reusable Chrome frame IDs; an explicit frame with a target never selects the main document or its sibling |
| EVAL-E02 | live | `(el) => el.value` with a ref inside an open shadow root | value; mark removed |
| EVAL-E03 | live | async function resolving after 1 s in a background tab | awaited |
| EVAL-E04 | live | throws, rejects | `EVAL_ERROR` with message |
| EVAL-E05 | live | page with `script-src 'nonce-...'` (no `unsafe-eval`) | works through userScripts |
| EVAL-E06 | live | userScripts off | `lane: "dom"` -> `USER_SCRIPTS_OFF`; default `lane: "auto"` falls back to CDP and works |
| EVAL-E07 | live | reads a page global (`window.__app`) | value (MAIN world) |
| EVAL-E08 | live | `lane: "cdp"`: `() => document.title`, and `(el) => el.id` with a selector | same values through Playwright |
| EVAL-E09 | live | page globals named `result`, `value`, `element`, `mark` | each read back as the page set it |
| EVAL-S01 | site | Facebook and GitHub, `document.title` | value, no debugging bar |
| EVAL-E11 | live | `action: true` with code that clicks a button whose handler adds text after a 0 ms timer | `outcome.domChanged: true`, the text is there when the call returns |
| EVAL-E12 | live | a promise that never settles, `timeout: 1`, in both lanes | `TIMEOUT` naming `evaluate` after about 1 s; the next call on the tab works |
| EVAL-E10 | live | playwright-mcp `evaluate.spec.ts`: `document.title`, an element's style by locator, an object, a cyclic object, the expression `(1+1)`, a thrown error | the values (the cycle as `"[circular]"`); `EVAL_ERROR` with the message |

Not adopted from `evaluate.spec.ts`: the sandboxed page (served with a CSP `sandbox` header the
fixture server does not send) and the count of evaluations (no per-call page instrumentation).

## Edge cases left out

| Case | Why |
| --- | --- |
| Stopping code that is still running after `timeout` | the page's script cannot be interrupted from outside; the call returns and the code finishes on its own (a synchronous loop blocks the page, so the next call reports the page not answering) |

## Open questions

None.
