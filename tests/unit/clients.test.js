// @ts-check
// MCP server and CLI against a daemon on a free port (no browser needed).
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Registry } from "../../src/daemon/registry.js";
import { tools } from "../../src/daemon/tools/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const run = promisify(execFile);
/** @type {string} */
let home;
/** @type {number} */
let port;
/** @type {NodeJS.ProcessEnv} */
let env;

before(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "bctl-clients-"));
  port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = /** @type {net.AddressInfo} */ (s.address()).port;
      s.close(() => resolve(p));
    });
  });
  env = { ...process.env, BROWSERCTL_PORT: String(port), BROWSERCTL_HOME: home };
});

after(async () => {
  await run(process.execPath, [path.join(root, "src/cli/main.js"), "daemon", "stop"], { env }).catch(() => {});
  fs.rmSync(home, { recursive: true, force: true });
});

/** @param {string[]} args */
async function cli(...args) {
  try {
    const { stdout } = await run(process.execPath, [path.join(root, "src/cli/main.js"), ...args], { env });
    return { code: 0, out: stdout };
  } catch (error) {
    const e = /** @type {any} */ (error);
    return { code: e.code, out: e.stdout + e.stderr };
  }
}

test("API-E02 / API-E03 MCP server starts the daemon and registers every tool; exit ends its session", async () => {
  const child = spawn(process.execPath, [path.join(root, "src/mcp/main.js")], { env, stdio: ["pipe", "pipe", "inherit"] });
  // a failed assertion must not leave the MCP server running, or the test runner never exits
  try {
    let buffer = "";
    /** @type {Map<number, (m: any) => void>} */
    const waiting = new Map();
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        const message = JSON.parse(line);
        waiting.get(message.id)?.(message);
      }
    });
    /** @param {number} id @param {string} method @param {object} params */
    const rpc = (id, method, params) =>
      new Promise((resolve) => {
        waiting.set(id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    const init = /** @type {any} */ (await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }));
    assert.match(init.result.instructions, /lane: "auto"/);
    for (const word of [/label=/, /\btimeout\b/, /\bscroll\b/, /\bwait\b/, /\bget\b/, /pass tab/]) assert.match(init.result.instructions, word);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = /** @type {any} */ (await rpc(2, "tools/list", {}));
    assert.equal(list.result.tools.length, 25);
    const budget = JSON.stringify(list.result.tools).length + init.result.instructions.length;
    assert.ok(budget < 29_000, `agent reading budget: ${budget} chars`);
    const call = /** @type {any} */ (await rpc(3, "tools/call", { name: "click", arguments: { selector: "#x" } }));
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0].text, /INVALID_PARAMS/);
    const status = /** @type {any} */ (await rpc(4, "tools/call", { name: "status", arguments: {} }));
    const sessionId = JSON.parse(status.result.content[0].text).session.id;
    assert.match(sessionId, /^mcp-/);
    child.stdin.end();
    await new Promise((r) => child.once("exit", r));
    const sessions = JSON.parse(fs.readFileSync(path.join(home, "sessions.json"), "utf8")).sessions;
    assert.ok(!sessions.some((/** @type {any} */ s) => s.id === sessionId), "session ended on exit");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test("API-U08 snapshot, read, and long evaluate text follow the JSON as their own block, unescaped", async () => {
  const { toolContent } = await import("../../src/mcp/content.js");
  const text = '- button "Save" [ref=e5]\n- link "Home"';
  for (const [tool, field] of [["snapshot", "snapshot"], ["read", "text"]]) {
    const blocks = /** @type {{text: string}[]} */ (toolContent(tool, { ok: true, url: "u", [field]: text }));
    assert.equal(blocks.length, 2, tool);
    assert.deepEqual(JSON.parse(blocks[0].text), { ok: true, url: "u" });
    assert.equal(blocks[1].text, text);
  }
  const longEval = "line1\n" + "x".repeat(1005);
  const evalLongBlocks = /** @type {{text: string}[]} */ (toolContent("evaluate", { ok: true, lane: "dom", value: longEval, type: "string", truncated: false }));
  assert.equal(evalLongBlocks.length, 2);
  assert.deepEqual(JSON.parse(evalLongBlocks[0].text), { ok: true, lane: "dom", type: "string", truncated: false });
  assert.equal(evalLongBlocks[1].text, longEval);
  const evalShortBlocks = /** @type {{text: string}[]} */ (toolContent("evaluate", { ok: true, lane: "dom", value: "short", type: "string", truncated: false }));
  assert.equal(evalShortBlocks.length, 1);
  assert.deepEqual(JSON.parse(evalShortBlocks[0].text), { ok: true, lane: "dom", value: "short", type: "string", truncated: false });
  const longNetBody = '{"data":"' + "y".repeat(1005) + '"}';
  const netLongBlocks = /** @type {{text: string}[]} */ (toolContent("network_requests", { ok: true, lane: "cdp", capturingBodies: true, request: { id: 1, body: longNetBody } }));
  assert.equal(netLongBlocks.length, 2);
  assert.deepEqual(JSON.parse(netLongBlocks[0].text), { ok: true, lane: "cdp", capturingBodies: true, request: { id: 1 } });
  assert.equal(netLongBlocks[1].text, longNetBody);
  const netShortBlocks = /** @type {{text: string}[]} */ (toolContent("network_requests", { ok: true, lane: "cdp", capturingBodies: true, request: { id: 1, body: "ok" } }));
  assert.equal(netShortBlocks.length, 1);
  const click = /** @type {{text: string}[]} */ (toolContent("click", { ok: true, text: "kept" }));
  assert.deepEqual(click.map((b) => JSON.parse(b.text)), [{ ok: true, text: "kept" }]);
  assert.equal(toolContent("snapshot", { ok: false, error: { code: "NO_TAB" } }).length, 1);
});

test("API-U09 the client never resends a call the daemon may have run; a refused connection is not running", async () => {
  let seen = 0;
  const server = net.createServer((socket) => {
    socket.once("data", () => {
      seen++;
      socket.destroy();
    });
  });
  const serverPort = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(/** @type {net.AddressInfo} */ (server.address()).port)));
  const saved = { port: process.env.BROWSERCTL_PORT, auto: process.env.BROWSERCTL_AUTO_START };
  process.env.BROWSERCTL_PORT = String(serverPort);
  process.env.BROWSERCTL_AUTO_START = "manual";
  try {
    // a fresh module instance, which reads the port set above
    const { callTool } = /** @type {typeof import("../../src/client.js")} */ (await import(new URL("../../src/client.js?u09", import.meta.url).href));
    const who = { session: "u09", client: "unit" };
    await assert.rejects(callTool("click", { target: "#x" }, who), /may have run/);
    assert.equal(seen, 1);
    await new Promise((r) => server.close(r));
    await assert.rejects(callTool("click", { target: "#x" }, who), /not running/);
    assert.equal(seen, 1);

    // An older daemon answering 200 on /health and 404 on GET /tools fails with a clear restart hint
    const httpMod = await import("node:http");
    const stale = httpMod.createServer((req, res) => {
      const code = req.url === "/health" ? 200 : 404;
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(code === 200 ? { ok: true, version: "1.0.4", protocol: 3 } : { ok: false, error: { code: "NOT_FOUND" } }));
    });
    const stalePort = await new Promise((resolve) => stale.listen(0, "127.0.0.1", () => resolve(/** @type {net.AddressInfo} */ (stale.address()).port)));
    try {
      process.env.BROWSERCTL_PORT = String(stalePort);
      const { listTools: staleList } = /** @type {typeof import("../../src/client.js")} */ (await import(new URL("../../src/client.js?u09-stale", import.meta.url).href));
      await assert.rejects(staleList(), /browserctl daemon stop && browserctl daemon start/);
    } finally {
      await new Promise((r) => stale.close(r));
    }
  } finally {
    server.close();
    process.env.BROWSERCTL_PORT = saved.port;
    if (saved.auto === undefined) delete process.env.BROWSERCTL_AUTO_START;
    else process.env.BROWSERCTL_AUTO_START = saved.auto;
  }
});

test("API-U01 the CLI and the HTTP registry list every tool and every parameter, nothing else", async () => {
  const expected = new Registry(tools).list();
  const res = await fetch(`http://127.0.0.1:${port}/tools`);
  assert.deepEqual((await res.json()).tools, expected);
  const lines = (await cli("tools")).out.trim().split("\n");
  assert.equal(lines.length, expected.length);
  for (const tool of expected) {
    const line = lines.find((/** @type {string} */ l) => l.split(/\s+/)[0] === tool.name);
    assert.ok(line, tool.name);
    const flags = line.split(/\s+/).slice(1).map((/** @type {string} */ f) => f.replace(/^\*/, "").split(":")[0]);
    assert.deepEqual(flags, Object.keys(tool.inputSchema.properties), tool.name);
  }
});

test("API-U05 CLI: typed flags, sessions and exit codes", async () => {
  const tools = await cli("tools");
  assert.equal(tools.code, 0);
  assert.match(tools.out, /^click\s+\*target:string/m);
  const status = await cli("status");
  assert.equal(status.code, 0);
  assert.equal(JSON.parse(status.out).session.id, "cli");
  const bad = await cli("click", "--target", "#x", "--doubleClick", "--button", "back");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /INVALID_PARAMS/);
  const noTab = await cli("snapshot", "--maxChars", "5000", "--session", "other");
  assert.equal(noTab.code, 1);
  assert.match(noTab.out, /NO_TAB/);
  assert.equal((await cli("daemon", "status")).code, 0);
});

test("API-U06 extension path copies the extension into BROWSERCTL_HOME/extension and refreshes it", async () => {
  const first = await cli("extension", "path");
  assert.equal(first.code, 0, first.out);
  const folder = first.out.trim();
  assert.equal(folder, path.join(home, "extension"));
  assert.ok(fs.existsSync(path.join(folder, "manifest.json")));
  assert.ok(fs.existsSync(path.join(folder, "generated", "pw-injected.js")));
  fs.writeFileSync(path.join(folder, "stray.js"), "");
  const second = await cli("extension", "path");
  assert.equal(second.out.trim(), folder);
  assert.ok(!fs.existsSync(path.join(folder, "stray.js")));
});

test("API-U13 version replacement waits for in-flight calls and honors daemon.starting.json", async () => {
  const { compareVersions, daemonStartingPath, ensureDaemon } = await import("../../src/client.js");
  assert.equal(compareVersions("1.0.7", "1.0.6"), 1);
  assert.equal(compareVersions("1.0.6", "1.0.7"), -1);
  assert.equal(compareVersions("1.0.6", "1.0.6"), 0);
  assert.equal(compareVersions("1.0.6", "1.0.6-rc.1"), 1);
  assert.equal(compareVersions("1.0.6", "test"), 0);

  const { Daemon } = await import("../../src/daemon/app.js");
  const { startServer } = await import("../../src/daemon/server.js");
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "bctl-u13-"));
  const oldDaemon = new Daemon({ home: tmpHome, version: "1.0.0", tools });
  let shutdownCalled = false;
  let serverPort = 0;
  /** @type {import("node:http").Server} */
  let oldServer;
  oldServer = await startServer(oldDaemon, {
    port: 0,
    onShutdown: () => {
      shutdownCalled = true;
      oldServer.closeAllConnections();
      oldServer.close();
      oldDaemon.close();
    },
  });
  serverPort = /** @type {net.AddressInfo} */ (oldServer.address()).port;
  try {
    // Simulate an in-flight call: shutdown must wait until it finishes.
    oldDaemon.sessions.begin("inflight-sess");
    let finishedBeforeShutdown = false;
    setTimeout(() => {
      finishedBeforeShutdown = true;
      oldDaemon.sessions.finish("inflight-sess");
    }, 120);

    let spawned = 0;
    /** @type {{server: import("node:http").Server | null}} */
    const newHolder = { server: null };
    const newDaemon = new Daemon({ home: tmpHome, version: "1.1.0", tools });
    try {
      await ensureDaemon({
        clientVersion: "1.1.0",
        targetBase: `http://127.0.0.1:${serverPort}`,
        targetHome: tmpHome,
        targetPort: serverPort,
        spawn: () => {
          spawned++;
          startServer(newDaemon, { port: serverPort }).then((s) => (newHolder.server = s));
        },
      });
      assert.equal(finishedBeforeShutdown, true, "shutdown waited for in-flight call");
      assert.equal(shutdownCalled, true, "old daemon shut down");
      assert.equal(spawned, 1, "new daemon spawned once");
      const h = await (await fetch(`http://127.0.0.1:${serverPort}/health`)).json();
      assert.equal(h.version, "1.1.0");
      assert.equal(typeof h.pid, "number");
    } finally {
      newHolder.server?.closeAllConnections();
      newHolder.server?.close();
      newDaemon.close();
    }

    // Older client honors daemon-<port>.starting.json from a newer client instead of racing.
    const freeP = await new Promise((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const p = /** @type {net.AddressInfo} */ (s.address()).port;
        s.close(() => resolve(p));
      });
    });
    const startingFile = daemonStartingPath(tmpHome, freeP);
    fs.writeFileSync(startingFile, JSON.stringify({ version: "2.0.0", pid: 999999, at: Date.now() }));
    const newerDaemon = new Daemon({ home: tmpHome, version: "2.0.0", tools });
    /** @type {{server: import("node:http").Server | null}} */
    const newerHolder = { server: null };
    setTimeout(() => {
      startServer(newerDaemon, { port: freeP }).then((s) => (newerHolder.server = s));
    }, 150);
    let olderSpawned = 0;
    try {
      await ensureDaemon({
        clientVersion: "1.0.6",
        targetBase: `http://127.0.0.1:${freeP}`,
        targetHome: tmpHome,
        targetPort: freeP,
        spawn: () => {
          olderSpawned++;
        },
      });
      assert.equal(olderSpawned, 0, "older client waited for newer daemon instead of spawning");
    } finally {
      newerHolder.server?.closeAllConnections();
      newerHolder.server?.close();
      newerDaemon.close();
    }
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("API-U14 POST /daemon/shutdown refuses requests with Origin or invalid Host", async () => {
  const { Daemon } = await import("../../src/daemon/app.js");
  const { startServer } = await import("../../src/daemon/server.js");
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "bctl-u14-"));
  const daemon = new Daemon({ home: tmpHome, version: "1.0.6", tools });
  let shutDown = false;
  const server = await startServer(daemon, { port: 0, onShutdown: () => (shutDown = true) });
  const p = /** @type {net.AddressInfo} */ (server.address()).port;
  try {
    const withOrigin = await fetch(`http://127.0.0.1:${p}/daemon/shutdown`, {
      method: "POST",
      headers: { origin: "http://evil.example" },
    });
    assert.equal(withOrigin.status, 403);
    assert.equal((await withOrigin.json()).error.code, "REQUEST_REFUSED");
    assert.equal(shutDown, false);

    // Invalid Host header via raw http.request
    const httpMod = await import("node:http");
    const badHostStatus = await new Promise((resolve, reject) => {
      const req = httpMod.request({ host: "127.0.0.1", port: p, path: "/daemon/shutdown", method: "POST", headers: { host: `evil.example:${p}` } }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(badHostStatus, 403);
    assert.equal(shutDown, false);
  } finally {
    server.closeAllConnections();
    server.close();
    daemon.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("API-U15 output cap truncates on newlines, capTail keeps newest lines, and toolContent caps unless unlimited", async () => {
  const { cap, capTail, MAX_IMAGES, RESPONSE_CAP } = await import("../../src/mcp/output.js");
  const { CAP_PARAMETERS, toolContent } = await import("../../src/mcp/content.js");
  assert.equal(RESPONSE_CAP, 80_000);
  assert.equal(MAX_IMAGES, 3);

  const lines = Array.from({ length: 20 }, (_, i) => `line-${String(i).padStart(2, "0")}`).join("\n");
  const cut = cap(lines, 50, "narrow it");
  assert.match(cut, /\n… cut at \d+ of \d+ characters: narrow it$/);
  assert.ok(cut.startsWith("line-00\n"));

  const tail = capTail(lines, 50, "filter it");
  assert.match(tail, /^… \d+ earlier characters cut: filter it\n/);
  assert.ok(tail.endsWith("line-19"));

  const huge = `${"a".repeat(90_000)}\nend`;
  const cappedBlocks = /** @type {{text: string}[]} */ (toolContent("snapshot", { ok: true, url: "u", snapshot: huge }));
  assert.equal(cappedBlocks.length, 2);
  assert.ok(cappedBlocks[1].text.length < huge.length);
  assert.match(cappedBlocks[1].text, /cut at \d+ of/);

  const unlimitedBlocks = /** @type {{text: string}[]} */ (toolContent("snapshot", { ok: true, url: "u", snapshot: huge }, { unlimited: true }));
  assert.equal(unlimitedBlocks[1].text, huge);

  // A tool is cut only when it has a parameter that lifts the cap, and the hint names it. batch is
  // whole: getting a cut result again would repeat its actions.
  const long = "b".repeat(200_000);
  const textOf = (/** @type {string} */ tool, /** @type {object} */ result) =>
    /** @type {{text: string}[]} */ (toolContent(tool, { ok: true, ...result })).map((b) => b.text).join("");
  for (const [tool, result] of /** @type {[string, object][]} */ ([["evaluate", { value: long }], ["run", { result: long }], ["batch", { results: [long] }], ["storage", { items: [long] }]])) {
    assert.ok(textOf(tool, result).includes(long), `${tool} is returned whole`);
  }
  assert.match(textOf("network_requests", { requests: [long] }), /pass limit: 0$/);
  assert.deepEqual(CAP_PARAMETERS, { snapshot: "maxChars", read: "maxChars", get: "maxChars", network_requests: "limit", downloads: "limit" });
  const registry = new Registry(tools);
  for (const [tool, parameter] of Object.entries(CAP_PARAMETERS)) assert.ok(parameter in registry.get(tool).inputSchema.properties, `${tool} accepts ${parameter}`);

  // Help returns its text in the second unescaped block
  const helpBlocks = /** @type {{text: string}[]} */ (toolContent("help", { ok: true, tool: null, text: "# tools\n- click" }));
  assert.equal(helpBlocks.length, 2);
  assert.equal(helpBlocks[1].text, "# tools\n- click");

  // Image cap with maxImages: 0 omits screenshot image with a note
  const tmpImg = path.join(os.tmpdir(), `bctl-u15-${Date.now()}.png`);
  fs.writeFileSync(tmpImg, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  try {
    const omitted = toolContent("take_screenshot", { ok: true, path: tmpImg, mimeType: "image/png" }, { maxImages: 0 });
    assert.equal(omitted.filter((b) => b.type === "image").length, 0);
    assert.ok(omitted.some((b) => b.type === "text" && b.text.includes("image(s) omitted")));
  } finally {
    fs.rmSync(tmpImg, { force: true });
  }
});

test("API-U17 a daemon that refuses the shutdown request is never replaced: 1.0.5+ is used with a warning, older ones fail at once", async (t) => {
  const http = await import("node:http");
  const { daemonStartingPath, ensureDaemon } = await import("../../src/client.js");
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "bctl-u17-"));
  let daemonVersion = "";
  let shutdowns = 0;
  // a daemon from before /daemon/shutdown
  const server = http.createServer((req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, version: daemonVersion, protocol: 3 }));
    shutdowns++;
    res.writeHead(404).end();
  });
  const targetPort = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(/** @type {net.AddressInfo} */ (server.address()).port)));
  const warn = t.mock.method(console, "error", () => {});
  let spawned = 0;
  const connect = () => ensureDaemon({ clientVersion: "1.0.7", targetBase: `http://127.0.0.1:${targetPort}`, targetHome: tmpHome, targetPort, autoStart: "", spawn: () => spawned++ });
  try {
    for (daemonVersion of ["1.0.6", "1.0.5"]) await connect();
    assert.equal(warn.mock.callCount(), 2);
    assert.match(String(warn.mock.calls[0].arguments[0]), /1\.0\.6.*1\.0\.7.*browserctl daemon stop/);
    daemonVersion = "1.0.4";
    await assert.rejects(connect, /1\.0\.4.*cannot use it.*browserctl daemon stop/);
    assert.equal(warn.mock.callCount(), 2, "an unusable daemon is not announced as used");
    assert.equal(shutdowns, 3);
    assert.equal(spawned, 0);
    assert.equal(fs.existsSync(daemonStartingPath(tmpHome, targetPort)), false);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("API-U15 the MCP server cuts a long result and returns it whole for maxChars: 0 or limit: 0", async () => {
  const http = await import("node:http");
  const long = "c".repeat(100_000);
  const server = http.createServer((req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, version: "test", protocol: 3 }));
    res.end(JSON.stringify(req.url === "/tools/snapshot" ? { ok: true, snapshot: long } : { ok: true, requests: [long] }));
  });
  const fakePort = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(/** @type {net.AddressInfo} */ (server.address()).port)));
  const child = spawn(process.execPath, [path.join(root, "src/mcp/main.js")], { env: { ...env, BROWSERCTL_PORT: String(fakePort), BROWSERCTL_AUTO_START: "manual" }, stdio: ["pipe", "pipe", "inherit"] });
  try {
    let buffer = "";
    /** @type {Map<number, (m: any) => void>} */
    const waiting = new Map();
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const message = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        waiting.get(message.id)?.(message);
      }
    });
    let id = 0;
    /** @param {string} method @param {object} params @returns {Promise<any>} */
    const rpc = (method, params) =>
      new Promise((resolve) => {
        waiting.set(++id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const textOf = async (/** @type {string} */ name, /** @type {object} */ args) =>
      (await rpc("tools/call", { name, arguments: args })).result.content.map((/** @type {any} */ b) => b.text).join("");
    for (const [name, parameter] of [["snapshot", "maxChars"], ["network_requests", "limit"]]) {
      assert.ok(!(await textOf(name, {})).includes(long), `${name} is cut by default`);
      assert.ok((await textOf(name, { [parameter]: 0 })).includes(long), `${name} is whole with ${parameter}: 0`);
    }
    child.stdin.end();
    await new Promise((r) => child.once("exit", r));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    server.closeAllConnections();
    server.close();
  }
});

test("API-U18 CLI resolves a relative --path against the caller's folder", async () => {
  const http = await import("node:http");
  const caller = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bctl-u18-")));
  /** @type {Record<string, any>} */
  const received = {};
  const server = http.createServer((req, res) => {
    if (req.url === "/health") return void res.end(JSON.stringify({ ok: true, version: "test", protocol: 3 }));
    if (req.url === "/tools") return void res.end(JSON.stringify({ ok: true, tools: new Registry(tools).list() }));
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received[String(req.url)] = JSON.parse(body);
      res.end(JSON.stringify({ ok: true }));
    });
  });
  const fakePort = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(/** @type {net.AddressInfo} */ (server.address()).port)));
  const from = { cwd: caller, env: { ...env, BROWSERCTL_PORT: String(fakePort), BROWSERCTL_AUTO_START: "manual" } };
  try {
    await run(process.execPath, [path.join(root, "src/cli/main.js"), "take_screenshot", "--path", "shot.png"], from);
    await run(process.execPath, [path.join(root, "src/cli/main.js"), "pdf", "--path=out/page.pdf"], from);
    assert.equal(received["/tools/take_screenshot"].path, path.join(caller, "shot.png"));
    assert.equal(received["/tools/pdf"].path, path.join(caller, "out", "page.pdf"));
    // only a relative path is rewritten: an empty one is for the daemon to refuse
    for (const value of ["", `${caller}/dir/`]) {
      await run(process.execPath, [path.join(root, "src/cli/main.js"), "pdf", `--path=${value}`], from);
      assert.equal(received["/tools/pdf"].path, value);
    }
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(caller, { recursive: true, force: true });
  }
});

test("API-U16 MCP compact profile exposes the 13 core tools at substantially lower schema size", async () => {
  const child = spawn(process.execPath, [path.join(root, "src/mcp/main.js")], {
    env: { ...env, BROWSERCTL_MCP_PROFILE: "compact" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  try {
    let buffer = "";
    /** @type {Map<number, (m: any) => void>} */
    const waiting = new Map();
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        const message = JSON.parse(line);
        waiting.get(message.id)?.(message);
      }
    });
    /** @param {number} id @param {string} method @param {object} params */
    const rpc = (id, method, params) =>
      new Promise((resolve) => {
        waiting.set(id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      });
    await rpc(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = /** @type {any} */ (await rpc(2, "tools/list", {}));
    const names = list.result.tools.map((/** @type {any} */ t) => t.name);
    assert.equal(names.length, 13);
    assert.ok(names.includes("help") && names.includes("batch") && names.includes("click"));
    assert.ok(!names.includes("storage") && !names.includes("pdf"));
    const compactChars = JSON.stringify(list.result.tools).length;
    const fullChars = JSON.stringify(new Registry(tools).list()).length;
    assert.ok(compactChars < fullChars * 0.7, `compact (${compactChars}) should be well below full (${fullChars})`);
    child.stdin.end();
    await new Promise((r) => child.once("exit", r));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});
