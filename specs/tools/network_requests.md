# `network_requests`

Status: approved (2026-12-14: request bodies in both lanes, pre-existing + dynamic OOPIF child sessions, binary `bodyBase64` preservation, `O(N)` FIFO correlation, `filter`, `types`, `status`, `since`, `limit`, `clear`)
Depends on: `sessions.md`, `relay.md`, `errors.md`

## Purpose

Inspect the requests a tab made (including request payloads, headers, and full text or binary
response bodies), filter across them, or clear the tab's recorded requests.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `filter` | string | no | | substring or `/regex/` | match URL, method, type, request/response headers, `requestBody`, or captured UTF-8 `responseBody` |
| `types` | string[] | no | all | `document`, `xhr`, `script`, `stylesheet`, `image`, `media`, `font`, `websocket`, `other` | filter by resource type (`xhr` covers `fetch` too) |
| `status` | string \| integer | no | all | exact status (`401`) or class (`"4xx"`, `"5xx"`) | filter by HTTP status |
| `since` | integer | no | | `>= 0` | only requests with `id > since` |
| `limit` | integer | no | `100` | `>= 0` (`0` = unlimited) | maximum items returned, newest first |
| `id` | integer | no | | `>= 1` | details of one request instead of a list |
| `body` | boolean | no | `false` | with `id` | include the full response body |
| `clear` | boolean | no | `false` | | clear stored requests and captured bodies for this tab |
| `captureBodies` | boolean | no | | | start (true) or stop (false) keeping response bodies for this tab |
| `tab` | integer | no | current tab | owned tab | which tab |

## Behaviour

1. Request metadata and request bodies come from `chrome.webRequest` in the extension (no debugger):
   `onBeforeRequest` (`["requestBody"]`) extracts `formData` or decodes `raw` bytes (UTF-8 if valid,
   else base64, capped at 256 KB per request in the DOM lane) and merges with `onSendHeaders`,
   `onCompleted`, and `onErrorOccurred` by `requestId`. The daemon keeps the last 1000 per tab.
2. Response bodies need the CDP lane: `captureBodies: true` prepares the capture state before
   attaching Playwright (so `Target.attachedToTarget` events from pre-existing cross-origin iframes
   are caught as well as dynamically created ones), enables `Network` on the primary and child
   sessions, and pins the attachment until `captureBodies: false`, tab close/release, or session
   end. Bodies are kept for requests made while capture is on (including HTTP `4xx`/`5xx` responses;
   evicted only by the 100 MB per-tab cap), except images, media and fonts.
3. Only requests started in the current capture epoch are eligible. Enabling capture again while
   active does not move its boundary. Pair completed requests by final method and URL (both
   streams follow redirects), in start order. If the number of unpaired requests and bodies
   differs, return `BODY_UNAVAILABLE` rather than assigning a partial batch to the wrong ID.
4. `id` with `body: true` returns valid UTF-8 text in `body` (`bodyTruncated: false`, `totalChars`),
   and preserves true binary payloads (`application/pdf`, `application/octet-stream`, protobuf, zip)
   intact in `bodyBase64` (`base64Encoded: true`, `byteLength`) without UTF-8 corruption. Missing
   body returns `BODY_UNAVAILABLE`.
5. `clear: true` clears stored requests and captured bodies for the tab.
6. Requests to replay with cookies: `evaluate` with `fetch` in the page (the page's cookies and
   origin apply); this tool does not send requests.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `requests` | `{id, method, url, type, status, ms}[]` | list form | newest first |
| `total` | integer | list form | count of matching requests before `limit` |
| `request` | `{id, method, url, type, status, frameId?, requestHeaders, responseHeaders, timing, requestBody?, requestBodyBase64?, body?, bodyBase64?, base64Encoded?, bodyTruncated?, totalChars?, byteLength?, mimeType?, error?}` | `id` form | |
| `cleared` | boolean | when `clear: true` | |
| `capturingBodies` | boolean | yes | |
| `lane` | `"dom"` \| `"cdp"` | yes | `cdp` when capture is on |

## Errors

`BODY_UNAVAILABLE`, `NO_TAB`, `TAB_NOT_OWNED`, `TAB_CLOSED`, `DEBUGGER_CANCELED`,
`DEBUGGER_BUSY`, `INVALID_PARAMS`.

## Tool description (what the agent reads)

```text
List/filter network requests (filter matches URL, method, type, headers, or body; types, status, since, limit, clear) or inspect one (id, body). Request bodies need no debugger; response bodies need captureBodies: true.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| NET-U01 | unit | `phase: "before"` requestBody (formData, UTF-8, binary base64) merges with `send` and `done` by `requestId` | `id` detail returns `requestBody` or `requestBodyBase64` and `frameId` |
| NET-U02 | unit | `filter` (substring, stateless `/.../gi`, URL paths `/api/v1/` and `/users/id`), `types` + `filter`, `status` (exact, `4xx`, `5xx`), `since`, `limit` (`0` and positive), and `clear` | exact subset and `total` returned; `/gi` never drops consecutive matches; `clear` empties requests and captures |
| NET-U03 | unit | CDP deterministic 1-to-1 correlation for concurrent POSTs to same URL, redirect chain, pre-existing and dynamic OOPIF child `sessionId`, `4xx`/`5xx` body kept, unlimited text body, and binary `bodyBase64` preserved | bodies never swapped; OOPIF and 4xx/5xx captured; binary bytes preserved intact |
| NET-E01 | live | page making 3 fetches | listed with status, no debugger |
| NET-E06 | live | same endpoint before capture, during capture, and after stop/start | each capture epoch returns only its own body; enabling an active capture preserves it |
| NET-U04 | unit | two completed requests to one endpoint, second body arrives first | no premature assignment; both IDs receive their own body when available |
| NET-U05 | unit | overlapping capture enables while the first enable fails | the second caller waits, retries setup and starts a fresh epoch |
| NET-U06 | unit | eviction before first lookup, a later long poll and a redirect sharing the original URL | earlier loss does not block retained bodies; exact final URL takes precedence |
| NET-E02 | live | `filter`, `types`, `status`, and `since` | correct subset |
| NET-E03 | live | body without capture | `BODY_UNAVAILABLE` |
| NET-S01 | site | Facebook after load, `limit: 5` | requests listed |
| NET-E04 | live | capture on, fetch JSON and load an image, read both bodies | the JSON body equals the response; the image is `BODY_UNAVAILABLE`; bar shown; capture off detaches after idle |
| NET-E05 | live | playwright-mcp `network.spec.ts`: a click's fetch (200) and a missing image (404), a substring `filter`, an invalid `/regex/` filter, ids that stay with their request, details of one request with its headers, a failed request | listed with status; filtered; `INVALID_PARAMS`; the same id finds the same request; `requestHeaders` and `status`; the failure with its error, listed once |

Not adopted from `network.spec.ts`: the `static` option (`types` selects instead), the list's text
numbering (ids are fields).
