# Tools

Generated from the tool registry by `node scripts/tools-doc.js`; do not edit by hand. The specs in
`specs/tools/` define each tool; this page is what agents and scripts see.

## `status`

Show connected browsers, setup problems, your tabs, and where Chrome's debugging bar comes from. Call it first when a tool reports NO_BROWSER, USER_SCRIPTS_OFF or DEBUGGER_CANCELED.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `allowDebugger` | boolean | no | `false` |  | Clear DEBUGGER_CANCELED after asking the user. |

## `tabs`

Manage tabs. action: list | new | select | close | adopt | release. New tabs open in the background and become your current tab. adopt takes an existing tab (e.g. one the user opened) so you can act on it. select with focus: true shows the tab to the user.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `action` | `"list"`, `"new"`, `"select"`, `"close"`, `"adopt"`, `"release"` | yes |  |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |
| `url` | string | no |  |  | For new: the page to open. |
| `select` | boolean | no | `true` |  | For new: make the opened tab current. |
| `focus` | boolean | no | `false` |  | For select: bring the tab and its window to the front. |
| `force` | boolean | no | `false` |  | For adopt: take a tab another session holds. |
| `browser` | string | no |  |  | Browser alias from status, when several are connected. |

## `navigate`

Open a URL in your current tab (opens a background tab if you have none), or action: back | forward | reload. Waits for the page to load. Does not change what the user is looking at.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `url` | string | no |  |  | Absolute URL, or a host (https:// is added). |
| `action` | `"back"`, `"forward"`, `"reload"` | no |  |  |  |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `snapshot`

Read the page as an accessibility tree (YAML); each element you can act on has a ref ([ref=e5]) to pass as target to click, type, fill_form, evaluate. A ref stays valid until its element is removed or the page navigates. Extra brackets tell state: [empty], [type=email], [value=42], [near="label"] for unnamed fields, [ctx="..."] to tell identical buttons apart, [modal], [hidden] (no ref: open its menu first). Long lists and long text are folded; each fold line says how to see the rest (read target=eX). target: a ref to read only that part. If the first line says the page is not ready, snapshot again. Works in background tabs without the debugging bar.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | no |  |  | Snapshot only this element's subtree. |
| `depth` | integer | no |  | 1 to 50 | Cut the tree below this depth. Default: no limit. |
| `full` | boolean | no | `false` |  | Skip compaction and text folding. |
| `maxChars` | integer | no | `20000` | at least 0 | Size budget (0 = unlimited); long text is folded harder before anything is cut. |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `read`

Read the page (or target) as text: headings, paragraphs, lists, full tables, links, and form fields with their values and refs. main: true skips navigation and footers. Long pages come in slices: pass nextOffset as offset to continue.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | no |  |  | Read only this element. |
| `main` | boolean | no | `false` |  | Only the main content (main, [role=main], or the largest article). |
| `offset` | integer | no | `0` | at least 0 |  |
| `maxChars` | integer | no | `20000` | at least 0 |  |
| `links` | boolean | no | `true` |  | Write links as [text](url). |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `get`

Read one thing about an element: what: text (default) | value | attribute | property | html | state | box; name: the attribute or property (href, dataset.id). target: a ref or a locator. all: true returns every match of a selector. Use it instead of evaluate to read a value.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | yes |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `what` | `"text"`, `"value"`, `"attribute"`, `"property"`, `"html"`, `"state"`, `"box"` | no | `"text"` |  |  |
| `name` | string | no |  |  | Attribute name, or property path (dataset.id), for what: attribute \| property. |
| `all` | boolean | no | `false` |  | Every element the selector matches instead of AMBIGUOUS_TARGET. |
| `maxChars` | integer | no | `5000` | at least 0 | Cut text and html values (0 = unlimited). |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target to exist (it need not be visible). |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `click`

Click an element (target: ref or locator). Works in background tabs. lane: "cdp" sends real mouse input for sites that ignore synthetic clicks or open window.open popups. Returns the element hit and what changed (url, new tabs, dialogs, DOM).

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | yes |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `button` | `"left"`, `"middle"`, `"right"` | no | `"left"` |  |  |
| `doubleClick` | boolean | no | `false` |  |  |
| `modifiers` | `"Alt"`, `"Control"`, `"Meta"`, `"Shift"`[] | no | `[]` |  |  |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `scroll` | `"auto"`, `"center"`, `"none"` | no | `"auto"` |  |  |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `hover`

Hover over an element to open its menu or tooltip. Menus that open only through CSS :hover need lane: "cdp" (real pointer; shows Chrome's debugging bar).

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | yes |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `scroll` | `"auto"`, `"center"`, `"none"` | no | `"auto"` |  |  |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `type`

Replace the text of an input, textarea or rich-text field. target: a ref or selector. submit: true presses Enter after. slowly: true types key by key for autocomplete fields. Returns the field's value afterwards.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | yes |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `text` | string | yes |  |  |  |
| `submit` | boolean | no | `false` |  |  |
| `slowly` | boolean | no | `false` |  |  |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `scroll` | `"auto"`, `"center"`, `"none"` | no | `"auto"` |  |  |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `fill_form`

Set several form controls at once: fields: [{target, value}]. value is a string for text fields and selects (option value or label), true/false for checkboxes, radios and switches, a list for multi-selects. Stops at the first field that fails and says which.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `fields` | object[] | yes |  | 1 to 50 items |  |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `scroll` | `"auto"`, `"center"`, `"none"` | no | `"auto"` |  |  |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `press_key`

Press a key or chord (Enter, Escape, Tab, ArrowDown, Control+A) on target or on the focused element. Enter submits forms, Tab moves focus. lane: "cdp" for keys a site handles only from real keyboards.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `key` | string | yes |  |  |  |
| `target` | string | no |  |  | Optional: element to press on; default the focused one. |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `scroll`

Scroll the page or a container (target), by direction and amount, or to: top | bottom; or bring target into view. Reports whether the end was reached and whether more content loaded. lane: "cdp" uses real wheel input, needed for lazy loading in background tabs.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `direction` | `"up"`, `"down"`, `"left"`, `"right"` | no |  |  |  |
| `amount` | number | no |  | 1 to 100000 |  |
| `to` | `"top"`, `"bottom"` | no |  |  |  |
| `target` | string | no |  |  | A scrollable container, or an element to bring into view. |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `drag`

Drag source element onto target element with real mouse input (CDP lane). Supports pointer and HTML5 drag-and-drop.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `source` | string | yes |  |  | Ref or locator of the element to drag. |
| `target` | string | yes |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `wait_for`

Wait for text to appear (text) or disappear (textGone), for target to become visible / hidden / attached / detached, for url to match, for a new network request (network), or for time seconds. timeout defaults to 10 s.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `text` | string | no |  |  |  |
| `textGone` | string | no |  |  |  |
| `target` | string | no |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `state` | `"visible"`, `"hidden"`, `"attached"`, `"detached"` | no | `"visible"` |  |  |
| `url` | string | no |  |  | Substring of the URL, or /regex/. |
| `network` | string \\| object | no |  |  |  |
| `time` | number | no |  | 0.1 to 60 |  |
| `timeout` | number | no | `10` | 0.1 to 60 |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `take_screenshot`

Screenshot the viewport, the full page (fullPage: true) or one element (target). Saved to a file; the path is returned. Background tabs and full pages use Chrome's debugging bar briefly.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | no |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `fullPage` | boolean | no | `false` |  |  |
| `format` | `"jpeg"`, `"png"` | no |  |  | Default: from path's extension, else jpeg. |
| `path` | string | no |  |  | Absolute path to save to. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `pdf`

Save the current page as a PDF file (CDP lane). Returns path, pages, and bytes.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `path` | string | no |  |  | Absolute destination file path (overwrites when given). |
| `landscape` | boolean | no | `false` |  |  |
| `printBackground` | boolean | no | `true` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `file_upload`

Attach local files (absolute paths) to a file input or to the upload button that opens a file chooser. paths: [] clears it. Returns the files as the page sees them.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | yes |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `paths` | string[] | yes |  |  |  |
| `timeout` | number | no | `5` | 0 to 60 | Seconds to wait for the target. |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `handle_dialog`

Set how dialogs in your tab are answered: accept: true/false, promptText, scope: next | always. By default alert is accepted and confirm/prompt are dismissed; actions report each dialog and the answer given. To accept a dismissed confirm, call this and repeat the action.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `accept` | boolean | yes |  |  |  |
| `promptText` | string | no |  |  |  |
| `scope` | `"next"`, `"always"` | no | `"next"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `evaluate`

Run JS in the page: "() => ...", "(arg) => ...", or "(el, arg) => ..." with target. Supports frame (id, "f2", URL substring, "all"), init (document_start), action (settle outcome), wait, and lane ("auto" falls back to CDP when userScripts is off or target is in a closed shadow root).

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `function` | string | yes |  |  |  |
| `arg` | any | no |  |  |  |
| `target` | string | no |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `frame` | integer \\| string | no |  |  |  |
| `init` | boolean | no | `false` |  | Run at document_start on future loads of this tab. |
| `action` | boolean | no | `false` |  | Wait for the page to settle and return outcome. |
| `wait` | object | no |  | keys: text, textGone, target, state, url, network, time, timeout | Then wait for one wait_for condition. |
| `timeout` | number | no | `30` | 1 to 300 |  |
| `lane` | `"auto"`, `"dom"`, `"cdp"` | no | `"auto"` |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `run`

Run Playwright code for anything the other tools do not cover (drag, coordinates, routes/mocking, emulation, page.on("console" | "pageerror"), or raw CDP domains via await context.newCDPSession(page)). page, context and a persistent state object are in scope; return a value. Shows Chrome's debugging bar while running.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `code` | string | yes |  |  |  |
| `timeout` | number | no | `60` | 1 to 600 |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `network_requests`

List/filter network requests (filter matches URL, method, type, headers, or body; types, status, since, limit, clear) or inspect one (id, body). Request bodies need no debugger; response bodies need captureBodies: true.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `filter` | string | no |  |  |  |
| `types` | `"document"`, `"xhr"`, `"script"`, `"stylesheet"`, `"image"`, `"media"`, `"font"`, `"websocket"`, `"other"`[] | no |  |  | xhr covers fetch too. |
| `status` | integer \\| string | no |  |  |  |
| `since` | integer | no |  | at least 0 |  |
| `limit` | integer | no | `100` | at least 0 | Max items (0 = unlimited), newest first. |
| `id` | integer | no |  | at least 1 |  |
| `body` | boolean | no | `false` |  |  |
| `clear` | boolean | no | `false` |  |  |
| `captureBodies` | boolean | no |  |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `storage`

Read, set, delete, or clear Chrome cookies (including HttpOnly, Incognito, and partitioned CHIPS) without the debugger.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `action` | `"get"`, `"set"`, `"delete"`, `"clear"` | no | `"get"` |  |  |
| `key` | string | no |  |  |  |
| `value` | any | no |  |  |  |
| `url` | string | no |  |  |  |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `downloads`

List, wait for, cancel Chrome downloads, or fetch a URL/target in the page context without the debugger.

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `action` | `"list"`, `"wait"`, `"cancel"`, `"fetch"` | no | `"list"` |  |  |
| `id` | integer | no |  | at least 0 |  |
| `filter` | string | no |  |  |  |
| `limit` | integer | no | `50` | at least 0 | Max items for list (0 = unlimited). |
| `timeout` | number | no | `30` | 1 to 300 |  |
| `url` | string | no |  |  | For fetch: absolute or relative URL to fetch in page. |
| `target` | string | no |  |  | A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...). |
| `path` | string | no |  |  | For fetch: absolute destination file path. |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |
| `browser` | string | no |  |  |  |

## `batch`

Run multiple tool steps in one call, stopping at the first error. Pass steps: [{tool, params}] or newline commands (e.g. click e5, type #q "hi", eval "() => /\d+/").

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `steps` | object[] | no |  | 1 to 50 items |  |
| `commands` | string | no |  |  | Newline-separated command lines (eval keeps backslashes verbatim). |
| `tab` | integer | no |  | at least 0 | Tab id from tabs list. Default: your current tab. |

## `help`

Show concise usage for all tools, or full parameters and examples for one tool (pass tool).

| Parameter | Type | Required | Default | Limits | Meaning |
| --- | --- | --- | --- | --- | --- |
| `tool` | string | no |  |  | Tool name for detailed parameters and examples. |
