# `help`

Status: approved (2026-12-23: on-demand help channel generated from the tool registry)
Depends on: `interface.md`, `errors.md`

## Purpose

Return concise documentation for every tool (or full parameter details and examples for one tool)
on demand from the live tool registry, keeping base tool schemas lean while giving agents a
built-in reference channel.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `tool` | string | no | | name of a registered tool | omit for the overview of all tools; pass a tool name for its full parameters, defaults, limits and examples |

## Behaviour

1. Touches no browser or tab.
2. When `tool` is omitted, returns a compact Markdown overview listing every registered tool with a
   one-line description, target selector shorthands (`e5`, `f1e3`, CSS, `role=`, `text=`, `label=`,
   `placeholder=`, `testid=`, `alt=`, `title=`, `name=`, `xpath=`, `>>`), lane semantics (`auto`,
   `dom`, `cdp`), and `batch` command syntax.
3. When `tool` is provided, looks up the tool in the registry (failing with `INVALID_PARAMS` if
   unknown) and returns its full description, parameter table (name, type, required, default,
   limits, description), and curated usage notes/examples.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `tool` | string \| null | yes | requested tool name, or `null` for the overview |
| `text` | string | yes | Markdown help text (returned as a second unescaped text block over MCP) |

## Errors

`INVALID_PARAMS` when `tool` does not match a registered tool name or an unknown parameter is passed.

## Tool description (what the agent reads)

```text
Show concise usage for all tools, or full parameters and examples for one tool (pass tool).
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| HELP-U01 | unit | `help` with no args, with `tool: "click"`, and with unknown `tool: "nope"` | overview lists all registered tools; single-tool help includes parameters/defaults; unknown tool returns `INVALID_PARAMS` |

## Edge cases left out

| Case | Why |
| --- | --- |
| Static copy of `docs/TOOLS.md` | generating directly from the live registry ensures `help` can never drift from active schemas |

## Open questions

None.
