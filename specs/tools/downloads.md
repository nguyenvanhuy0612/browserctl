# `downloads`

Status: approved (2026-12-14: `list` with `limit`, `wait` ignoring stale historical downloads, and `cancel`)
Depends on: `architecture.md`, `sessions.md`, `errors.md`

## Purpose

List, wait for, cancel Chrome downloads (`chrome.downloads`), or fetch a URL/link/media resource
directly in the page's context (cookies + CORS) in the DOM lane without Chrome's debugging bar.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `action` | string | no | `"list"` | `list`, `wait`, `cancel`, `fetch` | operation |
| `id` | integer | no | | `>= 0` | target download id |
| `filter` | string | no | | substring or `/regex/` | match `filename`, `url`, or `finalUrl` |
| `limit` | integer | no | `50` | `>= 0` (`0` = unlimited) | maximum items returned by `list` |
| `timeout` | number | no | `30` | `1` to `300` | seconds to wait when `action: "wait"` |
| `url` | string | no | | non-empty URL (absolute or relative to the page) | for `fetch`: URL to fetch inside the page |
| `target` | string | no | | ref or selector of a link, image, or media element | for `fetch`: element whose `href` / `currentSrc` / `src` is fetched in its frame |
| `path` | string | no | `~/.browserctl/out/<filename>` | absolute path on the daemon's host; a relative one is `INVALID_PARAMS`, nothing is fetched (the CLI resolves `--path` first, `interface.md`) | for `fetch`: where to save (overwrites when explicit; auto-named files append ` (1)`, ` (2)`... to avoid overwriting) |
| `tab` | integer | no | session's current tab | owned tab | for `fetch`: which tab |
| `browser` | string | no | current or sole browser | browser alias from `status` | which browser when several are connected (`list`/`wait`/`cancel`) |

Unknown parameters are refused with `INVALID_PARAMS`, naming the valid ones.

## Behaviour

1. All operations run in the DOM lane (`lane: "dom"`), never attaching `chrome.debugger`.
2. Resolves the browser from `browser` alias, else the session's current tab's browser, else the sole connected browser.
3. `list`: queries `downloads.list` (`chrome.downloads.search` newest first), filters by `id` and `filter`, slices to `limit` (`0` = unlimited), and returns `{ lane: "dom", downloads, total }`.
4. `wait`: snapshots current downloads first so stale historical `"complete"`/`"interrupted"` entries (older than 10 s, or when an `"in_progress"` match exists, or when neither `id` nor `filter` was specified) are ignored rather than falsely returned immediately. A recent finished download (`<= 10 s`, with no matching `"in_progress"` download) resolves immediately; otherwise waits via `downloads.created` / `downloads.changed` events (and 250 ms polling) up to `timeout` seconds, returning `{ lane: "dom", download }` or throwing `TIMEOUT`.
5. `cancel`: cancels the download identified by `id` (or the first `"in_progress"` download matching `filter`) via `downloads.cancel`, returning `{ lane: "dom", canceled: true, id }`.
6. `fetch`: requires exactly one of `url` or `target` (`INVALID_PARAMS` if neither or both). Resolves the owned `tab` (and target's frame when `target` is given) and runs an in-page `fetch()` in that frame (inheriting its cookies and CORS policy, never attaching `chrome.debugger`). Streams the response body up to 25 MB (`DOWNLOAD_MAX_BYTES = 26,214,400`), failing with `INTERNAL_ERROR` / `INVALID_PARAMS` or `NAVIGATION_FAILED` if fetch fails, status is non-2xx, or size exceeds 25 MB. Picks the default filename from `Content-Disposition` (`filename*=UTF-8''...` preferred, else `filename=...`), else the element's `download` attribute, else the URL's last path segment, else `"download"`, appends the MIME extension if missing, sanitizes with `safeFileName()` (stripping path separators, control chars, leading/trailing dots, and prefixing Windows reserved names `CON|PRN|AUX|NUL|COM\d|LPT\d`), and saves without overwriting (` (1)`, ` (2)`... via exclusive `wx` write) unless an explicit `path` was provided. Returns `{ lane: "dom", path, bytes, mimeType, url }`.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` | yes | always `"dom"` |
| `downloads` | `{id, url, finalUrl?, filename, mime?, state, bytesReceived, totalBytes, startTime?, endTime?, error?, exists?}[]` | `list` | matched downloads (up to `limit`) |
| `total` | integer | `list` | total matched count before `limit` |
| `download` | object | `wait` | completed or interrupted download |
| `canceled`, `id` | boolean, integer | `cancel` | canceled download confirmation |
| `path`, `bytes`, `mimeType`, `url` | string, integer, string, string | `fetch` | saved file metadata |

## Errors

| Code | When | `hint` text |
| --- | --- | --- |
| `INVALID_PARAMS` | invalid `/regex/` in `filter`, `cancel` with no matching active download, or unknown parameter | describes missing or invalid parameter |
| `NO_BROWSER` | no browser connected | default `NO_BROWSER` hint |
| `AMBIGUOUS_BROWSER` | several browsers connected and `browser` omitted | default `AMBIGUOUS_BROWSER` hint |
| `TIMEOUT` | `wait` timed out before a matching download finished | `No matching download finished within the timeout.` |

## Tool description (what the agent reads)

```text
List, wait for, cancel Chrome downloads, or fetch a URL/target in the page context without the debugger.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| DL-E01 | live | click a download link, wait, then list by ID | completed file in the isolated download directory has the expected contents |
| DL-E02 | live | `action: "fetch"` by relative `url` and by link `target` in a background tab | exact bytes saved to disk in `lane: "dom"` with zero debugger attachments |
| DL-U01 | unit | `list` with `filter` (substring and `/regex/`), `limit` (`0` and positive), and `browser` alias | exact filtered list, `total`, `lane: "dom"` |
| DL-U02 | unit | `wait` ignores stale historical completed downloads, resolves on fresh/in-progress completion | stale historical entry ignored; returns `{ lane: "dom", download }` when active download finishes |
| DL-U03 | unit | `wait` timeout and `cancel` action | `wait` timeout -> `TIMEOUT`; `cancel` calls `downloads.cancel` and returns `{ canceled: true, id }` |
| DL-U04 | unit | `fetch` parameter validation, `Content-Disposition` UTF-8 filename, `safeFileName` reserved-name sanitization, non-overwriting `(1)`/`(2)` suffix, explicit `path` overwrite, and >25 MB size error, a relative `path` | valid sanitized filenames, non-overwriting collision avoidance, clear error on oversized or non-2xx fetch; a relative `path` is `INVALID_PARAMS` |

## Edge cases left out

| Case | Why |
| --- | --- |
| Changing Chrome's default download directory | `chrome.downloads` uses the user's configured download folder; `Page.setDownloadBehavior` is available via `run` |

## Open questions

None.
