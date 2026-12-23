# `drag`

Status: approved (2026-12-23: pointer/HTML5 drag-and-drop between source and target)
Depends on: `relay.md`, `targets.md`, `actions.md`, `settle.md`, `errors.md`

## Purpose

Drag a source element onto a target element using real pointer input in the CDP lane, supporting
both pointer-driven boards and HTML5 drag-and-drop without requiring a `run` script.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `source` | string | yes | | ref or locator (`targets.md`) | element to drag |
| `target` | string | yes | | ref or locator (`targets.md`) | destination element to drop onto |
| `timeout` | number | no | `5` | `0` to `60` seconds | actionability timeout for `source` and `target` (`actions.md`) |
| `wait` | object | no | none | one `wait_for` condition plus `timeout` | wait after drag settles (`actions.md`) |
| `tab` | integer | no | session's current tab | owned tab | which tab |

## Behaviour

1. Validate `wait` (`actions.md`) and resolve the owned `tab`.
2. Run inside `daemon.act(ref, ...)` on the CDP lane (`lane: "cdp"`):
   - Verify tab visibility via `ensureVisible()` (`relay.md`), failing with `TAB_HIDDEN` if Chrome
     refuses to render the background tab.
   - Resolve `source` and `target` (refs or Playwright locators, including frame refs) and execute
     Playwright `sourceLocator.dragTo(targetLocator, { timeout })`.
3. Settle (`settle.md`), run optional `wait` (`actions.md`), and return
   `{ lane: "cdp", source: { by }, target: { by }, outcome, waited, hint }`.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"cdp"` | yes | always `"cdp"` |
| `source` | `{by}` | yes | how `source` was resolved |
| `target` | `{by}` | yes | how `target` was resolved |
| `outcome` | object | yes | what changed (`settle.md`) |
| `waited` | object \| null | yes | `wait` outcome (`actions.md`) |
| `hint` | string \| null | yes | next-step hint when `wait` failed |

## Errors

`NO_TAB`, `TAB_NOT_OWNED`, `TAB_CLOSED`, `TAB_HIDDEN`, `REF_NOT_FOUND`, `TARGET_NOT_FOUND`,
`AMBIGUOUS_TARGET`, `INVALID_TARGET`, `TARGET_HIDDEN`, `TARGET_DISABLED`, `TARGET_COVERED`,
`DEBUGGER_CANCELED`, `DEBUGGER_BUSY`, `PAUSED`, `TIMEOUT`, `INVALID_PARAMS`.

## Tool description (what the agent reads)

```text
Drag source element onto target element with real mouse input (CDP lane). Supports pointer and HTML5 drag-and-drop.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| DRAG-U01 | unit | parameter validation (missing `source`/`target`, invalid `wait`, unknown parameter) and CDP dispatch | `INVALID_PARAMS` on bad args; delegates to CDP drag and returns `lane: "cdp"` + `outcome` |
| DRAG-E01 | live | drag a card between columns on both a pointer-drag board and an HTML5 `draggable` fixture in a background tab | card moves to destination column, `lane: "cdp"`, DOM change reported in `outcome` |

## Edge cases left out

| Case | Why |
| --- | --- |
| Dragging by raw `(x, y)` coordinates or intermediate hover waypoints | available through `run` via `page.mouse` |

## Open questions

None.
