# `pdf`

Status: approved (2026-12-23: save the current page as PDF via CDP Page.printToPDF)
Depends on: `relay.md`, `sessions.md`, `errors.md`

## Purpose

Save the page as a PDF file using CDP `Page.printToPDF`, without requiring the agent to write a
`run` script.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `path` | string | no | `~/.browserctl/out/<safeTitle>.pdf` | absolute path on the daemon's host; a relative one is `INVALID_PARAMS`, nothing is printed (the CLI resolves `--path` first, `interface.md`) | where to save (overwrites when explicit; auto-named files append ` (1)`, ` (2)`... via exclusive create to avoid overwriting) |
| `landscape` | boolean | no | `false` | | print in landscape orientation |
| `printBackground` | boolean | no | `true` | | include background graphics and colors |
| `tab` | integer | no | session's current tab | owned tab | which tab |

## Behaviour

1. Resolve the owned `tab`.
2. Attach the CDP lane (`lane: "cdp"`) and send `Page.printToPDF` with `printBackground`,
   `landscape`, and `preferCSSPageSize: true`.
3. Determine the output path:
   - When `path` is given, create parent directories if needed and overwrite the file.
   - When `path` is omitted, derive the filename from `document.title` (fallback `"page"`) sanitized
     with `safeFileName()` + `.pdf` under `$BROWSERCTL_HOME/out/`, appending ` (1)`, ` (2)`... with
     exclusive `wx` writes so existing files are never overwritten.
4. Count PDF pages from the generated buffer (`/\/Type\s*\/Page(?![a-zA-Z])/g`) and return
   `{ lane: "cdp", path, pages, bytes }`.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"cdp"` | yes | always `"cdp"` |
| `path` | string | yes | absolute path of the saved PDF |
| `pages` | integer | yes | detected page count (at least 1 when PDF is valid) |
| `bytes` | integer | yes | file size in bytes |

## Errors

`NO_TAB`, `TAB_NOT_OWNED`, `TAB_CLOSED`, `DEBUGGER_CANCELED`, `DEBUGGER_BUSY`, `PAUSED`,
`INVALID_PARAMS`.

## Tool description (what the agent reads)

```text
Save the current page as a PDF file (CDP lane). Returns path, pages, and bytes.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| PDF-U01 | unit | `safeFileName` sanitization, reserved Windows names, non-overwriting `(1)`/`(2)` auto-naming, explicit `path` overwrite, and PDF page counting, a relative `path` | sanitized names, non-overwriting sequence, explicit overwrite, exact page count and bytes; a relative `path` is `INVALID_PARAMS` |
| PDF-E01 | live | save fixture page as PDF (default path and explicit `landscape: true` path) | files start with `%PDF-`, `pages >= 1`, `bytes > 0`, `lane: "cdp"` |

## Edge cases left out

| Case | Why |
| --- | --- |
| Custom margins, header/footer templates, page ranges | available through `run` via `page.pdf(...)` / `Page.printToPDF` |

## Open questions

None.
