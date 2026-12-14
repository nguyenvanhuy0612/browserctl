# `console`

Status: approved (2026-12-14: passive `document_start` ring buffer, capture-phase resource errors, stack traces, `docId` navigation safety, `lane` with CDP fallback/merge)
Depends on: `architecture.md`, `dom-lane.md`, `sessions.md`, `errors.md`

## Purpose

Read or clear console messages, uncaught exceptions (with stack traces), resource load errors,
unhandled promise rejections, and Content Security Policy violations from an owned tab.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `levels` | string[] | no | all | `error`, `warn`, `info`, `log`, `debug`, `exception`, `csp` | filter by message level |
| `filter` | string | no | | substring or `/regex/` | match message text or URL |
| `clear` | boolean | no | `false` | | clear stored console messages for the tab |
| `lane` | string | no | `"auto"` | `"auto"`, `"dom"`, `"cdp"` | `"auto"` reads DOM (merging CDP if attached, falling back to CDP if unscriptable); `"dom"` forbids CDP; `"cdp"` enables CDP `Runtime` + `Log` |
| `tab` | integer | no | current tab | owned tab | which tab |

Unknown parameters are refused with `INVALID_PARAMS`, naming the valid ones.

## Behaviour

1. `extension/runtime/console-shim.js` runs in the `MAIN` world at `document_start` in every frame.
   It passively wraps `console.log`, `console.info`, `console.warn`, `console.error`, `console.debug`
   (always calling the original method) and listens for `window` `error` (in the capture phase, so
   both uncaught JS exceptions with stack traces and `<script>`/`<img>`/`<link>` load failures are
   captured), `window` `unhandledrejection`, and `document` `securitypolicyviolation`. Entries live
   in a 500-entry closure ring buffer tagged with a per-document `docId` (zero DOM writes, zero side
   effects on unowned tabs) and are read/cleared via a synchronous `CustomEvent` bridge.
2. When CDP is attached on the tab (or `lane: "cdp"` is requested, or `lane: "auto"` falls back on
   `PAGE_UNSCRIPTABLE`), the CDP lane collects `Runtime.consoleAPICalled`, `Runtime.exceptionThrown`,
   and `Log.entryAdded` (re-enabling `Log.enable` automatically across idle re-attaches).
3. When `clear: true`, the daemon clears the DOM-lane buffers across frames, clears any CDP-lane
   buffer (unless `lane: "dom"`), resets the tab's unified sequence map, and returns
   `{ lane, messages: [], total: 0, cleared: true }`.
4. Otherwise, the daemon reads DOM-lane entries across all frames, merges CDP-lane entries when
   applicable (deduplicating identical `(level, text)` entries within 500 ms and keying monotonic
   `seq` by `(source, frameId, docId, seq)` so navigations never collide), filters by `levels` and
   `filter`, and returns `{ lane, messages, total }`.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` \| `"cdp"` | yes | `cdp` when CDP is used/attached, else `dom` |
| `messages` | `{seq, level, text, url?, line?, at, source}[]` | yes | filtered console entries |
| `total` | integer | yes | count of matching messages |
| `cleared` | boolean | when `clear: true` | `true` after clearing |

## Errors

| Code | When | `hint` text |
| --- | --- | --- |
| `INVALID_PARAMS` | invalid `levels`, bad `/regex/` in `filter`, or unknown parameter | default `INVALID_PARAMS` hint or regex hint |
| `NO_TAB` | no current tab | default `NO_TAB` hint |
| `TAB_NOT_OWNED` | `tab` belongs to another session or is unowned | default `TAB_NOT_OWNED` hint |
| `TAB_CLOSED` | tab is gone | default `TAB_CLOSED` hint |
| `PAGE_UNSCRIPTABLE` | `lane: "dom"` (or no CDP available) on an unscriptable page | default `PAGE_UNSCRIPTABLE` hint |

## Tool description (what the agent reads)

```text
Read or clear console logs, exceptions, resource load errors, and CSP violations from a tab. Default lane "auto" runs without the debugger (merging CDP Log/Runtime if attached) and falls back to CDP on unscriptable pages.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| CON-E01 | live | log from a real page, filter and clear | expected message, empty after clear |
| CON-U01 | unit | DOM-lane `console` with `levels` and `filter` (substring and `/regex/`) | exact filtered messages, `total`, `lane: "dom"` |
| CON-U02 | unit | `clear: true` on a tab with DOM and CDP console messages | invokes `consoleClear`, clears CDP buffer, returns `cleared: true`, `messages: []`, `total: 0` |
| CON-U03 | unit | CDP attached on tab with `cdp.log` and `cdp.console` entries merged with DOM entries; invalid `/regex/` in `filter` | `lane: "cdp"`, deduplicated merged messages sorted by timestamp/seq; invalid regex returns `INVALID_PARAMS` |
| CON-U04 | unit | boot-time capture in `console-shim.js` (full `Error.stack` and resource `<script>` load error), `docId` non-collision across navigation, and `lane: "auto"` fallback to CDP on `PAGE_UNSCRIPTABLE` | boot entries and stack preserved; post-navigation `seq` stays monotonic; `PAGE_UNSCRIPTABLE` falls back to `lane: "cdp"` |

## Open questions

None.
