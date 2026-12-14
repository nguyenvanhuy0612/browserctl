# `downloads`

Status: approved (2026-12-14: `list` with `limit`, `wait` ignoring stale historical downloads, and `cancel`)
Depends on: `architecture.md`, `sessions.md`, `errors.md`

## Purpose

List, wait for, or cancel browser downloads using `chrome.downloads` in the DOM lane without
Chrome's debugging bar.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `action` | string | no | `"list"` | `list`, `wait`, `cancel` | operation |
| `id` | integer | no | | `>= 0` | target download id |
| `filter` | string | no | | substring or `/regex/` | match `filename`, `url`, or `finalUrl` |
| `limit` | integer | no | `50` | `>= 0` (`0` = unlimited) | maximum items returned by `list` |
| `timeout` | number | no | `30` | `1` to `300` | seconds to wait when `action: "wait"` |
| `browser` | string | no | current or sole browser | browser alias from `status` | which browser when several are connected |

Unknown parameters are refused with `INVALID_PARAMS`, naming the valid ones.

## Behaviour

1. All operations run in the DOM lane (`lane: "dom"`), never attaching `chrome.debugger`.
2. Resolves the browser from `browser` alias, else the session's current tab's browser, else the sole connected browser.
3. `list`: queries `downloads.list` (`chrome.downloads.search` newest first), filters by `id` and `filter`, slices to `limit` (`0` = unlimited), and returns `{ lane: "dom", downloads, total }`.
4. `wait`: snapshots current downloads first so stale historical `"complete"`/`"interrupted"` entries (older than 10 s, or when an `"in_progress"` match exists, or when neither `id` nor `filter` was specified) are ignored rather than falsely returned immediately. A recent finished download (`<= 10 s`, with no matching `"in_progress"` download) resolves immediately; otherwise waits via `downloads.created` / `downloads.changed` events (and 250 ms polling) up to `timeout` seconds, returning `{ lane: "dom", download }` or throwing `TIMEOUT`.
5. `cancel`: cancels the download identified by `id` (or the first `"in_progress"` download matching `filter`) via `downloads.cancel`, returning `{ lane: "dom", canceled: true, id }`.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` | yes | always `"dom"` |
| `downloads` | `{id, url, finalUrl?, filename, mime?, state, bytesReceived, totalBytes, startTime?, endTime?, error?, exists?}[]` | `list` | matched downloads (up to `limit`) |
| `total` | integer | `list` | total matched count before `limit` |
| `download` | object | `wait` | completed or interrupted download |
| `canceled`, `id` | boolean, integer | `cancel` | canceled download confirmation |

## Errors

| Code | When | `hint` text |
| --- | --- | --- |
| `INVALID_PARAMS` | invalid `/regex/` in `filter`, `cancel` with no matching active download, or unknown parameter | describes missing or invalid parameter |
| `NO_BROWSER` | no browser connected | default `NO_BROWSER` hint |
| `AMBIGUOUS_BROWSER` | several browsers connected and `browser` omitted | default `AMBIGUOUS_BROWSER` hint |
| `TIMEOUT` | `wait` timed out before a matching download finished | `No matching download finished within the timeout.` |

## Tool description (what the agent reads)

```text
List, wait for, or cancel Chrome downloads without the debugger.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| DL-E01 | live | click a download link, wait, then list by ID | completed file in the isolated download directory has the expected contents |
| DL-U01 | unit | `list` with `filter` (substring and `/regex/`), `limit` (`0` and positive), and `browser` alias | exact filtered list, `total`, `lane: "dom"` |
| DL-U02 | unit | `wait` ignores stale historical completed downloads, resolves on fresh/in-progress completion | stale historical entry ignored; returns `{ lane: "dom", download }` when active download finishes |
| DL-U03 | unit | `wait` timeout and `cancel` action | `wait` timeout -> `TIMEOUT`; `cancel` calls `downloads.cancel` and returns `{ canceled: true, id }` |

## Edge cases left out

| Case | Why |
| --- | --- |
| Changing Chrome's default download directory | `chrome.downloads` uses the user's configured download folder; `Page.setDownloadBehavior` is available via `run` |

## Open questions

None.
