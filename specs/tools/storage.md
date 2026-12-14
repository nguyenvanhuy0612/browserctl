# `storage`

Status: approved (2026-12-14: Chrome cookies including `HttpOnly`, Incognito `cookieStoreId`, CHIPS `partitionKey`, and tabless browser-wide `get`/`clear`)
Depends on: `architecture.md`, `dom-lane.md`, `sessions.md`, `errors.md`

## Purpose

Read, set, delete, or clear Chrome cookies (including `HttpOnly`, `Secure`, `SameSite`, Incognito
cookie stores, and CHIPS partitioned cookies via `chrome.cookies`) in the DOM lane without Chrome's
debugging bar. For `localStorage`, `sessionStorage`, `IndexedDB`, or `CacheStorage`, use `evaluate`.

## Parameters

| Name | Type | Required | Default | Allowed values / constraints | Meaning |
| --- | --- | --- | --- | --- | --- |
| `action` | string | no | `"get"` | `get`, `set`, `delete`, `clear` | operation |
| `key` | string | no | | non-empty string | cookie name |
| `value` | any | no | | string or cookie options object `{value, domain?, path?, secure?, httpOnly?, sameSite?, expirationDate?, partitionKey?, storeId?}` | value to write for `set` |
| `url` | string | no | current tab URL | non-empty string | cookie URL |
| `tab` | integer | no | current tab | owned tab (optional when `url` is given or for browser-wide `get`/`clear`) | which tab |

Unknown parameters are refused with `INVALID_PARAMS`, naming the valid ones.

## Behaviour

1. All operations run in the DOM lane (`lane: "dom"`), never attaching `chrome.debugger`.
2. Uses `chrome.cookies.getAll` (with `partitionKey: {}` so CHIPS partitioned cookies are included
   alongside unpartitioned ones), `chrome.cookies.set`, and `chrome.cookies.remove`.
3. When a tab is resolved, its `cookieStoreId` (from `tabs.get`) is forwarded automatically so
   Incognito tabs read and write their own cookie store. When `tab` is omitted and `url` is given
   (or `action` is `get`/`clear` with no current tab), no owned tab is required.
4. `get`: queries cookies by optional `url`, `key`, and `storeId`, returning `{ lane: "dom", cookies, count }`.
5. `set`: requires `key` and `url` (explicit or from tab). Accepts either a primitive `value` or an
   options object. Returns `{ lane: "dom", cookie }`.
6. `delete`: requires `key` and `url` (explicit or from tab). Returns `{ lane: "dom", removed }`.
7. `clear`: lists cookies matching `url`/`storeId`, removes each one (preserving each cookie's
   `storeId` and `partitionKey`), and returns `{ lane: "dom", cleared }`.

## Result

| Field | Type | Always present | Meaning |
| --- | --- | --- | --- |
| `lane` | `"dom"` | yes | always `"dom"` |
| `cookies` / `cookie` | array \| object | `get` / `set` | returned cookie data |
| `count` / `cleared` / `removed` | integer \| boolean | per `action` | operation summary |

## Errors

| Code | When | `hint` text |
| --- | --- | --- |
| `INVALID_PARAMS` | missing required `key` or `url` on `set`/`delete`, or unknown parameter | describes missing or invalid parameter |
| `NO_BROWSER` | no browser connected | default `NO_BROWSER` hint |
| `NO_TAB` | tab required (`set`/`delete` without `url`) and session has none | default `NO_TAB` hint |
| `TAB_NOT_OWNED` | `tab` not owned by session | default `TAB_NOT_OWNED` hint |

## Tool description (what the agent reads)

```text
Read, set, delete, or clear Chrome cookies (including HttpOnly, Incognito, and partitioned CHIPS) without the debugger.
```

## Tests

| ID | Kind | Case | Asserts |
| --- | --- | --- | --- |
| STO-E01 | live | set, inspect and delete a fixture HttpOnly cookie | visible to the tool but not to page JS |
| STO-U01 | unit | `get` with `url` without a tab, `set` with options object (`httpOnly`, `secure`), `delete`, and `clear` | wire methods `cookies.getAll`, `cookies.set`, `cookies.remove` called with exact params; `lane: "dom"` |
| STO-U02 | unit | CHIPS `partitionKey` preserved on `get`/`clear`, Incognito `cookieStoreId` forwarded from tab, and browser-wide `get` without a tab or `url` | `storeId` and `partitionKey` forwarded accurately |
| STO-U03 | unit | validation errors: `set`/`delete` without `key` or unknown action | returns `INVALID_PARAMS` for each |

## Edge cases left out

| Case | Why |
| --- | --- |
| `localStorage`, `sessionStorage`, `IndexedDB`, `CacheStorage` | Accessible directly via `evaluate` without the debugger |

## Open questions

None.
