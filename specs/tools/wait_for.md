# `wait_for`

Status: verified (2026-12-14: added `network` wait condition)
Depends on: `dom-lane.md`, `targets.md`, `errors.md`

## Purpose

Wait until text appears or disappears, an element reaches a state, the URL matches, a matching network request completes, or a fixed time passes.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `text` | string | one of `text`, `textGone`, `target`, `url`, `network`, `time` | | | visible text to appear (substring, case-sensitive) |
| `url` | string | one of the six | | substring, or `/regex/` | the tab's URL to match |
| `textGone` | string | one of the six | | | visible text to disappear |
| `target` | string | one of the six | | ref or selector | element to reach `state` |
| `state` | string | no | `"visible"` | `"visible"`, `"hidden"`, `"attached"`, `"detached"`; with `target` only | |
| `network` | string \| object | one of the six | | URL substring, `/regex/`, or `{url?, method?, status?}` | new completed/errored request matching URL, HTTP method, and/or status (`401`, `"2xx"`) |
| `time` | number | one of the six | | 0.1 to 60 seconds | just wait |
| `timeout` | number | no | 10 | 0.1 to 60 seconds | give up after |
| `tab` | integer | no | current tab | owned tab | which tab |

## Behaviour

The daemon polls the DOM-lane runtime every 200 ms (page timers are throttled in background tabs),
across navigations: the runtime is re-injected after each document load. Text is matched against
the visible text of every frame the runtime is in, cross-origin ones included. `url` is checked
against the tab's URL from `chrome.tabs`. `network` snapshots the tab's highest request `id` at
wait start and waits for a newer completed or errored request (`status !== null || error`) whose
URL matches `network` (substring or `/regex/`), or whose `url`, `method`, and `status` match
`network` when passed as an object. `time` sleeps in the daemon.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` | yes | |
| `waitedMs` | integer | yes | |
| `matched` | `{ref, role, name}` \| null | yes | the element that matched `text` or `target` |
| `waited` | `"network"` | when `network` used | indicates network condition matched |
| `request` | `{id, method, url, status, ms}` | when `network` used | the request that satisfied `network` |

## Errors

`TIMEOUT` (with what was last seen: whether the text was present, the element's state with its
role and name, or the last network summary), `NO_TAB`,
`TAB_NOT_OWNED`, `TAB_CLOSED`, `PAGE_UNSCRIPTABLE`, `INVALID_TARGET`, `AMBIGUOUS_TARGET`,
`INVALID_PARAMS`.

## Tool description (what the agent reads)

```text
Wait for text to appear (text) or disappear (textGone), for target to become visible / hidden / attached / detached, for url to match, for a new network request (network), or for time seconds. timeout defaults to 10 s.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| WAIT-U01 | unit | `network` condition (string and `{url, method, status}`) ignores pre-existing requests and non-matching methods/statuses, resolves on new match, times out when unmatched | returns `{ waited: "network", request: { id, method, url, status, ms } }`; unmatched returns `TIMEOUT` |
| WAIT-E01 | live | text appears after 2 s in a background tab | waits about 2 s, not throttled to timer granularity |
| WAIT-E02 | live | wait across a navigation | matched on the new page |
| WAIT-E03 | live | never appears | `TIMEOUT` with last seen state |
| WA-027 | live | unknown option `waitFor` | `INVALID_PARAMS` naming `state` among the valid parameters |
| WA-029..WA-032, WA-034..WA-037, WA-039..WA-041 | live | Playwright wait-for-selector cases (an element's own subtree as a `>>` chain; a timeout as `TIMEOUT`, whose message names the state and the element last seen) | same outcomes |
| WA-038 | live | `click` on `text=Reset` matching a hidden and a visible button | `AMBIGUOUS_TARGET` listing both (Playwright proceeds with the first and fails on it) |
| WAIT-E04 | live | playwright-mcp `wait.spec.ts` "text": text that a click changes 1 s later | matched; the snapshot shows the new text |
| WAIT-E05 | live | "textGone": the same page, the old text | waited until it was gone |
| WAIT-E06 | live | "time": 1 s; 70 s | `waitedMs` about 1000; `INVALID_PARAMS` (at most 60) |

Not adopted: WA-028 (`waitFor` tolerated as an alias: no aliases); WA-033 (a wait goes on across a
navigation, WAIT-E02); WA-042, WA-043 (selectors wait in the main frame only, `targets.md`);
playwright-mcp `wait.spec.ts` combinations of `time` with `text` or `textGone` with `text` (one
condition per call).
