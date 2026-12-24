# Changelog

## 1.0.7

Reliability, user control, and agent ergonomics release. After updating:

1. Refresh the unpacked extension copy (`browserctl extension path`), then click **Reload** on `browserctl` in `chrome://extensions` to pick up the popup **Stop / Resume** control and DOM-lane `downloads({action: "fetch"})`. The wire protocol is unchanged (3).
2. Stop the daemon once if upgrading from 1.0.6 or earlier (`browserctl daemon stop`). Until then a 1.0.7 client keeps using a 1.0.5 or 1.0.6 daemon, without the new tools, and prints a warning; with a daemon of 1.0.4 or earlier it fails and names that command. From 1.0.7 onward, newer clients replace older daemons automatically.

- **Automatic daemon upgrade handoff (`POST /daemon/shutdown`):** `GET /health` now includes `pid`; `POST /daemon/shutdown` waits for in-flight calls (up to 60 s) before exiting cleanly and is protected by the same `Host` and no-`Origin` checks (Invariant 8). When a newer `browserctl` client connects to an older running daemon, it triggers graceful replacement and coordinates via `daemon-<port>.starting.json` so concurrent older clients wait instead of racing. `browserctl daemon stop` tries graceful shutdown before falling back to `SIGTERM`.
- **Extension popup Stop / Resume kill switch:** Added a persistent **Control** (`Active` / `Paused`) row and **Stop / Resume** toggle in the extension popup (`bctl.paused` in `chrome.storage.local`). Clicking **Stop** immediately detaches all active `chrome.debugger` attachments (`reason: "paused"`), emits `browser.paused`, and refuses DOM and CDP tool calls with `PAUSED` until the user clicks **Resume** (`status` reports `browsers[].paused`).
- **CDP hidden-tab visibility guard (`TAB_HIDDEN`):** Before CDP pointer/keyboard input (`click`, `hover`, `type`, `press_key`, `scroll`, `drag`) and CDP screenshots, `CdpLane.ensureVisible()` checks `document.visibilityState === "visible"`, re-enables `Emulation.setFocusEmulationEnabled` and polls up to 500 ms if hidden, and fails early with `TAB_HIDDEN` instead of hanging when Chrome is not rendering the tab.
- **Tab ID reuse guard on browser reconnect:** Sessions track each owned/adopted tab's last concrete URL (`lastUrl`). On browser reconnect, if a still-present `tabId` shows a different URL (as after Chrome restarts and renumbers tabs), ownership is retired so the next call fails cleanly with `TAB_CLOSED` instead of acting on an unrelated tab.
- **New tools and capabilities:**
  - `help`: on-demand reference channel generated directly from the live tool registry (all-tools overview or per-tool parameter table and examples).
  - `pdf`: saves the current page as PDF via CDP `Page.printToPDF` (`path`, `landscape`, `printBackground`), with sanitized titles (`safeFileName`) and non-overwriting ` (1)`/` (2)` auto-naming.
  - `drag`: drags `source` onto `target` with real mouse input in the CDP lane (supports pointer boards and HTML5 drag-and-drop).
  - `batch`: executes multi-step `steps` JSON arrays or compact newline-separated `commands` in a single round trip, stopping on the first failure and preserving JavaScript backslashes verbatim inside `eval` / `evaluate` arguments.
  - `downloads({action: "fetch"})`: fetches a URL or link/image/media `target` directly inside the target frame's context (inheriting cookies and CORS) in the DOM lane without attaching the debugger, streaming up to 25 MB with UTF-8 `Content-Disposition` filename decoding and collision-safe saving.
- **Unified MCP output caps and compact profile:** `src/mcp/output.js` enforces `RESPONSE_CAP` (`80,000` chars) with newline-aligned `cap()` truncation on the MCP responses of tools that can lift it (`snapshot`, `read` and `get` with `maxChars: 0`; `network_requests` and `downloads` with `limit: 0`), and `MAX_IMAGES` (`3`) images per response. `evaluate`, `run`, `batch` and the other tools are returned whole. `BROWSERCTL_MCP_PROFILE=compact` exposes the 13 core tools (including `help` and `batch`) for lower per-turn schema overhead.
- **Hard-task eval harness (`tests/eval/`):** Added 9 server-verified hard web fixtures (`form`, `signup`, `iframe`, `shadow`, `spa`, `autocomplete`, `drag`, `dialog`, `newtab`) with a zero-key `--scripted` baseline runner and built-in LLM runner (`ANTHROPIC_API_KEY` / `OPENAI_API_KEY`).
- **Dependency:** the daemon's `ws` is now 8.23.4, which fixes [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).
- **File paths:** `pdf` and `downloads` `fetch` take absolute paths only, like `take_screenshot`; the CLI resolves a relative `--path` against your current folder.

## 1.0.6

Typing into rich-text editors. After updating:

1. Restart the daemon and your MCP client: `browserctl daemon stop && browserctl daemon start`.
2. Refresh the unpacked extension copy (`browserctl extension path`), then click **Reload** on `browserctl` in `chrome://extensions`. The wire protocol is unchanged (3).

- **Contenteditable editing no longer uses the deprecated `document.execCommand`.** In the DOM lane, `type`, `fill_form` and `press_key` now edit with a `Range` and dispatch cancellable `beforeinput` and a matching `input`. Measured on Chrome 156 in background tabs on 2026-12-15, against the 1.0.5 runtime:

  | Editor | 1.0.5 | 1.0.6 |
  | --- | --- | --- |
  | Lexical (`playground.lexical.dev`) | `type` left the text unchanged | `type`, `slowly`, keys and Enter work |
  | Draft.js (`draftjs.org`) | `type` crashed the editor | `type` works; `slowly` is not covered (below) |
  | Trix (`trix-editor.org`) | Enter was ignored | all work |
  | ProseMirror, Slate | all work | all work |

- **Typed text lands in the editor's own text node.** An insertion without a newline into a selection inside one text node edits that node in place, as native typing does; editors that read their text node back (Lexical) dropped a separate node.
- **`type` with `slowly` waits one task between characters in a contenteditable**, so an editor that renders asynchronously has rendered before the next key. The wait is a `MessageChannel` message, which background tabs do not throttle.
- **`type` with `slowly` has a time budget that grows with the text** (DOM lane): 5 s plus 25 ms per character, instead of one fixed 10 s limit that a 3,000-character text exceeded while the page went on typing. Past the budget the call fails with `TIMEOUT`, names how many characters were typed, and typing stops.
- **Behaviour changes in the DOM lane:**
  - Contenteditable edits fire untrusted events (`isTrusted: false`) and create no native undo history. Use `lane: "cdp"` when a page needs trusted input or undo.
  - A page that cancels `beforeinput` on an input or textarea now keeps its value: `type` no longer overwrites it, and no `input` or `change` follows.
  - `type` normalizes `\r\n` and `\r` to `\n`. With `slowly`, a newline in a single-line input is ignored instead of pressing Enter, so it cannot submit a form.
  - Enter in a contenteditable dispatches `insertLineBreak` and inserts a `<br>`; `Control+A` / `Meta+A` selects the editing host. Backspace and Delete in a contenteditable are not emulated (`defaultAction: null`); use `lane: "cdp"`.
- **Not covered:** Draft.js key by key (`slowly` loses the first character and the page throws). The default `type` works there, and `lane: "cdp"` types with real input.
- **MCP server** is built on the SDK's `McpServer` instead of the deprecated `Server` class. The tool list and results are unchanged.
- **Release gates:** `npm run lint` (Biome, correctness rules only) and `npm run check:deprecations` (TypeScript deprecation diagnostics) now run in `npm run preflight`.

## 1.0.5

Bug-fix and API cleanup release. After updating:

1. Stop the old daemon so the new routes take effect: `browserctl daemon stop && browserctl daemon start` (and restart your MCP client).
2. Refresh the unpacked extension copy (`browserctl extension path`), then click **Reload** on `browserctl` in `chrome://extensions` (and **Clear all** on its **Errors** page) to unload 1.0.4's `console-shim.js`.

- **Fixed: every page's own `console.warn` and `console.error` showed up as `browserctl` errors in `chrome://extensions` (regression in 1.0.4).** Removed the dedicated `console` tool and `extension/runtime/console-shim.js` (which wrapped `console.*` in the `MAIN` world across `<all_urls>` and put a `chrome-extension://` frame on page console call stacks), along with passive CDP `Log.enable` / `state.console` buffering in the daemon. Use `evaluate` to run JavaScript expressions in a page and `run` (`page.on("console" | "pageerror")` or `await context.newCDPSession(page)`) when capturing console output or exceptions on demand.
- **Eliminated passive background state when idle or on unowned tabs:**
  - `extension/runtime/dialog-shim.js` now installs `beforeunload` / `onbeforeunload` interception lazily only when `armDialogs` arms an owned tab (using intrinsics captured at `document_start`), leaving unowned user tabs with native unwrapped descriptors.
  - `extension/sw/events.js` starts with an empty watched tab set (`watched = new Set()`) instead of capturing `webRequest` payloads across all tabs before the first `watch` event, and clears watched tabs when the daemon is down.
  - `extension/sw/connection.js` no longer queues or persists browser events to `chrome.storage.session` while the daemon is down.
- **Removed `/v1` prefix from the daemon HTTP API:**
  - `GET /v1/tools` -> `GET /tools`
  - `POST /v1/tools/<name>` -> `POST /tools/<name>`
  - `DELETE /v1/sessions/<id>` -> `DELETE /sessions/<id>`
  - `POST /v1/sessions/<id>/heartbeat` -> `POST /sessions/<id>/heartbeat`
  - `listTools()` in `src/client.js` now checks the HTTP status and fails with an explicit daemon-restart hint when an older daemon answers `404` on `GET /tools`.

## 1.0.4

Reload the extension after updating (`browserctl extension path`, then click **Reload** in
`chrome://extensions`): it speaks wire protocol 3, and the daemon refuses an older extension with
`EXTENSION_OUTDATED`.

- **Unified `lane` parameter (`"auto" | "dom" | "cdp"`, default `"auto"`).** Replaces `trusted:
  boolean` across `click`, `hover`, `type`, `fill_form`, `press_key`, `scroll`, `file_upload`,
  `take_screenshot`, `evaluate`, and `console`. `"auto"` runs in the DOM lane first (no debugging
  bar) and automatically falls back to the CDP lane when the DOM lane cannot fulfill the call
  (`USER_SCRIPTS_OFF`, closed-shadow-root targets in `evaluate`, unscriptable pages, background
  screenshots, custom file choosers or >25 MB uploads); `"dom"` forbids attaching the debugger;
  `"cdp"` runs directly on the CDP lane with real hardware input (`isTrusted: true`) and debugger
  domains.
- **Three new tools without the debugging bar:**
  - `console`: passively records `console.*`, uncaught exceptions (with stack traces), resource load
    failures, unhandled rejections, and CSP violations from `document_start` in every frame, merging
    CDP `Runtime`/`Log` entries when attached (or when `lane: "cdp"`).
  - `storage`: reads, sets, deletes, or clears Chrome cookies via `chrome.cookies`, including
    `HttpOnly`, `Secure`, `SameSite`, Incognito cookie stores, and CHIPS partitioned cookies.
  - `downloads`: lists (`limit`, `0` = unlimited), waits for (ignoring stale historical downloads),
    or cancels Chrome downloads via `chrome.downloads`.
- **Upgraded `evaluate`:** adds `arg`, `frame` (`frameId`, `"f2"`, URL substring, `"all"`), `init`
  (tab-scoped `document_start` script), `action` + `wait`, closed-shadow-root target piercing in the
  CDP lane, unlimited output with a unified Web-types serializer (`Blob`, `ArrayBuffer`/`Uint8Array`,
  `FormData`, `Headers`, `URLSearchParams`, `Map`, `Set`, `Error` stack, full `Node` `outerHTML`),
  and transparent >16 MB IPC chunking.
  CDP uses Chrome frame IDs in `frame: "all"` results and honors an explicit frame with a target.
- **Upgraded `network_requests` and `wait_for`:** captures request bodies in the DOM lane without the
  debugger (`formData`, UTF-8, or binary `requestBodyBase64`); captures full unlimited response
  bodies (preserving binary payloads as `bodyBase64` and cross-origin OOPIF child sessions) with
  deterministic 1-to-1 FIFO correlation; filters across URL, method, type, headers, and bodies along
  with `types`, `status` (`401`, `"4xx"`), `since`, `limit` (`0` = unlimited), and `clear`.
  Requests from before capture cannot claim a later body's ID association. Incomplete batches of
  requests to the same endpoint return `BODY_UNAVAILABLE` rather than guessing.
  `wait_for` (and action `wait`) adds `network` (URL substring `/regex/` or `{url, method, status}`).
- **Unlimited output and multi-agent tabs:** `maxChars: 0` on `snapshot`, `read`, and `get` (plus
  uncapped `get` `all: true` and `run` return values / console output); long string results from
  `evaluate` and `network_requests` stream as unescaped MCP text blocks; `tabs` `list` always lists
  every tab and `tabs` `new` accepts `select: false` so subagents sharing a session do not overwrite
  the current tab.
  `run` preserves source line numbers on script errors and reports uncaught listener or route
  errors without timing out and discarding session state.

## 1.0.3

Security release. After updating, stop the old daemon (`browserctl daemon stop`) and restart your
agent's MCP client: a daemon left running from an older version is still open, and an MCP server
or CLI from an older install starts the daemon of its own version. The extension needs no reload
(same wire protocol).

- **Fixed: any web page could control the browser through the daemon** (CVSS 3.1 9.3,
  `AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:H/A:N`; versions up to 1.0.2). The daemon's HTTP API had no check
  and answered with `Access-Control-Allow-Origin: *`, so a page the user opened could call every
  tool, including `evaluate`, and read the answers: page content, cookies and tokens of the user's
  logged-in sites. A page could also open the `/extension` socket (to pose as a browser) and the
  `/cdp` socket of a session. Now:
  - every request must name the daemon's own host (`127.0.0.1:<port>` or `localhost:<port>`),
    which stops DNS rebinding;
  - a request that carries an `Origin` header, which browsers add to every request a page sends,
    is refused with 403 `REQUEST_REFUSED`; `/extension` accepts only a `chrome-extension://`
    origin, and `/health` stays open;
  - no answer carries `Access-Control-Allow-Origin: *`.

  The MCP server, the CLI, `run` and your own scripts (curl, Python) send no `Origin` and work as
  before. A request copied from the browser's DevTools carries one: remove that header.

  Reported privately by Giulliano Amaral (https://giullianoamaral.com).

- **Known limitations.** These checks stop web pages, not everything that runs on the machine:
  - other OS users on the same machine can reach `127.0.0.1` and run tools in your Chrome;
  - a bug in another local program that lets a remote attacker make it send a POST with a chosen
    JSON body to the daemon (server-side request forgery) would pass the checks;
  - another extension you installed can connect as a browser and see the calls sent to it (it
    still cannot call the tool API).

  On a machine shared with other users, stop the daemon when you are not using it
  (`browserctl daemon stop`, and `BROWSERCTL_AUTO_START=manual` so clients do not start it). A
  secret token on every call is the planned next layer.

## 1.0.2

Reload the extension after updating: it speaks wire protocol 2, and the daemon refuses an older one
with `EXTENSION_OUTDATED`.

- Refs are unique within a tab across pages: a ref from an earlier page now fails with
  `REF_NOT_FOUND` instead of naming an element of the new page once that page was snapshotted.
- Every result of a call on a tab names the tab (`tab`). Subagents that share one MCP server share
  its current tab; the server's instructions tell them to open their own tab and pass `tab`.
- A current tab the user closed is `TAB_CLOSED` (was `NO_TAB`); `navigate` then opens a new tab.
- The MCP server and CLI never send a call twice: a lost connection is reported as a call that may
  have run, and long calls (`run` up to 600 s) are no longer cut at 300 s.
- `snapshot` and `read` text comes as its own MCP text block, without JSON escaping.
- Actions no longer wait 3 s on pages whose attributes change all the time (animations, progress
  bars): only nodes and text count toward the page settling.
- `evaluate` takes `timeout` (default 30 s) and `action: true`, which waits for the page to react
  and returns `outcome` like `click`. A timeout while the page still answers says the code was
  still waiting.
- `run`: one worker per session for all its tabs (`state` survives switching tabs, `page` is the
  call's tab); tabs a page opens appear as popups (`page.waitForEvent("popup")`); after the
  extension reconnects the next call starts a fresh worker instead of failing.
  `page.waitForLoadState()` no longer hangs now and then.
- Body capture skips images, media and fonts (they are still listed) and drops the pending body of
  a failed request; the extension sends network events for the agent's tabs only.
- `snapshot` and `read` see into closed shadow roots of web components (the DOM lane acts on their
  elements too), `read` follows shadow roots and slots, and frames nest 10 levels deep (was 4); an
  iframe that could not be read says `[not read]`.
- A PDF tab and canvas-drawn areas get a notice line in `snapshot` (and `read` for a PDF) instead
  of an empty or silent result. `read` works on SVG and XML documents.

## 1.0.1

- Sessions end after 5 minutes without a request instead of 30 (`BROWSERCTL_SESSION_IDLE`, in
  seconds). The MCP server sends a heartbeat every minute, so its session lives as long as its
  process; a call that is still running never lets its session expire.
- A call on a tab another session holds is refused with `TAB_NOT_OWNED` and a hint naming the way
  to take it: `tabs({action: "adopt", tab: <id>, force: true})`.
- Actions on one tab (`click`, `hover`, `type`, `fill_form`, `press_key`, `scroll`,
  `file_upload`) run one at a time, so each result describes its own action. A forced `adopt`
  waits for the action in flight (at most 5 s) before it takes the tab.
- `evaluate` returns results up to 1 MB (was 50 KB).
- The extension is unchanged apart from its version number.

## 1.0.0

browserctl is rebuilt from scratch. Install the new extension and register the MCP server again:
nothing from 0.9.x (tools, extension, bridge, settings) carries over.

### What it is

- An MCP server, a CLI and an HTTP API over one local daemon, which drives your own Chrome (or
  Edge, Brave) through an MV3 extension: your logins, background tabs of the agent's own.
- Two lanes. The DOM lane (default) runs Playwright's injected script inside the extension, so
  nothing shows Chrome's "started debugging this browser" bar. The CDP lane (`trusted: true`,
  `run`, background screenshots, response bodies) attaches the debugger only when a task needs
  real input, and detaches after 30 s idle.
- 19 tools: `status`, `tabs`, `navigate`, `snapshot`, `read`, `get`, `click`, `hover`, `type`,
  `fill_form`, `press_key`, `scroll`, `wait_for`, `take_screenshot`, `file_upload`,
  `handle_dialog`, `evaluate`, `run`, `network_requests` (`docs/TOOLS.md`).
- Targets are snapshot refs (`e5`, `f1e3` in frames) or any Playwright locator, plus `label=`,
  `placeholder=`, `testid=`, `alt=`, `title=`, `name=` and XPath.
- Actions take `timeout`, `scroll` and `wait` (act, then wait for a condition, in one call) and
  report what changed: URL, new tabs, dialogs and their answers, DOM changes.
- `run` executes Playwright code (`page`, `context`, a persistent `state`) in a worker process
  that can be stopped without stopping the daemon.
- Sessions own their tabs; another session's tab is refused unless adopted. A session can close
  its tabs when it ends (`BROWSERCTL_CLOSE_TABS=1` for the MCP server).
- Every call is logged to `~/.browserctl/calls.jsonl` with its parameters, for measuring how
  agents use the tools.

### Coming from 0.9.x

Tool names have no prefix, and several tools were merged:

| 0.9.x | Now |
| --- | --- |
| `browser_click`, `browser_hover`, `browser_type`, `browser_press_key`, `browser_scroll`, `browser_file_upload`, `browser_handle_dialog`, `browser_navigate`, `browser_tabs`, `browser_take_screenshot`, `browser_wait_for`, `browser_evaluate`, `browser_snapshot`, `browser_status`, `browser_fill_form` | the same name without `browser_` |
| `browser_select_option` | `fill_form` with the option's value or label |
| `browser_get_content`, `browser_extract` | `read` |
| `browser_get_property` | `get` |
| `browser_monitor_requests` | `network_requests` |
| `browser_make_request` | `evaluate` with `fetch` (the page's cookies apply) |
| `browser_cdp` | `run` (Playwright code over the same debugger connection) |
| `browser_find` | `snapshot`, or `get` with a locator and `all: true` |
| `browser_start`, `browser_stop`, `browser_action`, `browser_list_available_tools`, `browser_load_tools` | none: the daemon starts on demand and every tool is always listed |
