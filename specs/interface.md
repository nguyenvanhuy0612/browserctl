# Interfaces: HTTP API, MCP, CLI, extension wire protocol, call log

Status: verified (2026-11-23: who may call the daemon; was verified 2026-11-21)
Depends on: `architecture.md`, `sessions.md`, `errors.md`

## Tool registry

One module lists every tool: name, parameter schema (JSON Schema, from which validation, MCP
`inputSchema`, CLI flags and `docs/TOOLS.md` are generated), handler, description. Nothing else
defines a tool. Tool names are the spec file names: `status`, `tabs`, `navigate`, `snapshot`,
`read`, `get`, `click`, `hover`, `type`, `fill_form`, `press_key`, `scroll`, `drag`, `wait_for`,
`take_screenshot`, `pdf`, `file_upload`, `handle_dialog`, `evaluate`, `run`, `network_requests`,
`storage`, `downloads`, `batch`, `help`.

Validation is strict: unknown parameters, wrong types and out-of-range values →
`INVALID_PARAMS` listing the valid parameters. No aliases.

## Daemon HTTP API

Listens on `127.0.0.1:8765` (`BROWSERCTL_PORT` to change).

| Method and path | Body | Answer |
| --- | --- | --- |
| `GET /health` | | `{ok: true, version, protocol, pid}`; the extension probes this before opening its socket |
| `POST /daemon/shutdown` | | `{ok: true, stopping: true}`; waits for in-flight tool calls (up to 60 s) then stops the daemon cleanly |
| `GET /tools` | | the registry: names, schemas, descriptions |
| `POST /tools/<name>` | the tool's parameters as JSON | `{ok: true, ...result}` or `{ok: false, error: {code, message, hint}}` |
| `DELETE /sessions/<id>` | | ends the session (`sessions.md`) |
| `POST /sessions/<id>/heartbeat` | | `{ok: true, known}`; keeps an existing session alive (`sessions.md`), `known: false` when there is none |
| `GET /extension` (WebSocket upgrade) | | the extension's connection |
| `GET /cdp?session=<id>` (WebSocket upgrade) | | a `run` worker's Playwright connection (`tools/run.md`) |

Headers on tool calls: `X-Browserctl-Session` (session id), `X-Browserctl-Client` (`mcp`, `cli`,
or a script's name, recorded in the call log), `X-Browserctl-Close-Tabs` (`1`: the session closes
the tabs it opened when it ends, `sessions.md`; read only when the call creates the session). HTTP status is 200 for every tool answer, including
`ok: false`; transport problems use 4xx/5xx.

Every successful result of a call that resolved a tab carries `tab`, the tab's id, unless the
tool's own result has a `tab` field already (`tabs`, `navigate`), so an agent sees which tab it
acted on (`sessions.md`: agents sharing a session).

Python and other scripts use this API directly; no client library is required. Scripts that run
at the same time each set their own `X-Browserctl-Session`: the default `http` is one session with
one current tab.

### Who may call the daemon

Only local processes (the MCP server, the CLI, `run` workers, the user's own scripts) and the
browserctl extension. Web pages never: a page the user opens in any browser on the machine must
neither run a tool nor read an answer. Every HTTP request and every WebSocket upgrade passes these
checks, in order, before it is routed (so an unknown path with a bad header is 403, not 404):

1. **Host.** The `Host` header, compared without regard to case, must be exactly
   `127.0.0.1:<port>` or `localhost:<port>`, where `<port>` is the port the server is bound to
   (`server.address().port`, which differs from the configured value when it is 0). Everything
   else is refused: a missing `Host`, a missing port (also when the port is 80), another port,
   `localhost.`, `[::1]`, `0.0.0.0`, any other name. This stops DNS rebinding, where a page's own
   host name is made to point at `127.0.0.1`.
2. **Origin on `/extension`.** The upgrade must carry an `Origin` starting with
   `chrome-extension://`; any other value, `null`, or a missing `Origin` is refused.
3. **Origin elsewhere.** Every other path except `/health` is refused when the request carries an
   `Origin` header, whatever its value (`null`, an empty value and `chrome-extension://...`
   included). Browsers send `Origin` on every request whose body or method a page controls
   (`fetch` and XHR other than GET or HEAD, cross-origin CORS GETs, form posts, `sendBeacon`), with
   `Origin: null` after a cross-origin redirect, under `Referrer-Policy: no-referrer` and from
   sandboxed and `data:` documents, and on every WebSocket handshake. Requests a browser makes
   without `Origin` (no-cors GETs, `<a ping>`, reports) carry no body a page chooses, so they can
   reach only `GET /health` and `GET /tools`, which change nothing. Local clients send no
   `Origin` (measured 2026-11-23: Node `fetch` and `WebSocket`, `node:http`, `ws`, Playwright
   `connectOverCDP`, curl, Python `urllib` and `requests`).
4. **`/health`** passes check 3 with any `Origin`: it changes nothing and holds no data, and the
   extension probes it.

Answers carry no `Access-Control-Allow-Origin`, with one exception: `/health` answers a request
whose `Origin` starts with `chrome-extension://` with `Access-Control-Allow-Origin` set to that
origin, so the extension's probe still works when the user limits its site access and its
`fetch` becomes a CORS request. A page therefore cannot read even the answers it can still reach.

A refused HTTP request gets status 403 and `{ok: false, error: {code: "REQUEST_REFUSED", message,
hint}}`. The message names the header that failed: `request refused: its Host header is not
127.0.0.1:<port> or localhost:<port>`, or `request refused: it carries an Origin header, so a web
page sent it`. The hint is `Call http://127.0.0.1:<port> from a local process, without an Origin
header (a request copied from the browser's DevTools carries one).` The call never reaches the
daemon: no session is created and no call log line is written. A refused upgrade gets
`HTTP/1.1 403 Forbidden` and the socket is closed.

The fake extension in unit tests (`tests/unit/fake-browser.js`) sends
`Origin: chrome-extension://fakeextensionid`, as the real one does.

Cases covered: cross-origin `fetch` with a simple body (no preflight), `sendBeacon`, form posts,
`Origin: null`, an empty `Origin`, WebSocket upgrades to `/extension` and `/cdp` from a page, DNS
rebinding.
Left out, and why:

- Other processes running as the same OS user: they can already read the user's files and drive
  Chrome directly, so a check here would not stop them.
- Other OS users on the same machine: they reach `127.0.0.1` too and send no `Origin`, so they can
  run tools in this user's Chrome. browserctl drives the user's own desktop browser, which is
  normally a single-user machine; on a shared machine this is a real gap.
- Server-side request forgery through another local service: a bug in another program on the
  machine that lets a remote attacker make it send a POST with a chosen JSON body to
  `127.0.0.1:<port>` passes every check (no `Origin`, the right `Host`). It needs such a bug in
  software the user runs; none is known.
- Other installed extensions: they pass check 2, so a malicious extension the user installed could
  register as a browser and see the calls agents send to it, including one that lacks the
  `debugger` permission itself. Every path other than `/extension` and `/health` still refuses its `Origin` (check 3). Pinning browserctl's id would
  change it for every installed copy (the user would set the port and "Allow User Scripts" again)
  to guard against an extension the user chose to install.
- A browser or privacy add-on that strips `Origin` from cross-site posts: none known.
- The next layer for the cases above, if browserctl is used where they matter: a secret token
  created at daemon start, kept in a file only the user can read, and required on every `/tools` and `/sessions`
  call and on `/cdp` (every endpoint except `/health` and `/extension`). Not done now: it covers no web-page attack, and every script that calls the
  HTTP API would have to send it (owner's decision, 2026-11-23, after the reporter listed these
  cases).
- `Content-Type` is not checked: check 3 already refuses browser posts, and curl's `-d` and
  Python's `urllib` send `application/x-www-form-urlencoded`, so scripts would break.
- A page can still tell that a daemon listens (a no-cors `GET /health` resolves instead of
  failing); it learns nothing else, not even the version.
- Clients that add `Origin` on their own are refused (Deno with `--location`, Python
  `websocket-client` by default); the hint says why.
- The extension's probe with limited site access is covered by the header rule above and API-U11,
  not by a live test: the live harness grants `<all_urls>`.
- Refusals are not written to the daemon log; the 403 answer names the header.

## Environment

| Variable | Read by | Default | Meaning |
| --- | --- | --- | --- |
| `BROWSERCTL_PORT` | daemon, clients | `8765` | daemon port (the extension's storage key `daemonPort` must match) |
| `BROWSERCTL_HOME` | daemon, clients | `~/.browserctl` | sessions, aliases, call log, screenshots, daemon log, the extension copy (`extension path`) |
| `BROWSERCTL_DETACH_IDLE` | daemon | `30` | seconds without a CDP-lane call before the debugger detaches (`sessions.md`) |
| `BROWSERCTL_SESSION_IDLE` | daemon | `300` | seconds without a request or heartbeat before a session ends (`sessions.md`) |
| `BROWSERCTL_AUTO_START` | clients | | `manual`: clients never start the daemon |
| `BROWSERCTL_CLOSE_TABS` | clients | | `1`: send `X-Browserctl-Close-Tabs: 1`, so the session's tabs close when it ends |
| `BROWSERCTL_MCP_PROFILE` | MCP server | `"full"` | `"full"` exposes every tool; `"compact"` exposes the core loop (`status`, `tabs`, `navigate`, `snapshot`, `read`, `get`, `click`, `type`, `fill_form`, `wait_for`, `evaluate`, `batch`, `help`) for lower per-turn schema token cost |

## MCP server

- stdio server, started by the agent's client (`npx browserctl-mcp` or equivalent).
- Starts the daemon if `/health` does not answer, then registers the tools from `GET /tools`.
- Generates one session id at start; sends a heartbeat every 60 s and `DELETE /sessions/<id>` on exit.
- A tool result is one text block with the JSON result. The long text of `snapshot` (its
  `snapshot` field), of `read` (its `text` field), of `help` (its `text` field), of `evaluate` when `value` is a string
  longer than 1,000 characters, and of `network_requests` when `request.body` is a string
  longer than 1,000 characters leaves the JSON and follows as a second text block as it is, so its
  quotes and line breaks are not escaped (escaped YAML/text costs tokens and reads worse).
  `take_screenshot` adds an image block.
- **Unified MCP output cap (`src/mcp/output.js`):** the MCP text output of a tool that has a
  parameter to lift the cap is capped to `RESPONSE_CAP` (`80,000` characters), unless the caller
  passed that parameter as `0`: `maxChars` for `snapshot`, `read` and `get`, `limit` for
  `network_requests` and `downloads`. Every other tool is returned whole, so no result is cut
  without a safe way to get it: `evaluate` output is unlimited (`tools/evaluate.md`), and reading a
  cut `run` or `batch` result again would repeat its actions (each `snapshot`, `read` or `get` step
  of a `batch` keeps that tool's own `maxChars`). Long text blocks are cut at a newline boundary
  (`cap()`) with a hint naming the parameter. At most `MAX_IMAGES`
  (`3`) image blocks are returned per MCP response (extras are noted in text).
- Server instructions (what the agent reads at connect): the loop in a few lines (`navigate` →
  `snapshot` → act with refs → read `outcome`), the target forms (`targets.md`), the common
  action parameters (`actions.md`), `get` and `read`, `0` = unlimited on `maxChars`/`limit`, `lane` (`"auto"`, `"dom"`, `"cdp"`), `storage`, `downloads`, `evaluate`
  (`frame`, `init`, `action`), `run` (`page.on("console" | "pageerror")`, `context.newCDPSession(page)`), `help` / `batch`, and that agents sharing the server open their own tab (`tabs({action: "new", select: false})`) and pass `tab`
  (`sessions.md`). They are budgeted with the tool descriptions; a preflight gate measures the total
  (API-E02: under 29,000 characters for the full profile, including `help`, `pdf`, `drag`, `batch`,
  and `downloads` `fetch`).

## Clients

The MCP server and the CLI share one HTTP client. It waits for a tool's answer without a time
limit: the tool's own `timeout` bounds the call (measured 2026-11-21: Node's `fetch` gives up after
300 s without response headers, which cut `run` calls that may last 600 s, and its retry ran the
code a second time). It sends a call again only when the daemon refused the connection, so the call
never reached it; then it starts the daemon (unless `BROWSERCTL_AUTO_START=manual`) and sends once
more. A connection lost after the call was sent is an error saying the call may have run; it is
never sent again, since a repeated click or `run` acts twice.

**Automatic daemon version replacement:** when `ensureDaemon()` finds a running daemon via
`GET /health`, it compares its own `package.json` version with `health.version` (semver comparison,
non-semver treated as equal). If the client is strictly newer, it calls `POST /daemon/shutdown`
(which waits for any in-flight call to complete), writes `$BROWSERCTL_HOME/daemon-<port>.starting.json`
(`{version, pid, at}`, atomically via rename) so concurrent older clients wait up to 15 s instead
of racing to respawn the old daemon, waits up to 10 s for the old daemon to exit, and starts the
new daemon. If the daemon does not accept the shutdown request and still runs (1.0.6 and older have
no `/daemon/shutdown`), the client removes the starting file, starts nothing and sends no signal
(other clients may have calls in flight). A 1.0.5 or 1.0.6 daemon it keeps using, writing one line
to stderr that names both versions and `browserctl daemon stop`. An older daemon serves its API
under `/v1`, which this client no longer calls, so the client fails at once with an error naming
both versions and `browserctl daemon stop`. An older client uses a newer running daemon without restarting it. `browserctl daemon
stop` also tries `POST /daemon/shutdown` before falling back to `SIGTERM`.

## CLI

- `browserctl <tool> [--param value ...]`, flags generated from the registry (`--target e5`,
  `--fields '[...]'` as JSON). Output is the JSON result; `--pretty` indents it.
- A relative `--path` is resolved against the CLI's working directory before the call, since the
  daemon runs in another one and refuses relative paths.
- `browserctl daemon start|stop|status`.
- `browserctl extension path` copies the extension that ships with this install into
  `$BROWSERCTL_HOME/extension` (default `~/.browserctl/extension`), replacing what is there, and
  prints that folder. The user loads it unpacked from that one fixed place, which does not move
  with the npm install location or the Node version; after an upgrade the same command refreshes
  the copy, and **Reload** in `chrome://extensions` picks it up.
- Session `--session <name>`, default `cli`.

## Extension wire protocol

Transport: the WebSocket at `/extension`, one JSON object per message.

| Direction | Shape |
| --- | --- |
| daemon → extension | `{id, method, params}` |
| extension → daemon | `{id, result}` or `{id, error: {code, message}}` |
| extension → daemon | `{event, data}` |

After registering the browser the daemon answers with `{event: "welcome", data: {alias, version}}`
(`extension-ui.md`), then `{event: "watch", data: {tabIds}}`, the tabs of that browser some session
owns; it sends `watch` again after every change of ownership. The extension sends `net.request`
only for those tabs (none until the first `watch`, with the current watched set kept in
`chrome.storage.session` across service-worker restarts and cleared when the daemon is down), so the user's own browsing does not
travel to the daemon or accumulate in background storage. A tab that joins a session (a popup) is watched from the `watch`
that names it; requests it made before that are not reported.

Hello (first event): `{protocol, extensionVersion, instanceId, browser: {name, version},
profileLabel, browserStartedAt, userScripts, paused}`. `browserStartedAt` is set in
`chrome.runtime.onStartup` and kept in `chrome.storage.session`, so it changes when the browser
restarts, not when the service worker does. A `protocol` different from the daemon's →
`EXTENSION_OUTDATED` on every call for that browser, with the reload instructions in the hint.

Protocol 2 (2026-11-21) adds what the daemon now relies on: `watch`, the runtime's `content`
count (`settle.md`) and ref numbering across documents (`targets.md`). With an extension speaking
protocol 1, settle would end without waiting and refs could repeat, so it gets
`EXTENSION_OUTDATED` and the reload hint.

Protocol 3 (2026-12-14) adds transparent >16 MB IPC chunking on `eval.user`, `cookies.*` and
`downloads.*` wire methods, `requestBody` capture on `net.request`, and a 256 MB loopback
HTTP/WebSocket payload ceiling on `127.0.0.1`.

Methods (the extension's whole surface):

| Group | Methods |
| --- | --- |
| tabs | `tabs.list`, `tabs.create`, `tabs.update`, `tabs.close`, `tabs.activate`, `tabs.goBack`, `tabs.goForward`, `tabs.reload` |
| DOM lane | `dom.inject`, `dom.call` (`{tabId, frameId?, op, args}`), `dom.frames`, `dom.capture` (visible tab, optional crop) |
| evaluate | `eval.user` (`chrome.userScripts.execute` MAIN world, transparent >16 MB chunking) |
| cookies | `cookies.getAll`, `cookies.set`, `cookies.remove` |
| downloads | `downloads.list`, `downloads.cancel` |
| CDP | `debugger.attach`, `debugger.detach`, `debugger.send`, `debugger.list` |
| diagnostics | `diag.read` (the in-memory diagnostics ring) |

Events: `debugger.event`, `debugger.detached`, `browser.paused`, `tabs.created`, `tabs.removed`, `tabs.updated`,
`nav.beforeNavigate`, `nav.committed`, `nav.domContentLoaded`, `nav.completed`,
`nav.historyStateUpdated`, `nav.createdTarget` (a tab opened by a page, with its source tab even
for `noopener` links), `nav.error`, `net.request` (from `webRequest`, the watched tabs),
`downloads.created`, `downloads.changed`, `diag` (internal errors that
the extension caught).

Rules: the extension never logs errors to the console (`architecture.md`); it probes `GET /health`
with a caught `fetch` and opens the socket only after an answer; it retries the probe every 2 s
while the daemon is down and on a 30 s alarm after a worker restart; it queues events across a
socket reconnect in `chrome.storage.session` (at most 500, cleared and not written while the daemon
is down), so a worker restart while connected does not lose events and browsing without a daemon stores nothing.
The daemon sends a WebSocket message every 20 s so the worker is not stopped while connected.
Every daemon → extension request has a timeout (default 10 s; per method in the code). A DOM-lane
call (`dom.call`, `eval.user`) that times out is `TIMEOUT` with the hint for a page that does not
answer: a dialog the user has to answer, or a script that never yields (`errors.md`).

## Call log

`~/.browserctl/calls.jsonl`, one line per tool call: time, session, client, browser alias, tab,
tool, parameters in full (including `evaluate` and `run` code), lane, `ok`, error code, duration,
result size. Rotated at 20 MB, one previous file kept. This is the measurement source for how
agents use the tools (`architecture.md` reuse policy, and the probe runs).

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| API-U01 | unit | registry → MCP schemas, CLI flags | every tool, every parameter, no extras |
| API-U02 | unit | unknown parameter `selector` on `click` | `INVALID_PARAMS` listing the valid ones |
| API-U03 | unit | protocol mismatch in hello | `EXTENSION_OUTDATED` |
| API-U04 | unit | call log line for `evaluate` | full code recorded, with session and browser alias |
| API-U06 | unit | `extension path` twice, with a stray file in the folder before the second run | prints `$BROWSERCTL_HOME/extension`, which holds `manifest.json` and `generated/pw-injected.js`; the second run leaves no stray file |
| API-U05 | unit | CLI: `--doubleClick` with a bad `--button`, `--session other` without a tab, `daemon status` | `INVALID_PARAMS` exit 1, `NO_TAB` exit 1, exit 0 |
| API-U07 | unit | `get` on the current tab; `tabs list` | the `get` result carries `tab`; the `tabs` result keeps its own shape |
| API-U08 | unit | MCP content of a `snapshot`, a `read`, a long `evaluate` string (>1000 chars), a short `evaluate` string, and a `click` result | two text blocks with the text unescaped for `snapshot`, `read`, and long `evaluate`; one JSON block for short `evaluate` and `click` |
| API-U09 | unit | the client against a server that drops the connection after reading a call; against a closed port with `BROWSERCTL_AUTO_START=manual`; `listTools` against a server answering 200 on `/health` and 404 on `GET /tools` | an error saying the call may have run, the server saw the call once; the daemon-not-running error; an error naming `browserctl daemon stop && browserctl daemon start` |
| API-U10 | unit | a session opens a tab, opens a second, releases the first | `watch` after each change with the owned tabs of that browser |
| API-U11 | unit | HTTP requests to `POST /tools/tabs`, `GET /tools`, `POST /sessions/<id>/heartbeat`, `DELETE /sessions/<id>`, an unknown path, and `/health`: with no `Origin`; with `Origin` `http://evil.example`, `null`, an empty value, `chrome-extension://x`; with `Host` `evil.example:<port>`, `LOCALHOST:<port>`, `localhost.:<port>`, `127.0.0.1` (no port), `127.0.0.1:<port + 1>` | no `Origin` with `127.0.0.1:<port>` or `LOCALHOST:<port>`: answered as before; every `Origin` on a non-`/health` path, the unknown path included, and every other `Host`: 403 `REQUEST_REFUSED` with the message naming the header and the hint, no session created, no call log line; `/health` with any `Origin`: 200, with `Access-Control-Allow-Origin` equal to the `Origin` only for `chrome-extension://`; no other answer has the header |
| API-U12 | unit | WebSocket upgrades: `/extension` without `Origin`, with `Origin` `http://evil.example`, `null`, `chrome-extension://fakeextensionid`; `/cdp?session=x` with `Origin` `http://evil.example`, `null`, and without one; either upgrade with a bad `Host` | only `/extension` with `chrome-extension://` registers a browser; `/cdp` without `Origin` is answered 101 and reaches the CDP lane once; every other upgrade gets 403 and registers nothing |
| API-E05 | live | a page served from the fixture origin `http://127.0.0.1:<fixtures>` calls the daemon: `fetch` POST `tabs new` with a string body, the same with `referrerPolicy: "no-referrer"`, `sendBeacon`, a form post into an iframe, a WebSocket to `/extension` (sending a hello) and to `/cdp?session=<the test's session>` | the page reads no answer, no tab opens, the daemon still has one browser, neither socket opens; a `run` call and the extension's connection work as before |
| API-E01 | live | daemon stopped, extension running 60 s, daemon started | extension connects within 35 s; Errors page empty |
| API-E02 | live | MCP server start with no daemon | daemon started, tools registered; the instructions name the locator forms (`label=`), `timeout`, `scroll`, `wait` and `get` |
| API-E03 | live | MCP server exit | session ended, attachments detached |
| API-E04 | live | MCP server started with `BROWSERCTL_CLOSE_TABS=1` opens a tab, then exits; a second one without it | the first tab is closed, the second stays open |
| API-U13 | unit | `compareVersions`, `POST /daemon/shutdown` waiting for an in-flight call, newer client replacing an older daemon while an older client honors `daemon-<port>.starting.json` | older daemon finishes its in-flight call and exits, newer client spawns and connects; older client waits for the newer daemon instead of racing |
| API-U14 | unit | `POST /daemon/shutdown` with `Origin: http://evil.example` or invalid `Host` | 403 `REQUEST_REFUSED`, daemon stays running |
| API-U15 | unit | `cap` newline truncation, `capTail` tail truncation, and `toolContent` enforcing `RESPONSE_CAP` (80,000 chars) and `MAX_IMAGES` (3); oversized `evaluate`, `run`, `batch`, `storage` and `network_requests` results; the MCP server calling `snapshot` and `network_requests` with and without `maxChars: 0` / `limit: 0` | newline-aligned cut with hint; newest lines kept by `capTail`; the capped tools are exactly `snapshot`, `read`, `get`, `network_requests`, `downloads`, each accepting its parameter, cut with a hint naming it and whole when it is 0; `evaluate`, `run`, `batch` and `storage` are returned whole; at most 3 images kept |
| API-U16 | unit | MCP `tools/list` with `BROWSERCTL_MCP_PROFILE=compact` vs default `"full"` | compact profile returns the 13 core tools including `help` and `batch` at substantially lower schema size |
| API-U17 | unit | a 1.0.7 client finds a 1.0.6, 1.0.5 or 1.0.4 daemon that answers `POST /daemon/shutdown` with 404 | no daemon is started and no starting file is left; 1.0.6 and 1.0.5 are used, with one stderr line naming `browserctl daemon stop`; 1.0.4 is an error naming the same command, with no such line |
| API-U18 | unit | CLI `take_screenshot --path shot.png` and `pdf --path=out/page.pdf` run from another folder | the daemon receives the absolute paths under that folder; an empty or already absolute `--path` arrives as given |
