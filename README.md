# browserctl

[![npm version](https://img.shields.io/npm/v/browserctl-mcp)](https://www.npmjs.com/package/browserctl-mcp)
[![GitHub](https://img.shields.io/badge/GitHub-nguyenvanhuy0612%2Fbrowserctl-181717)](https://github.com/nguyenvanhuy0612/browserctl)
[![Node.js](https://img.shields.io/node/v/browserctl-mcp)](https://nodejs.org)
[![License: MIT](https://img.shields.io/npm/l/browserctl-mcp)](LICENSE)

**Let AI agents browse, read, and take action in the Chrome browser you already use — privately, locally, and in the background.**

`browserctl` ([github.com/nguyenvanhuy0612/browserctl](https://github.com/nguyenvanhuy0612/browserctl), npm package [`browserctl-mcp`](https://www.npmjs.com/package/browserctl-mcp)) connects AI assistants such as **Claude Code, Cursor, Claude Desktop, Codex, VS Code, Windsurf, Gemini CLI, and Antigravity** to your own Chromium browser.

Instead of opening a separate, empty browser where you have to sign in again to every website, `browserctl` works inside your existing browser profile — keeping your logins, cookies, and workspace sessions intact while running in separate background tabs so your own browsing is never interrupted.

---

## Contents

- [What browserctl Does](#what-browserctl-does)
- [Supported Platforms and AI Apps](#supported-platforms-and-ai-apps)
- [How It Works (Architecture)](#how-it-works-architecture)
- [Quick Start](#quick-start)
- [Connect Your AI Assistant](#connect-your-ai-assistant)
- [What Agents Can Do (Tools Overview)](#what-agents-can-do-tools-overview)
- [Command Line and Local API](#command-line-and-local-api)
- [Privacy, Safety, and User Control](#privacy-safety-and-user-control)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [For Developers](#for-developers)
- [License](#license)

---

## What browserctl Does

- **Uses your real browser sessions:** Work directly with sites you are already logged into (dashboards, internal tools, email, project trackers, SaaS apps) without exporting cookies or re-entering passwords and 2FA codes.
- **Stays out of your way:** Agents open and work inside their own background tabs. Your active tab and window focus do not change unless you ask the agent to bring a tab to the front.
- **Smooth everyday browsing, full capability when needed:** Routine reading, clicking, typing, form filling, scrolling, and downloads run quietly in the background. When a website requires deeper browser interaction — such as drag-and-drop, PDF export, full-page screenshots, or custom upload pickers — `browserctl` handles it automatically and cleans up once finished.
- **Works across rich web apps:** Handles modern single-page apps, dynamic forms, nested components, iframes, autocomplete inputs, and rich-text editors (such as Lexical, ProseMirror, Slate, Trix, and Draft.js).
- **Supports multiple agents and multiple browser profiles:** Each AI session keeps track of its own tabs so agents do not interfere with each other. You can connect several browser profiles (for example, a personal Chrome and a work Edge) at the same time.
- **One setup, three ways to use it:** Works as an **MCP server** for AI assistants, a **command-line tool (CLI)** in your terminal, and a **local HTTP API** for Python or custom scripts.
- **Instant Stop / Resume button:** Pause or resume all agent access at any moment with one click inside the Chrome toolbar popup.

---

## Supported Platforms and AI Apps

### AI Clients (via MCP)

- **Claude Code**
- **Cursor**
- **Claude Desktop**
- **OpenAI Codex**
- **VS Code** (MCP-compatible extensions)
- **Windsurf**
- **Gemini CLI** and **Antigravity**
- Any other tool supporting the **Model Context Protocol (MCP)**

### Browsers

- **Google Chrome** (version 135 or newer)
- **Microsoft Edge**
- **Brave**
- **Arc**, **Vivaldi**, and other Chromium-based desktop browsers

### Operating Systems

- **macOS**
- **Windows**
- **Linux**

---

## How It Works (Architecture)

Everything runs locally on your computer. No cloud relay or third-party server sits between your AI assistant and your browser.

```text
+-----------------------+
|  AI Assistant (MCP)   |
|  Terminal (CLI)       |
|  Scripts (HTTP API)   |
+-----------+-----------+
            |
            |  Local connection (127.0.0.1)
            v
+-----------------------+
|   browserctl Daemon   |  Manages sessions, tab ownership,
|   (Background Service)|  tool requests, and activity logs
+-----------+-----------+
            |
            |  Local WebSocket
            v
+-----------------------+
|   Browser Extension   |  Connects to your Chrome / Edge / Brave,
|   (Toolbar Popup)     |  runs actions in background tabs,
+-----------+-----------+  provides Stop / Resume control
            |
            v
+-----------------------+
|   Your Browser Tabs   |  Your existing logins and profiles
+-----------------------+
```

### Two Seamless Operating Modes

1. **Standard mode (default):** Handles day-to-day browsing — reading page structure and text, clicking buttons, filling forms, scrolling, managing cookies and downloads, and running page scripts — quietly in the background.
2. **Full browser mode (automatic when needed):** Automatically activates for tasks that require native browser-level control (such as drag-and-drop, printing a page to PDF, capturing background or full-page screenshots, handling custom file pickers, or inspecting full network response bodies), then disconnects automatically after a short idle period.

---

## Quick Start

### Prerequisites

- **Node.js** 22 or newer ([nodejs.org](https://nodejs.org))
- **Google Chrome** 135+ (or Edge, Brave, Arc)

### Step 1: Install `browserctl`

Open a terminal and install the package globally:

```bash
npm install -g browserctl-mcp
```

### Step 2: Install the Browser Extension

Copy the bundled extension into a permanent folder on your computer:

```bash
browserctl extension path
```

This prints a folder path (for example `~/.browserctl/extension` on macOS/Linux, or `%USERPROFILE%\.browserctl\extension` on Windows). Next, load it into your browser:

1. Open `chrome://extensions` in your browser.
2. Turn on **Developer mode** (top-right corner).
3. Click **Load unpacked** and choose the folder printed above.
4. Click **Details** on the `browserctl` extension and turn on **Allow User Scripts** (recommended so page scripts work smoothly on strict websites).

> **Tip when updating:** After upgrading `browserctl-mcp` to a newer version, run `browserctl extension path` again and click **Reload** on `browserctl` in `chrome://extensions`. The background service updates itself automatically on the next call.

---

## Connect Your AI Assistant

### Claude Code

```bash
claude mcp add browserctl -s user -- browserctl-mcp
```

### Cursor, Claude Desktop, Windsurf, VS Code, and Other MCP Clients

Add `browserctl` to your client's MCP configuration:

```json
{
  "mcpServers": {
    "browserctl": {
      "command": "browserctl-mcp"
    }
  }
}
```

### Compact Mode (Optional)

If you want a smaller set of core tools loaded into your AI assistant's context, set `BROWSERCTL_MCP_PROFILE` to `compact`. Agents can still look up full instructions anytime using the built-in `help` tool:

```json
{
  "mcpServers": {
    "browserctl": {
      "command": "browserctl-mcp",
      "env": {
        "BROWSERCTL_MCP_PROFILE": "compact"
      }
    }
  }
}
```

### Verify Your Setup

Restart your AI assistant and ask it to check `browserctl` status, or run this in your terminal:

```bash
browserctl status --pretty
```

If anything is missing (such as the extension not connected yet or **Allow User Scripts** turned off), `status` tells you exactly what to enable.

---

## What Agents Can Do (Tools Overview)

`browserctl` includes **25 focused tools** covering everyday browsing through advanced automation. Full parameter details are documented in [docs/TOOLS.md](docs/TOOLS.md) and available on demand through the `help` tool.

### Navigation and Tabs

| Tool | What it does |
| --- | --- |
| `status` | Check connected browsers, setup health, pause state, and active tabs |
| `tabs` | List, open, switch, close, adopt an existing user tab, or release a tab |
| `navigate` | Open a URL, go back or forward, or reload a page and wait for it to finish loading |
| `wait_for` | Wait until specific text, an element, a URL, a network request, or a timer completes |

### Reading Pages

| Tool | What it does |
| --- | --- |
| `snapshot` | Capture a compact map of interactive elements and page structure for the AI |
| `read` | Extract readable page text, headings, full tables, and current form values |
| `get` | Read a single value, attribute, state, or position from one element |

### Interacting with Pages

| Tool | What it does |
| --- | --- |
| `click` | Click a button, link, or control and report what changed on the page |
| `hover` | Hover over an element to reveal menus or tooltips |
| `type` | Type or replace text in fields and rich-text editors (supports key-by-key typing for autocomplete) |
| `fill_form` | Fill multiple form fields, dropdowns, checkboxes, and toggles in one step |
| `press_key` | Press a keyboard key or shortcut (such as Enter, Escape, or Select All) |
| `scroll` | Scroll the page or an inner container, or bring an element into view |
| `drag` | Drag and drop an item onto another area (works with Kanban boards and draggable lists) |
| `handle_dialog` | Choose how browser alerts, confirmations, and prompts are answered |

### Files, Screenshots, and Exports

| Tool | What it does |
| --- | --- |
| `take_screenshot` | Capture the visible viewport, an entire scrollable page, or a single element |
| `pdf` | Save the current page as a PDF file (portrait or landscape) |
| `file_upload` | Attach local files to standard upload fields or custom upload buttons |
| `downloads` | List, wait for, cancel browser downloads, or fetch a file directly from the current page |

### Data, Scripting, and Workflows

| Tool | What it does |
| --- | --- |
| `storage` | View, set, delete, or clear browser cookies |
| `network_requests` | Inspect network activity, filter requests, and view request/response payloads |
| `evaluate` | Run custom JavaScript inside a page or iframe |
| `run` | Run multi-step browser automation scripts for specialized tasks (such as request mocking) |
| `batch` | Execute multiple predictable steps in a single call, stopping immediately if any step fails |
| `help` | Look up concise tool summaries or full parameter documentation and examples on demand |

---

## Command Line and Local API

### Using the CLI

Every tool can be run directly from your terminal:

```bash
browserctl tools                                   # list all available commands
browserctl help --tool pdf                         # show full options and examples for a tool
browserctl navigate --url https://example.com
browserctl read --main
browserctl take_screenshot --fullPage
browserctl pdf --landscape --path ./page.pdf
browserctl daemon status                           # also: daemon start, daemon stop
```

Add `--pretty` for readable formatted JSON output, or `--session <name>` to keep separate tab sessions for different scripts.

### Using the Local HTTP API (Python Example)

Any language that can make HTTP requests can control the browser directly through the local background service (start it once with `browserctl daemon start` if an AI assistant has not started it already):

```python
import json
import urllib.request

def call(tool, **params):
    request = urllib.request.Request(
        f"http://127.0.0.1:8765/tools/{tool}",
        data=json.dumps(params).encode(),
        headers={
            "content-type": "application/json",
            "x-browserctl-session": "my-script",
        },
    )
    return json.load(urllib.request.urlopen(request))

call("navigate", url="https://example.com")
print(call("read", main=True)["text"])
```

---

## Privacy, Safety, and User Control

- **100% local and private:** `browserctl` listens only on your local machine (`127.0.0.1`). Your browsing history, page contents, and cookies are never sent to external servers by `browserctl`.
- **Instant Stop / Resume switch:** Click the `browserctl` icon in Chrome's toolbar and press **Stop** at any time to immediately halt all agent activity. Press **Resume** when you are ready to allow agents again.
- **Your own tabs stay separate:** Agents only interact with tabs they opened themselves unless you ask them to adopt a specific tab.
- **Protected from malicious websites:** Websites you visit cannot send requests to the local `browserctl` service or read its responses. See [SECURITY.md](SECURITY.md) for details.
- **Activity log:** Every tool call is recorded locally in `~/.browserctl/calls.jsonl` so you can always review what an agent did. Because the agent uses your signed-in browser sessions, grant it the same level of trust you would give someone sitting at your computer.

---

## Configuration

All settings are optional and controlled via environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `BROWSERCTL_PORT` | `8765` | Local port for the background service (update the port in the extension popup to match if changed) |
| `BROWSERCTL_HOME` | `~/.browserctl` | Folder for saved screenshots/PDFs, session state, activity logs, and the unpacked extension copy |
| `BROWSERCTL_MCP_PROFILE` | `full` | Set to `compact` to expose only the 13 core tools (including `batch` and `help`) |
| `BROWSERCTL_DETACH_IDLE` | `30` | Idle seconds before full browser mode automatically releases a tab |
| `BROWSERCTL_SESSION_IDLE` | `300` | Idle seconds before an inactive session automatically releases its tabs |
| `BROWSERCTL_AUTO_START` | | Set to `manual` if you prefer to start and stop the background service yourself |
| `BROWSERCTL_CLOSE_TABS` | | Set to `1` to automatically close tabs an agent opened when its session ends |

---

## Troubleshooting

| Problem | How to Fix |
| --- | --- |
| Extension shows **Daemon not running** | Start your AI assistant (it starts the service automatically) or run `browserctl daemon start`. |
| Agent says `browserctl` is paused | Open the `browserctl` extension popup in Chrome and click **Resume**. |
| Extension is outdated after an upgrade | Run `browserctl extension path`, then click **Reload** on `browserctl` in `chrome://extensions`. |
| Scripts blocked on strict websites | Open `browserctl` **Details** in `chrome://extensions` and enable **Allow User Scripts**. |
| Multiple browsers connected | Run `browserctl status` to see each browser's alias (such as `chrome-1` or `edge-1`) and tell the agent which one to use. |

---

## For Developers

If you want to contribute, build from source, or run the automated test and evaluation suites:

```bash
git clone https://github.com/nguyenvanhuy0612/browserctl.git
cd browserctl
npm install
npm run build
```

Useful development commands:

```bash
npm test                                    # fast unit tests (no browser needed)
npm run test:live                           # full live browser test suite
npm run preflight                           # build, lint, typecheck, unit tests, spec checks, package check
node tests/eval/run.js --scripted           # hard-task benchmark baseline on real Chrome
```

- Detailed tool schemas: [docs/TOOLS.md](docs/TOOLS.md)
- Technical architecture and specifications: [specs/README.md](specs/README.md)
- Release history: [CHANGELOG.md](CHANGELOG.md)
- Security policy: [SECURITY.md](SECURITY.md)

---

## License

[MIT](LICENSE)
