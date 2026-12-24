# Specs

The spec is the source of truth. Code implements an approved spec; it never leads it.

## Rules

1. **Spec first.** No function, tool, parameter, result field or error code exists in code before
   it exists in an approved spec. A change starts as a spec change.
2. **Who approves.** The owner approves the high level: `architecture.md`, the tool list, and
   anything that changes what an agent can do. Technical specs (parameters, behaviour, errors,
   tests) are approved by the agent after an independent review (a second agent or a reviewer
   subagent reads the spec against the code it depends on), and the owner is told.
3. **One spec per unit.** A tool, a daemon module or the extension relay each get one file. The
   template is `_template.md`; every section is filled or marked `none`.
4. **Exact surface.** A spec lists every parameter (name, type, default, allowed values), every
   result field, every error code with its `hint`, and the behaviour step by step.
5. **Tests are named in the spec.** Each test has an ID (`CLICK-U01` unit, `CLICK-E01` live,
   `CLICK-S01` site check on the owner's Chrome). The test file uses the same ID in its name. A test
   without a spec ID, or a spec ID without a test, fails the gate (`node scripts/spec-ids.js`). Kind
   `manual` marks a check only a person can do (pressing Cancel on Chrome's bar); the gate lists
   those instead of failing on them.
6. **Edge cases are explicit.** The spec lists the cases covered and the ones left out, with why.
7. **Code that drifts is a defect.** If code and spec disagree, the code is wrong until the owner
   changes the spec.

## Status

`draft` → `approved` (rule 2) → `implemented` (code and tests merged) → `verified` (live run
passed on the owner's Chrome).

## Index

| Spec | Status |
| --- | --- |
| `architecture.md` (components, two lanes, reuse policy, invariants) | verified |
| `dom-lane.md` (Playwright injected script in the extension, no debugger) | implemented |
| `relay.md` (CDP lane: extension relay and Playwright) | verified |
| `sessions.md` (sessions, tabs, attach lifecycle, banner policy) | verified |
| `targets.md` (refs and selectors, shared by every element tool) | verified |
| `actions.md` (common action parameters: `timeout`, `scroll`, `wait`) | verified |
| `settle.md` (when an action counts as finished) | verified |
| `errors.md` (every error code, one table) | verified |
| `interface.md` (HTTP API, MCP, CLI, extension wire protocol, call log) | verified |
| `extension-ui.md` (toolbar popup) | verified |
| `tools/status.md` | verified |
| `tools/tabs.md` | verified |
| `tools/navigate.md` | verified |
| `tools/snapshot.md` | verified |
| `tools/read.md` | verified |
| `tools/get.md` | verified |
| `tools/click.md` | verified |
| `tools/hover.md` | verified |
| `tools/type.md` | implemented |
| `tools/fill_form.md` | verified |
| `tools/press_key.md` | implemented |
| `tools/wait_for.md` | verified |
| `tools/take_screenshot.md` | verified |
| `tools/file_upload.md` | verified |
| `tools/handle_dialog.md` | verified |
| `tools/evaluate.md` | verified |
| `tools/run.md` | verified |
| `tools/scroll.md` | verified |
| `tools/drag.md` | implemented |
| `tools/pdf.md` | implemented |
| `tools/network_requests.md` | verified |
| `tools/storage.md` | approved |
| `tools/downloads.md` | implemented |
| `tools/batch.md` | implemented |
| `tools/help.md` | implemented |
| `eval.md` (LLM and scripted eval harness on hard web fixtures) | implemented |
| [Static validation](#static-validation) | implemented |

## Review log

| Date | Scope | Reviewer | Result |
| --- | --- | --- | --- |
| 2026-12-24 | 1.0.7 before publishing. `interface.md`: a daemon that refuses `POST /daemon/shutdown` is not replaced (1.0.5 and 1.0.6 are used with a warning, 1.0.4 and older are an error naming `browserctl daemon stop`); the MCP response cap applies only to `snapshot`, `read`, `get`, `network_requests` and `downloads`, which can lift it, so `evaluate`, `run` and `batch` are returned whole; the CLI resolves a relative `--path`. `tools/pdf.md`, `tools/downloads.md`: relative paths are refused. `tools/batch.md`: `wait` takes seconds. `ws` 8.23.4 (GHSA-37g9-w4hg-h9qr). Live suite: headless by default with files in parallel, duplicate cases merged, and a headed set of the tests that check what a person sees (section Live suite below; rows of `relay.md` and `extension-ui.md` reworded to `lane: "cdp"`) | owner direction, including the choice of the headed set. Daemon, cap and path changes: a reviewer subagent (read-only); first pass not approved (1.0.4 daemons announced as used and then failing on `/v1`; a cut `batch` result could only be read by repeating its actions; unguarded cap wiring), final `spec delta approved` for both deltas, its one low finding on the CLI path fixed. Tests: a second subagent, with its own read-only review of the first merge | New API-U15, API-U17, API-U18, PDF-U01 and DL-U04 cases seen failing first; the MCP wiring test fails when the server drops the call's arguments. New client against real 1.0.4, 1.0.5 and 1.0.6 daemons on throwaway ports: as specified. `npm run preflight -- --live` passed every gate (headless 365, headed 13, no failure or skip; reported by the test subagent). Final tree: `npm run preflight -- --release` all gates passed (unit 116 pass; 569 spec IDs; 56 packed files); `npm run test:live` 365 pass, 0 fail, 0 skipped in 78 s (862 s before, headed, one file at a time). Open, not changed: going `back` to `about:blank` did not finish within the harness's 25 s; SS-011 and SHOT-E05 captured at 2x in a window whose `devicePixelRatio` was 1; one cdp click in a parallel headed run reported success and did not reach the page (456 repeats did not reproduce it). |
| 2026-12-23 | BrowserMCP-inspired improvements (spec-first, tests, implementation): daemon auto-upgrade replacement (`POST /daemon/shutdown`, `pid` in `/health`, `daemon-<port>.starting.json`, `compareVersions`), CDP `document.visibilityState` pre-input/screenshot guard (`TAB_HIDDEN`), tab `lastUrl` reuse guard on browser reconnect (`SES-U14`), extension popup Stop/Resume pause switch (`PAUSED`, `browser.paused`, `detachAll`, `status.browsers[].paused`), unified MCP output caps (`src/mcp/output.js`: `RESPONSE_CAP=80000`, `MAX_IMAGES=3`, `cap`, `capTail`) and `BROWSERCTL_MCP_PROFILE=compact`, new tools `help`, `pdf`, `drag`, `batch` (verbatim backslash quoting for `eval`/`evaluate`), `downloads({action: "fetch"})` in DOM lane, and hard-task eval harness (`tests/eval/`) | owner prioritized direction (`docs/internal/browsermcp-improvements.md`); author spec-first + preflight/live verification | `npm run preflight`: all 8 gates passed (build, lint, typecheck, deprecations, 113 unit tests, 567 spec IDs, `docs/TOOLS.md`, 56 packed files / 0.8 MB). `tests/live/cdp-lane.test.js`: 42/42 passed including `PDF-E01`, `DRAG-E01`, `BAT-E01`, `DL-E02`, `UI-E04`, and `API-E01`/`UI-E03` (Errors page empty). `node tests/eval/run.js --scripted`: 9/9 hard tasks passed (32 calls, 1 CDP call). |
| 2026-12-15 | Release candidate 1.0.6. Code Mode (`src/mcp/codemode.js`, its unit tests, the `browserctl-codemode` bin) moved off `main` to the local branch `feat/codemode`: no spec, a `node:vm` sandbox that host-realm functions escape, a timeout that does not cancel. Contenteditable follow-up in `tools/type.md` steps 2 and 3 and `dom-lane.md`: an insertion without a newline inside one text node edits it in place; `typeChars` yields one task per character in a contenteditable and stops at an absolute `deadline` (5 s plus 25 ms per character) with `TIMEOUT`; keys follow focus. New tests TYPE-E10, TYPE-E11 | owner direction (Code Mode to a feature branch; focus on agents controlling the browser with few bugs); reviewer subagent (read-only), four passes: focus policy, call deadline and cancellation, deadline origin, check placement and the last-character exception, all addressed; final verdict `spec delta approved`, no findings | Source: `node temp/editor-ab.mjs` through the owner's daemon on Chrome 156 (`chrome-4`), own background tabs on public demo pages, captured 2026-12-15. 1.0.5 runtime: Lexical `type` left the text unchanged, Draft.js `type` crashed the editor, Trix ignored Enter, ProseMirror and Slate passed. 1.0.6 runtime: Lexical, ProseMirror, Slate and Trix pass fill, refill, `slowly`, key and Enter; Draft.js passes fill and refill, not key by key (recorded in `tools/type.md`). Quill, CKEditor 5 and TipTap demos exposed no usable editor to the script: not measured. `slowly` cost 3 to 8 ms per character; 3000 characters hit the old fixed 10 s limit. TYPE-E10 fails with either fix disabled. `npm run preflight -- --live`: all gates passed (unit 99 pass; 548 spec IDs; live 382 pass, 0 fail, 0 skipped). Versions set to 1.0.6; `node scripts/preflight.js --release` all gates passed (versions 1.0.6). `BROWSERCTL_BROWSER=chrome-3 node tests/site/real-chrome.js` (the script now takes a browser alias, three browsers being connected): 7 pass, 5 fail, 1 informational; the five failures (SNAP-S01, TYPE-S01, HOV-S01, SCR-S01, CLICK-S01) all need a signed-in Facebook and the page was "Facebook – log in or sign up", while navigate, evaluate, the request log, the background screenshot, `read` on GitHub and status passed. The site check has therefore not passed, so `dom-lane.md`, `tools/type.md` and `tools/press_key.md` stay `implemented`. |
| 2026-12-15 | Replace deprecated MCP `Server` construction with `McpServer` while retaining custom JSON Schema request handlers through its documented underlying `server`; remove runtime `execCommand` uses for contenteditable fill/type/Enter/select-all with cancellable Range edits; replace deprecated frameset interface access with prototype lookup by tag string | owner selected Range editing and accepted no native undo history; independent spec review, then author implementation | TypeScript deprecated-usage diagnostics 0; `npm run typecheck`, `npm test` (101 pass), and full `tests/live/dom-lane.test.js` (71 pass) passed. TYPE-E07..E09 and KEY-E08 cover event payloads, trust, Range behavior, undo and newline/cancellation cases. The five untagged Code Mode unit tests reported by the spec-ID script at that point left `main` the same day (next row). |
| 2026-12-15 | Remove `console` tool and `console-shim.js` (`evaluate` and `run` cover Console work statelessly without background buffers or `chrome://extensions` Errors spam); tighten passive extension/daemon storage (`dialog-shim.js` unarmed `onbeforeunload`, `events.js` empty initial `watched` set, `connection.js` no offline queueing while daemon is `down`, `CdpLane` no passive `Log.enable` / `state.console`); drop `/v1` prefix from daemon HTTP API (`/tools`, `/tools/<name>`, `/sessions/<id>`, `/sessions/<id>/heartbeat`) and harden `client.js` status checks | owner direction and agent audit | Spec-first update across `architecture.md`, `actions.md`, `dom-lane.md`, `interface.md`, `sessions.md`, `tools/run.md`, extension, daemon, tests, and external skill callers. |
| 2026-12-14 | Release 1.0.4: unified `lane` (`"auto"`, `"dom"`, `"cdp"` replacing `trusted`), `console` (passive `document_start` ring buffer + resource errors + full stack + `docId` + CDP merge), `storage` (`chrome.cookies` incl. `HttpOnly`, Incognito `storeId`, CHIPS `partitionKey`), `downloads` (`list`/`wait`/`cancel` ignoring stale historical items), `evaluate` (`arg`, `frame`, `init`, `action`, `wait`, closed-shadow-root CDP piercing, >16 MB chunking, Web-types serializer), `network_requests` (DOM request bodies, OOPIF + binary `bodyBase64` response capture, `O(N)` FIFO correlation, `types`/`status`/`since`/`limit`/`clear`), `wait_for` (`network` string or `{url, method, status}`), `tabs` (`select: false` + full tab list), stateless `urlMatcher`, and per-tab memory cleanup | independent review and owner design direction | Fixed boot-time console drop, stale historical download match in `downloads wait`, stateful `/g`/`/y` and path collision in `urlMatcher`, pre-existing OOPIF capture race and binary UTF-8 corruption in `NetworkCapture`, per-tab memory cleanup on close/release/detach, `Log.enable` + `Network.enable` re-attach hooks, `run-worker` Web/binary serializer, and 256 MB server guard + `O(1)` call log byte estimation. All release gates verified with `node scripts/preflight.js --release`. |
| 2026-11-23 | Who may call the daemon (`interface.md`, `errors.md` `REQUEST_REFUSED`, `architecture.md` invariant 8), after a private security report: web pages ran tools through `POST /v1/tools/*` (`Access-Control-Allow-Origin: *`, no check) and could open `/extension` and `/cdp` sockets. Host check, `Origin` refused on every path but `/health` and `/extension` (extension origins only there), no `Access-Control-Allow-Origin` except `/health` to an extension. The reporter's token and `Content-Type` suggestions not adopted (reasons in the spec's left-out list) | independent reviewer subagent (read-only): no high findings, 1 medium (the extension's `/health` probe under limited site access), 8 low (Host comparison details, empty `Origin`, missing test cases, exact hint, left-out items, owner approval of invariant 8); all addressed in the spec and tests; the owner approved invariant 8 and the direction (no token) on 2026-11-23 | API-U11, API-U12 and API-E05 seen failing on 1.0.2 (E05: the page opened a tab and read the answer). Then: `npm run preflight -- --live` all gates passed (unit 71 pass; 510 spec IDs; live 371 pass, 0 fail, 0 skipped, sequential); live again at `--test-concurrency=3`: 367 pass, 0 fail, 4 skipped (window without OS focus: SHOT-E01, SHOT-E03, SCR-E03, AR-077) in 341 s (327 s before). The owner's daemon restarted on this tree: the released extension 1.0.2 (`chrome-5`) reconnected through the `Origin` check and a curl post with `Origin: http://evil.example` got 403; `node tests/site/real-chrome.js` 11 pass, 0 fail, 2 informational, so the three specs are `verified`. The reporter's follow-up the same day (SSRF through another local service, other OS users, other extensions, no state-changing GET, `Content-Type`) is answered in the spec's left-out list; the owner chose no token for now. |
| 2026-11-21 | Snapshot and read on special pages (owner's question), measured first on a fixture of 26 cases and five non-HTML documents: closed shadow roots of custom elements walked through `chrome.dom.openOrClosedShadowRoot` in the isolated world (`dom-lane.md`; asking for every element cost 30% of a 20,000-element snapshot, custom elements only cost nothing measurable); PDF and canvas notice lines; frames nested 10 deep with `[not read]` on an unread iframe (`tools/snapshot.md`); `read` through shadow roots and slots, documents without a body, the PDF notice (`tools/read.md`); version 1.0.2, the owner's number | author; owner approved design decisions in advance; no independent reviewer | SNAP-E13..E15 and READ-E08/E09 seen failing first, SNAP-U16 and TGT-U04 extended. Left as designed: a closed `<details>`' content, `title` tooltips, unchosen options in `read`. Final tree: `npm run preflight -- --release` all gates passed (unit 69, 507 spec IDs, versions 1.0.2); live suite 370 pass, 0 fail, 0 skipped in 327 s (`--test-concurrency=3`); daemon restarted on 1.0.2, extension reloaded by the owner (1.0.2, protocol 2), `node tests/site/real-chrome.js` 11 pass, 0 fail, 2 informational, so every spec changed on 2026-11-21 is `verified`. |
| 2026-11-21 | Design review findings, owner's go-ahead to fix them all and decide the design: refs unique within a tab across documents (`targets.md`, `dom-lane.md`; Playwright's ref counter exposed by the build, the extension keeps each tab's high mark); agents sharing an MCP session (`sessions.md`, `interface.md`: `tab` in every result of a call that resolved one, instructions tell subagents to pass `tab`); the current tab closed in the browser is `TAB_CLOSED` and `navigate` opens a new one; the HTTP client resends only a refused call and waits without a limit (`interface.md`; Node's `fetch` gave up at 300 s and resent `run`); `snapshot` and `read` text as their own unescaped MCP block; `watch` so the extension sends network events of owned tabs only; protocol 2; the settle quiet window ignores attribute changes (`settle.md`); `evaluate` `timeout` and `action` (`tools/evaluate.md`); `run`: one worker per session across tabs, page-opened tabs join it as popups, workers end when the extension reconnects (`tools/run.md`); `Page.setLifecycleEventsEnabled` waits for the frame tree like `Runtime.enable` (`relay.md`; found while testing: `waitForLoadState` in `run` hung in 2 of 8 runs on 1.0.1); no bodies for images, media, fonts, failed requests forgotten (`tools/network_requests.md`) | author; owner approved design decisions in advance; no independent reviewer | Every new test seen failing first: unit tests on the new code paths, live tests TGT-E09, SET-E08, EVAL-E11, EVAL-E12, NET-E04, RLY-E07, RUN-E12..E14 run against 1.0.1 in a temporary worktree (all failed; SET-E03, changed, passes on both). A popup claim delayed until its document committed was tried and dropped: the frame-tree rule alone gave 28 of 28 popup loads and 8 of 8 load states. Final runs on the finished tree: `npm run preflight` all gates passed (unit 69 pass); live 366 tests: 364 pass, 0 fail, 2 skipped (window without OS focus). Statuses were `implemented` until the site run of the next row; the overlapped settle floor (500 ms instead of 800 ms) proposed in the review was not made, since it would miss reactions an agent reads next. |
| 2026-11-16 | After the 1.0.1 release: site run on the owner's Chrome with the 1.0.1 daemon (extension 1.0.0, same protocol); SET-E07 changed to a 2.5 s reaction (`settle.md`); live tests close their tabs after each test | author | `node tests/site/real-chrome.js`: 11 pass, 0 fail, 2 informational, so `sessions.md`, `interface.md` and `tools/evaluate.md` are `verified`. Full live run on the released tree with the screen locked: 344 pass, 11 fail, 3 skipped; ten failures are the wheel and screenshot cases that need rendering (they passed earlier the same day with the screen on, and are still to be rerun with it on), the eleventh was SET-E07, a race against the 1 s timer wake-up of hidden tabs, fixed in the test (`dom-lane.test.js` alone: 59 pass). |
| 2026-11-16 | `sessions.md`, `interface.md`: session idle limit 300 s (`BROWSERCTL_SESSION_IDLE`) with an MCP heartbeat every 60 s, replacing 30 min; take-over hint on `TAB_NOT_OWNED` (`adopt` with `force: true`, as in 0.9.x); actions on one tab run one at a time and a forced adopt waits for the action in flight (0.9.x: a tab is never taken mid-action). `tools/evaluate.md`: result limit 50 KB to 1 MB. `architecture.md`: the word "leases" removed | owner's direction; author self-review, no independent reviewer (the owner asked to keep the cost low) | SES-U10, SES-U11, SES-U12 and EVAL-U01 seen failing first. Statuses back to `implemented` until a run on the owner's Chrome. |
| 2026-11-15 | UI-S01, SES-S01 on the owner's Chrome with the released extension 1.0.0 | owner, by hand; the author checked the daemon's side | Both passed; `extension-ui.md` and `sessions.md` set to `verified`. Every spec is now `verified`. |
| 2026-11-15 | `architecture.md`: `beforeunload` removed from the reasons to use `trusted` (the shim handles it in the agent's tabs, `dom-lane.md`); package `browserctl-mcp`, version 1.0.0 | owner | Approved by the owner; statuses set to `verified` after the site run (11 pass), `implemented` for `extension-ui.md` and `sessions.md` until UI-S01 and SES-S01 are checked by hand. |
| 2026-11-15 | First-release work: every spec ID given a test (gate `scripts/spec-ids.js`), the adopted Playwright and playwright-mcp cases ported or listed as not adopted with the reason, the five open gaps closed (`DIALOG_OPEN` replaced after measuring that no debugger can answer a dialog opened before it attached; settle numbers measured and kept; `closeTabsOnEnd` through `X-Browserctl-Close-Tabs`; `docs/TOOLS.md` generated), release gates (`scripts/preflight.js`) | author, each change spec first and test seen failing first; then an independent reviewer agent (read-only) over every uncommitted change and `snapshot.md` revision 2 | Porting and measuring found real defects, each fixed after its spec: `page.evaluate` hung in `run` (contexts not replayed to a second client), the first trusted input after a fresh load was dropped (paint holding), a `run` worker's `Fetch` events went to the daemon's Playwright, listener errors killed the run worker, `evaluate` code saw the wrapper's variables (`result`), DOM-lane clicks missed wrapped links, `display: contents` and text inside controls, a covered element was never re-scrolled, `fill_form` refused ARIA checkables and followed links inside labels, the CDP lane kept a swapped element, `textInput` was missing, chords sent no modifier key events, screenshots raced Chrome's capture quota, a stale CDP state survived a worker restart, `beforeunload` froze background tabs, and page-opened tabs were owned by the wrong session and took the user's view (Chrome's `openerTabId` is the active tab). The reviewer's 3 high findings (relay replay after a re-attach, two tests that could not fail) and 9 medium ones (child-session routing, `Runtime.disable` duplicates, two `beforeunload` handler forms, key aliases in the CDP lane, spec drift) are fixed with tests (RLY-U06..U08, KEY-U02, KEY-E07, NAV-E04 extended and shown failing by a mutation of the shim); the low ones are fixed or the spec reworded. |
| 2026-11-13 | all specs | reviewer subagent, independent of the author | 20 findings (6 high). All addressed: `read` and `hover` tools added; popups, CSS `:hover` and `beforeunload` moved to `trusted`; `run` moved to a killable worker process; extension call timeouts with a dialog check; worker-restart identity (`browserStartedAt`), keepalive and persisted event queue; frame refs in the CDP lane; upload limit 25 MB; contradictions on `evaluate` fallback and `network_requests` lanes fixed. Three claims checked by spike first (`popup-dialog-check.mjs`): two held, one (dialogs hanging `chrome.scripting`) did not reproduce and stays as a defensive rule. |
| 2026-11-15 | SHOT-E01 (`take_screenshot.md` test row): wait until the selected tab reports `visible` (up to 5 s) instead of a fixed 500 ms; skip with a reason when it never does | author | Measured: activating the harness window took 0.5 to 1.5 s, so the fixed wait was flaky; later the screen was locked (`CGSSessionScreenIsLocked`), every window was hidden and the product correctly used the CDP lane, which no test change can turn into a DOM-lane capture. A harness flag (`--disable-backgrounding-occluded-windows`) was tried and removed: it did not help. |
| 2026-11-15 | Test gaps and spec-only changes closed: SNAP-E02, SNAP-E05, TGT-E02, TGT-E03, TGT-E05, TGT-E06, TYPE-E04, FORM-E04, FORM-E05 written; SNAP-E07 (native progress) and GET-E03 (contenteditable cut) extended; GET-E06 and ACT-E03 made deterministic (the element now appears 3 s after the click: the click's own settle took about 1 s and raced the old 1 s delay) | author; mutation checks | Behaviour specified after the code (F3, F7, F8, F9 and the reviewer's spec gaps) and the new gap tests could not fail first, so each test was shown to guard its rule by a mutation: the rule was broken in the code, the test failed, the file was restored (20 mutations, all caught; the first TYPE-E04 mutation hit a branch the test does not use and was moved to the setter path). TGT-E03 needed both of its `isConnected` checks removed; SNAP-E05 was checked by removing the shadow-root walk in the generated Playwright script, then rebuilding. TGT-E02 holds because each document gets a fresh runtime; no mutation of that was made. API-E02 now kills its MCP child in a `finally`, after a failing assertion hung the runner. |
| 2026-11-14 | Independent review (a separate read-only reviewer agent) of every uncommitted change: snapshot rev 2, targets rev 2, `actions.md`, `get`, `type`/`fill_form` read-back, tab groups removal | independent reviewer agent; findings resolved by the author | 14 findings. Bugs, each with a test seen failing first: outline collapsed regions holding a `[modal]` line or an iframe (SNAP-U20); fold lines broke the prose budget across nesting (SNAP-U20); CDP lane `timeout: 0` meant "no limit" in Playwright and hung (ACT-E05); `file_upload` CDP calls ignored `timeout` (ACT-E05); empty `wait` strings accepted (ACT-U01); `>>` chains without spaces and quoted `>>` mis-split (TGT-U03); the cut line pushed the snapshot past `maxChars` (SNAP-U03). Spec gaps closed in the spec: exact `name=`/`testid=`, ARIA checkable values and contenteditable cut in `get`, native progress/meter values, fold order. Test gaps: GET-E06 could not fail (rewritten), FORM-E03 duplicate renumbered FORM-E05, TABS-E03 added. Cleanups: one `REF`, `factText` copies aligned. Earlier gaps the reviewer listed (SNAP-E02, SNAP-E05, TGT-E02, TGT-E03, TGT-E05, TGT-E06, TYPE-E04, FORM-E04, FORM-E05) predate this session and stay open. |
| 2026-11-14 | Review of the session's reactive changes (owner asked after a fix was made mid-test without a spec): `type.md` and `fill_form.md` step 6 (second read of contenteditable fields on the same element, before `submit`), `dom-lane.md` (`readBack`, `get`), `snapshot.md` (readiness: minimum cost and the failure path; modal naming of a role-less backdrop; exact role lists for label echoes and prose; `near` limits; light-DOM headings for `ctx`), `get.md` (DOM objects as `toString()`), `actions.md` (timeout named in the message; `fill_form` waits only when every field was set), `interface.md` (instructions content) | author review of every function changed in the session against its spec; no independent reviewer | Nine findings, each fixed spec first, then a test seen failing (TYPE-E05, FORM-E03, GET-E02, ACT-E03, SNAP-U18), then the code; SNAP-E08's backdrop case and the role lists were code without spec, so only the spec changed. The mid-test `type` fix was reverted: it read after `submit` and resolved the target again. F4 (light-DOM headings for `ctx`) has SNAP-E11, but it also passes on the old code: Chrome orders the shadow headings, which are disconnected from the document for `compareDocumentPosition`, in a way that happened to give the right answer, so the defect was a risk, not a reproduced failure; the change is kept because it makes the result deterministic and matches the spec. |
| 2026-11-14 | `actions.md` (new: `timeout`, `scroll`, `wait` on the action tools), `tools/get.md` (new tool, owner's request), `targets.md` revision 2 (locator forms `name=`, `label=`, `placeholder=`, `testid=`, `alt=`, `title=` rewritten by the daemon; XPath allowed), `TARGET_OUTSIDE_VIEWPORT`, parameter rows in click, hover, type, fill_form, press_key, scroll, file_upload, navigate | author self-review; no independent reviewer | Owner direction 2026-11-14: actions take a ref or any locator and parameters such as wait and timeout, each with a default. Decision D5 of the snapshot plan changed: XPath is allowed, since Playwright resolves it at no cost. `wait` that times out does not fail the action (a retry would act twice). |
| 2026-11-14 | `tools/snapshot.md` revision 2: readiness (step 2), facts on lines (`[empty]`, `[type]`, `[value]`, `[near]`, `[ctx]`, `[modal]`, `[hidden]`, `[no-pointer-events]`, table and list counts), modal layer, label echoes, prose folding (`maxText`), outline collapse to fit `maxChars`, YAML-safe marker lines; result fields `ready`, `readiness`, `modal`, `textFolded`, `collapsed` | author self-review against real pages (demoqa, YouTube search and watch, Wikipedia, HuggingChat, OpenStreetMap, Hacker News, MDN) through the live harness; no independent reviewer | Every rule changed after a real page contradicted it: hanging ad requests (demoqa), attribute churn and 1 s timer bursts in background tabs (YouTube), `readyState` stuck at `interactive` (MDN), the whole page being one table (HN), heading anchors sharing names with the table of contents (MDN). Refs are untouched: facts are brackets after the ref; collapsed nodes keep their line and ref. An independent review is still due. |
| 2026-11-14 | tab groups removed (`sessions.md`, `tools/tabs.md`, `interface.md`, `relay.md`): owner's decision | owner decision; author applied it | New tabs are inactive and ungrouped; `tabs.group`/`tabs.ungroup` and the `tabGroups` permission are gone (the extension needs a Reload). |
| 2026-11-14 | `tools/snapshot.md` compaction rule 3 (noise removal, SNAP-U05 to U09) and SNAP-E06 (iframe in a shadow root, `targets.md`) | author self-review, no independent reviewer | Driven by measured defects on Facebook, OpenStreetMap, MDN and HN (`temp/snapshot-review/snapshot-plan.md`, findings 2, 3, 4, 8, 14, 19). Unit tests red-green; SNAP-E06 verified failing without the runtime fix. An independent review is still due for the whole snapshot revision (S1 to S3). |

2026-11-14: the owner approved the tool list and the architecture; all specs set to `approved`.

## Static validation

Status: implemented

`npm run preflight` always runs lint, typecheck, and deprecated-API checks, including with
`--live` or `--release`. Report each as its own gate; any failed gate makes preflight exit nonzero.

- `npm run lint` runs `biome lint --error-on-warnings` with `biome.json`. Biome supports the
  full Node.js range in `package.json`. Lint `.js` files in `src/`, `extension/`, `scripts/` and
  `tests/`, excluding `extension/generated/`, `tests/fixtures/`, `tests/**/artifacts/` and
  `tests/benchmark/runs/`. Enable `noUnreachable`, `noFallthroughSwitchClause` and
  `noUnsafeFinally`, not the recommended preset, undefined-global checks or formatting rules.
  Errors and warnings fail the command; it does not rewrite files.
- `npm run typecheck` keeps the existing `jsconfig.json` type check.
- `npm run check:deprecations` runs `node scripts/check-deprecations.js` from the project root.
  The script takes no arguments and reads `jsconfig.json` in its working directory. Scan its input
  files plus JavaScript under `extension/runtime/` if that directory exists (including the dialog
  shim, which is not part of the ordinary type check). Use the installed TypeScript language
  service's `getSuggestionDiagnostics`, retaining diagnostics marked `reportsDeprecated`. Print
  the relative source path, one-based line and column, and TypeScript message for each finding.
  Findings and unreadable or invalid project configurations exit 1. A clean run exits 0 and
  reports the number of files checked. An unused `@deprecated` declaration or plain text mentioning
  the tag does not fail it.

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| DEP-U01 | unit | a deprecated declaration is imported and called from an extra runtime script; a non-deprecated function is also called | failing exit and a deprecation diagnostic at the caller; no finding on the current API |
| DEP-U02 | unit | an unused deprecated declaration and a plain-text `@deprecated` mention | successful exit with no deprecation findings |
| DEP-U03 | unit | malformed project configuration | failing exit and a TypeScript configuration diagnostic |

## Live suite

Status: implemented

The live tests drive Chrome for Testing through the harness (`tests/live/harness.js`): each test
file is one `node --test` process with its own daemon, port, temporary profile and browser. There
are two sets, and a test is in one of them.

1. **Window set.** These run with a browser window, and only these, chosen by the owner:

   | Group | Tests |
   | --- | --- |
   | The user's view | SES-E01/TABS-E01, CLICK-E01/E02, CLICK-E04, RLY-E01, RUN-E06, TABS-E02 |
   | Toolbar popup | UI-E01/E02, UI-E04 |
   | Native dialogs | DOM-E09, DOM-E05/DLG-E06 |
   | Focus | AR-077 |
   | A page that paints nothing | RLY-E05 |
   | Errors page of that browser | API-E01/UI-E03 |

2. **How it runs.** `tests/live/headed/`, run by `npm run test:live:headed`: one file, one browser
   with one window, one test after another. The screen must be on and unlocked (with a locked
   screen an input test timed out), and a test that needs OS focus skips when another application
   holds it. A skip is not a pass. Of these tests only RLY-E05 is known to pass headless with the
   behaviour it guards removed (tried twice). The paint wait it guards was measured in a browser
   with a window (`relay.md`).
3. **Headless set.** Every other file, in Chrome's new headless mode, with the extension loaded
   through `Extensions.loadUnpacked` and a forced device pixel ratio of 2. No window opens.
   `BROWSERCTL_TEST_HEADED=1` gives every harness a window, to watch one file with
   `node --test tests/live/<file>`.
4. **What no live test shows.** No test asserts the debugging bar.
5. **`npm run test:live`** runs `node scripts/test-live.js`: every file in `tests/live/` (not
   `headed/`), several files at once, the longest first. The default is two thirds of the
   processors, at least 1 and at most 10; `BROWSERCTL_TEST_CONCURRENCY=<n>` overrides it.
6. **Inside a file** tests run one after another, except the cases that loop over `LANES` in
   `pw-click`, `pw-fill`, `pw-keyboard`, `pw-select` and `pw-check`: `AT_ONCE` (`tests/live/pw.js`)
   of them run side by side in the file's one browser. Each has its own session and tab, and the
   tabs are closed when the lane's cases have all ended. A case that depends on the active tab or
   on browser-wide state does not belong in such a group.
7. **Result.** `npm run test:live` prints one summary in the format of `node --test` (`tests`,
   `pass`, `fail`, `skipped`, `duration_ms`), with every failed and skipped test named. The exit
   code is 1 when a test fails or is cancelled, when a file's process exits nonzero, and when a
   file runs no test.
8. **Release gate.** `npm run preflight -- --live` runs both sets as two gates, `live tests`
   (headless) and `live tests, headed` (opens the window), so every live test runs.

## Implementation state (2026-11-15)

All 19 tools, both lanes, the MCP server and the CLI are implemented, and every test ID in these
specs has a test (`node scripts/spec-ids.js`: no untested ID, no test without one; UI-S01 and
SES-S01 are manual checks). The adopted Playwright and playwright-mcp cases are ported
(`tests/live/pw-*.test.js`, `tests/live/mcp-cases.test.js`), each spec naming the cases it does
not adopt and why. Release gates: `npm run preflight` (`scripts/preflight.js`). Results of the last
full run are in the review log above.

Last runs (2026-11-15, version 1.0.0, package `browserctl-mcp`): `npm run preflight -- --live
--release`: every gate passed (unit 60 pass; live 354 pass, 0 fail, 4 skipped when the Chrome for
Testing window has no OS focus or the screen is locked: SHOT-E01, SHOT-E03, SCR-E03, AR-077).
`node tests/site/real-chrome.js` on the owner's Chrome after the extension reload: 11 pass, 2
informational (SNAP-S01 Facebook 66% smaller than `full`, Marketplace click settled in 1.1 s,
trusted scroll grew the feed 9,385 px).

Manual checks on the owner's Chrome (2026-11-15, extension 1.0.0): UI-S01 passed (the popup showed
the connection and the alias `chrome-5`); SES-S01 passed (after Cancel on the bar the attachments
were gone, a `trusted` call failed with `DEBUGGER_CANCELED`, DOM-lane calls went on, and
`status({allowDebugger: true})` cleared the flag).
