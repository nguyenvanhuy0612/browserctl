# browserctl

[![npm version](https://img.shields.io/npm/v/browserctl-mcp)](https://www.npmjs.com/package/browserctl-mcp)
[![GitHub](https://img.shields.io/badge/GitHub-nguyenvanhuy0612%2Fbrowserctl-181717)](https://github.com/nguyenvanhuy0612/browserctl)
[![Node.js](https://img.shields.io/node/v/browserctl-mcp)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/browserctl-mcp)](LICENSE)

**Let AI agents browse, read, and take action in the Chrome browser you already use — privately, locally, and in the background.**

`browserctl` ([github.com/nguyenvanhuy0612/browserctl](https://github.com/nguyenvanhuy0612/browserctl), npm package [`browserctl-mcp`](https://www.npmjs.com/package/browserctl-mcp)) connects AI assistants to your existing Chrome, Edge, Brave, Arc, or Vivaldi browser. Instead of opening an empty browser where every site is logged out, `browserctl` keeps your signed-in sessions intact while agents work quietly in separate background tabs so your own browsing is never interrupted.

- **Your real sessions:** Works with sites you are already logged into (dashboards, email, internal tools, 2FA apps) with no cookie exporting or repeated sign-ins.
- **Stays out of your way:** Agents use their own background tabs without changing your active tab or window focus.
- **Multi-agent and multi-profile:** Multiple AI sessions and multiple browser profiles can run side by side without interfering with each other.
- **Instant user control:** Pause or resume all agent access at any time with one click on the **Stop / Resume** button in the Chrome toolbar popup.
- **Works everywhere:** macOS, Windows, and Linux; **Claude Code, Cursor, Claude Desktop, Codex, VS Code, Windsurf, Gemini CLI, Antigravity**, plus a built-in **CLI** and **local HTTP API**.

---

## Quick Start

Requires **Node.js 22+** and **Chrome 135+** (or Edge, Brave, Arc, Vivaldi).

### 1. Install `browserctl`

```bash
npm install -g browserctl-mcp
```

### 2. Load the Browser Extension

```bash
browserctl extension path
```

This copies the extension to a permanent folder (such as `~/.browserctl/extension`) and prints its path. Then in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the folder printed above.
3. Open the extension's **Details** and turn on **Allow User Scripts** so page scripts work smoothly on strict websites.

After future upgrades, run `browserctl extension path` again and click **Reload** in `chrome://extensions`. From 1.0.7 on, the background service updates itself on the next call; when upgrading from an older version, run `browserctl daemon stop` once.

### 3. Connect Your AI Assistant

**Claude Code:**

```bash
claude mcp add browserctl -s user -- browserctl-mcp
```

**Cursor, Claude Desktop, Windsurf, VS Code, Codex, Antigravity, and other MCP clients:**

```json
{
  "mcpServers": {
    "browserctl": {
      "command": "browserctl-mcp"
    }
  }
}
```

> **Optional Compact Mode:** Add `"env": { "BROWSERCTL_MCP_PROFILE": "compact" }` to load only the 13 core tools into your assistant's context; agents can inspect any other tool on demand with `help`.

### 4. Verify

Restart your AI assistant and ask it to check `browserctl` status, or run:

```bash
browserctl status --pretty
```

---

## What Agents Can Do

`browserctl` provides **25 tools** (full parameter reference in [docs/TOOLS.md](docs/TOOLS.md), or on demand via `help`):

| Category | Tools | Capabilities |
| --- | --- | --- |
| **Navigation & Tabs** | `status`, `tabs`, `navigate`, `wait_for` | Check browser health, manage background tabs, adopt user tabs, navigate, and wait for text, elements, URLs, or network calls |
| **Reading Pages** | `snapshot`, `read`, `get` | Capture compact interactive page maps, extract readable text and full tables, or read a single element value or state |
| **Page Interaction** | `click`, `hover`, `type`, `fill_form`, `press_key`, `scroll`, `drag`, `handle_dialog` | Click, hover, fill forms, type into rich-text editors (Lexical, ProseMirror, Slate, Trix, Draft.js) and autocomplete fields, drag and drop, and answer dialogs |
| **Files & Media** | `take_screenshot`, `pdf`, `file_upload`, `downloads` | Capture viewport, full-page, or element screenshots; export pages to PDF; upload local files; manage downloads or fetch files directly from the current page |
| **Advanced & Workflows** | `storage`, `network_requests`, `evaluate`, `run`, `batch`, `help` | Manage cookies, inspect network requests and responses, run JavaScript or custom automation scripts, batch multiple steps in one call, and query live tool docs |

### CLI and Local HTTP API

Every tool works directly from your terminal or from scripts in any language:

```bash
browserctl tools                                   # list all commands
browserctl navigate --url https://example.com
browserctl read --main
browserctl pdf --landscape --path ./page.pdf
browserctl daemon status                           # also: daemon start, daemon stop
```

```python
import json, urllib.request

def call(tool, **params):
    req = urllib.request.Request(
        f"http://127.0.0.1:8765/tools/{tool}",
        data=json.dumps(params).encode(),
        headers={"content-type": "application/json", "x-browserctl-session": "my-script"},
    )
    return json.load(urllib.request.urlopen(req))

call("navigate", url="https://example.com")
print(call("read", main=True)["text"])
```

---

## How It Works

Everything runs locally on your machine with no cloud proxy or external servers:

```text
AI Assistant (MCP) / CLI / Scripts
               |
               |  Local HTTP (127.0.0.1)
               v
     browserctl Daemon          Manages sessions, tab ownership, and activity logs
               |
               |  Local WebSocket
               v
     Browser Extension          Drives background tabs, provides Stop / Resume control
               |
               v
     Your Browser Tabs          Your existing profiles and signed-in sessions
```

`browserctl` uses two seamless modes automatically:

- **Standard mode (default):** Handles everyday browsing — reading pages, clicking, typing, forms, scrolling, cookies, downloads, and page scripts — quietly in the background.
- **Full browser mode (automatic when needed):** Activates on demand for tasks requiring deeper browser control (such as drag-and-drop, PDF export, full-page or background screenshots, custom upload pickers, or response body inspection) and releases the tab automatically once idle.

---

## Privacy, Configuration, and Troubleshooting

- **100% local and private:** Listens only on `127.0.0.1` and blocks requests from websites you visit (see [SECURITY.md](SECURITY.md)).
- **Stop / Resume kill switch:** Click the `browserctl` icon in Chrome's toolbar and press **Stop** to halt all agent activity immediately until you click **Resume**.
- **Audit trail:** Every call is logged locally to `~/.browserctl/calls.jsonl`. Because agents use your signed-in browser sessions, grant them the same trust you would give someone using your computer.

### Optional Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `BROWSERCTL_PORT` | `8765` | Local service port (match in the extension popup if changed) |
| `BROWSERCTL_HOME` | `~/.browserctl` | Folder for saved outputs, sessions, logs, and the unpacked extension |
| `BROWSERCTL_MCP_PROFILE` | `full` | Set to `compact` to expose only the 13 core tools |
| `BROWSERCTL_DETACH_IDLE` | `30` | Idle seconds before full browser mode releases a tab |
| `BROWSERCTL_SESSION_IDLE` | `300` | Idle seconds before an inactive session releases its tabs |
| `BROWSERCTL_AUTO_START` | | Set to `manual` to start/stop the background service yourself |
| `BROWSERCTL_CLOSE_TABS` | | Set to `1` to close tabs opened by a session when it ends |

### Quick Fixes

- **Extension says daemon not running:** Start your AI assistant or run `browserctl daemon start`.
- **Agent says `browserctl` is paused:** Open the extension popup in Chrome and click **Resume**.
- **Extension outdated after upgrade:** Run `browserctl extension path`, then click **Reload** in `chrome://extensions`.
- **Scripts blocked on strict sites:** Enable **Allow User Scripts** in the extension's **Details**.

---

## Development and License

```bash
git clone https://github.com/nguyenvanhuy0612/browserctl.git
cd browserctl
npm install && npm run build
npm test                          # unit tests
npm run test:live                 # live browser test suite (headless, no window)
npm run test:live:headed          # the few live tests that need a window (screen unlocked)
npm run preflight                 # full validation gates
node tests/eval/run.js --scripted # hard-task benchmark baseline
```

Documentation: [docs/TOOLS.md](docs/TOOLS.md) | [specs/README.md](specs/README.md) | [CHANGELOG.md](CHANGELOG.md) | [SECURITY.md](SECURITY.md)

Licensed under the [MIT License](LICENSE).
