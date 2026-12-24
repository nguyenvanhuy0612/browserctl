# Extension UI: toolbar popup

Status: verified
Depends on: `interface.md`, `sessions.md`, `architecture.md` (extension error handling)

## Purpose

Let the user see at a glance whether this browser is connected to the daemon, under which alias,
and why Chrome's debugging bar is showing; and fix the port or reconnect without opening DevTools.

## Popup contents

| Row | Source | Shown as |
| --- | --- | --- |
| Connection | the service worker's link state | `Connected`, `Connecting…`, or `Daemon not running on 127.0.0.1:<port>` with the hint "start an agent, or run `browserctl daemon start`" |
| Control | `bctl.paused` in `chrome.storage.local` | `Active`, or `Paused` with "Agents are blocked until you click Resume." |
| Alias | the daemon's `welcome` event | `chrome-1`; `—` while not connected |
| Daemon | `welcome` | daemon version and `127.0.0.1:<port>` |
| Allow User Scripts | `chrome.userScripts` availability | `On`, or `Off` with "turn it on in this extension's Details so evaluate works without the debugging bar" |
| Debugger | the service worker's attachment list | `Not attached`, or `Attached to N tab(s)` with "this is what shows Chrome's debugging bar" |
| Extension | manifest | version |

Controls: **Stop** / **Resume** (toggles `bctl.paused` in `chrome.storage.local`; **Stop**
immediately detaches every active `chrome.debugger` attachment with `reason: "paused"`, emits
`browser.paused`, and refuses all page/tab/cookie/download/debugger action requests with `PAUSED`
until the user clicks **Resume**; `ext.info`, `tabs.list`, `tabs.get`, `debugger.list`,
`debugger.detach`, and `diag.read` remain allowed for status and cleanup), **Reconnect** (closes
the socket and connects again), **Port** field with **Save** (stores `daemonPort` in
`chrome.storage.local`, then reconnects).

The popup asks the service worker with `chrome.runtime.sendMessage({type: "bctl.status"})` and
re-reads every second while open. It follows the extension error rules: every call is caught and
nothing is logged to the console.

The toolbar icon's title (`chrome.action.setTitle`) carries the same connection line, so hovering
the icon answers the question without opening the popup.

## Wire addition

After registering a browser, the daemon sends `{event: "welcome", data: {alias, version}}` to its
extension (`interface.md`). The extension includes `paused` in `hello` and `ext.info`, and emits
`{event: "browser.paused", data: {paused}}` whenever the user clicks **Stop** or **Resume**.

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| UI-U01 | unit | extension reports `paused: true` via `hello` or `browser.paused`, refuses action with `PAUSED`, then resumes | `status` reports `paused: true` and setup note; refused call returns `PAUSED` with hint; `browser.paused { paused: false }` clears it |
| UI-E01 | live | popup page with the daemon running | shows `Connected`, the alias, user scripts `On` |
| UI-E02 | live | after earlier attachments idle out, a `lane: "cdp"` click, popup | `Attached to 1 tab` |
| UI-E03 | live | Errors page after opening the popup | empty |
| UI-E04 | live | clicking Stop in the popup while a tab is CDP-attached, calling DOM and CDP tools, then clicking Resume | Stop detaches the debugger immediately, DOM and CDP calls fail with `PAUSED`, Resume restores calls, Errors page stays empty |
| UI-S01 | manual | owner opens the popup on Chrome | connection and alias visible |
