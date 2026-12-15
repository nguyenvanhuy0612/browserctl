# `type`

Status: implemented (2026-12-15: Range-based contenteditable edits; native undo is not preserved)
Depends on: `actions.md`, `dom-lane.md`, `targets.md`, `settle.md`, `errors.md`

## Purpose

Put text into an input, textarea or contenteditable element, replacing what is there, and
optionally submit.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `target` | string | yes | | ref or selector | the field |
| `text` | string | yes | | may be empty (clears the field) | the text |
| `submit` | boolean | no | `false` | | press Enter afterwards (`press_key` rules) |
| `slowly` | boolean | no | `false` | | one character at a time with key events, for fields that react per keystroke (autocomplete) |
| `lane` | string | no | `"auto"` | `"auto"`, `"dom"`, `"cdp"` | `"cdp"` runs on the CDP lane with real keyboard input |
| `timeout` | number | no | 5 | 0 to 60 seconds | wait for the target to be actionable (`actions.md`) |
| `scroll` | string | no | `"auto"` | `"auto"`, `"center"`, `"none"` | scrolling before the action (`actions.md`) |
| `wait` | object | no | none | one `wait_for` condition plus `timeout` | wait for it after the action settles (`actions.md`) |
| `tab` | integer | no | current tab | owned tab | which tab |

## Behaviour

1. Resolve the tab and target; actionability as in `tools/click.md` plus editable (not readonly),
   polled up to 5 s.
2. DOM lane, default: Playwright `fill` (`dom-lane.md`): normalize `\r\n` and `\r` to `\n`;
   date/color/range inputs by value; text inputs and textareas through the prototype setter and
   `beforeinput` (`inputType: "insertText"`, `data: text`)/`input`/`change`. If `beforeinput` is
   canceled, do not change the value or dispatch later events. For contenteditable, after focus,
   select the editing host's contents and dispatch cancellable `beforeinput` (`inputType:
   "insertText"`, `data: text`; or `inputType: "deleteContentBackward"`, `data: null` when
   clearing). If not canceled, replace the range with text nodes and a `<br>` for each newline,
   collapse the selection after inserted text (or at the start after clearing), and dispatch a
   matching `input`. If canceled, the page handler owns the edit. Clearing an already-empty field
   (`value === ""` for controls, `innerText === ""` for contenteditable) sends nothing.
   Contenteditable Range edits dispatch untrusted events and do not create native undo history.
   When the range starts and ends in the same text node and the text has no newline, edit that
   text node's data in place (`replaceData`) and put the caret after the inserted text, as native
   typing does, instead of inserting a new text node: an editor that lets the insertion happen
   and reads its own text node back (Lexical's fast path) drops a text node it did not create.
3. DOM lane, `slowly`: normalize `\r\n` and `\r` to `\n`, clear as above when the field is not
   already empty, then per character
   `keydown`, `keypress`, `textInput` (Chrome's legacy text event, which React's `onBeforeInput`
   listens to), `beforeinput` (`inputType: "insertText"`, `data: character`), value update if not
   canceled, matching `input`, `keyup`, the order Chrome uses for real typing (Playwright KB-007).
   Contenteditable insertion and cancellation follow step 2; a newline in a contenteditable is
   Enter and inserts a `<br>`, while a newline in a textarea inserts a newline. A newline in a
   single-line input is ignored without key events; it is not interpreted as Enter.
   In a contenteditable, yield one task after each character (a `MessageChannel` message, which
   Chrome does not throttle in background tabs), so an editor that renders its model
   asynchronously has rendered before the next key. Keys go to the focused element, as real
   typing and the CDP lane do: when the page moves focus while typing, the remaining characters
   follow it, and the value read back is still the target's. The call is bounded: the daemon
   allows 5 s plus 25 ms per character (measured 2026-12-15: 3 to 8 ms per character on Trix and
   Lexical in a background tab), passes the page runtime that moment as an absolute `deadline`
   (epoch milliseconds; daemon and browser share a clock, the daemon being local) and waits 5 s
   past it for the answer. The runtime answers `TIMEOUT`, naming how many characters it typed,
   when the deadline has passed at either of two points: immediately before the first key (after
   focusing the field, for every kind of field), and, in a contenteditable, at the yield after
   each character, except that after the last character the call succeeds. Typing therefore
   never continues after the call has failed. A call without a `deadline` (an older daemon) is
   not bounded. Inputs and textareas are typed without yielding, so they get only the check
   before the first key. Not covered: Draft.js key by key (the first
   character typed after the clear and a following Enter are lost and its page throws; measured
   2026-12-15 on `draftjs.org`, DOM lane, background tab); the default `type` works there, and
   `lane: "cdp"` types with real input.
4. CDP lane: Playwright `locator.fill`, or, for `slowly`, `locator.fill("")` when the field is not
   empty and then `locator.pressSequentially`.
5. `submit`: `press_key` Enter on the field, after step 6.
6. Read the value back. A contenteditable field for which `beforeinput` was dispatched (DOM lane)
   is read a second time, in the next call to the page and before `submit`, whether the page
   canceled the event or the runtime inserted the range: editors such as Facebook's Lexical cancel
   the insertion and render the text a microtask later (measured
   2026-11-14: `"\n"` right after the input events, the full text one call later). The runtime
   keeps the element it typed into for that read, so the target is not resolved again; if the
   editor has replaced the element meanwhile, the first read is kept. Inputs, textareas and the
   CDP lane (Playwright reads after its own wait) are read once. In the CDP lane, a field that is
   gone by then (typing made the page navigate) reads as `null` after at most 1 s.
7. `submit` (step 5) runs after the read-back, so `value` is what was typed, not the field after
   the form handled Enter. Settle; return.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` \| `"cdp"` | yes | |
| `resolved` | as in `click` | yes | |
| `value` | string \| null | yes | the field's value (or text for contenteditable) after typing; null when the field left the page |
| `outcome` | as in `click` | yes | |
| `waited` | object \| null | yes | the `wait` result, null without `wait` (`actions.md`) |
| `hint` | string \| null | yes | set when `wait` timed out (`actions.md`) |

A `value` that differs from `text` is not an error (masks, formatters); the agent sees both.

## Errors

`NO_TAB`, `TAB_NOT_OWNED`, `TAB_CLOSED`, `PAGE_UNSCRIPTABLE`, `REF_NOT_FOUND`, `TARGET_NOT_FOUND`,
`AMBIGUOUS_TARGET`, `INVALID_TARGET`, `TARGET_HIDDEN`, `TARGET_DISABLED`, `TARGET_NOT_EDITABLE`
(not a text field, readonly after 5 s, `input[type=number]` given letters), `DEBUGGER_CANCELED`,
`DEBUGGER_BUSY`, `INVALID_PARAMS`, `TIMEOUT` (`slowly` in the DOM lane past its budget, step 3;
the message names the characters typed).

## Tool description (what the agent reads)

```text
Replace the text of an input, textarea or rich-text field. target: a ref or selector. submit:
true presses Enter after. slowly: true types key by key for autocomplete fields. Returns the
field's value afterwards.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| TYPE-U01 | unit | characters for `slowly`: `aB é` | each keeps its text; letters get their key code; `é`, outside the layout, is typed as text |
| TYPE-E01 | live | React-style tracked input | page's input handler sees the value |
| TYPE-E02 | live | `slowly` on an autocomplete that listens to `keydown` | suggestions appear |
| TYPE-E03 | live | `submit` in a form without a submit button | form submitted |
| TYPE-E04 | live | masked phone field | `value` shows the mask |
| TYPE-E05 | live | editor that cancels `beforeinput` and renders its model a microtask later (Lexical-like); then an input whose form clears it on Enter, with `submit` | `value` equals the text in both cases |
| TYPE-E07 | live | contenteditable with a focus handler that changes selection; multiline fill, printable key insertion, Enter, then CDP undo | event payloads and `isTrusted`, `<br>` structure, selection after focus and insertion, CDP undo leaves Range-edited text unchanged |
| TYPE-E08 | live | `slowly` with `\r\n` in a single-line input inside a form | normalized newline is ignored without key events; resulting value and no form submission |
| TYPE-E09 | live | input whose `beforeinput` handler cancels a fill | value unchanged; no later `input` or `change` event |
| TYPE-E11 | live | `slowly` into a contenteditable whose key handler blocks long enough to exhaust the budget | `TIMEOUT` naming the characters typed; the text does not grow afterwards |
| TYPE-E10 | live | contenteditable editor that cancels `beforeinput` only while its text node is not rendered, otherwise reads its own text node back on `input` and drops every other node at its next render (Lexical's fast path); `slowly`, then a printable key | every character reaches the editor's model; the editor holds one text node |
| TYPE-S01 | site | Facebook search box | value set, no Enter, no bar |
| FI-001, FI-002, FI-004..FI-007, FI-010..FI-017, FI-020..FI-024, FI-026..FI-034, FI-036 | live | Playwright fill cases | both lanes |
| FI-009 | live | `input` event composed across shadow DOM | both lanes |
| KB-001, KB-007 | live | typing into a textarea; event order | `slowly` and CDP lane |
| TYPE-E06 | live | playwright-mcp `type.spec.ts`: `submit` (the page's key handler sees Enter with the value), `slowly` (one `keydown` per character), no `submit` | the value; the handler's log |

Not adopted: FI-003, FI-018, FI-019 (API misuse that our parameter validation refuses earlier);
FI-025 (focus in another frame: adopted once frame tests exist).
