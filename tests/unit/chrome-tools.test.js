// @ts-check
// Unit tests for Chrome tools: console, storage (cookies), downloads
// (specs/tools/console.md, specs/tools/storage.md, specs/tools/downloads.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { test } from "node:test";
import { connectFakeBrowser, startDaemon, until } from "./fake-browser.js";

test("CON-U01 DOM-lane console filters by levels and filter (substring and /regex/)", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    const messages = [
      { seq: 1, docId: "d1", level: "log", text: "boot ok", at: 1000, source: "console" },
      { seq: 2, docId: "d1", level: "warn", text: "deprecated api call", url: "https://app.test/a.js", line: 10, at: 1100, source: "console" },
      { seq: 3, docId: "d1", level: "error", text: "TypeError: cannot read properties of undefined", url: "https://app.test/b.js", line: 22, at: 1200, source: "console" },
      { seq: 4, docId: "d1", level: "exception", text: "Uncaught RangeError: stack overflow", url: "https://app.test/c.js", line: 5, at: 1300, source: "exception" },
      { seq: 5, docId: "d1", level: "csp", text: "script-src: https://evil.test/x.js", url: "https://app.test/", line: 1, at: 1400, source: "csp" },
    ];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "dom.call": ({ op }) => {
          if (op === "consoleLog") return { frames: [{ frameId: 0, result: { ok: true, messages } }] };
          return { ok: true };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    const created = await call("tabs", { action: "new" });
    assert.equal(created.ok, true);

    const all = await call("console", {});
    assert.equal(all.ok, true);
    assert.equal(all.lane, "dom");
    assert.equal(all.total, 5);
    assert.equal(all.messages.length, 5);
    assert.equal("docId" in all.messages[0], false, "internal docId stripped");

    const errs = await call("console", { levels: ["error", "exception", "csp"] });
    assert.equal(errs.total, 3);
    assert.deepEqual(errs.messages.map((/** @type {any} */ m) => m.level), ["error", "exception", "csp"]);

    const sub = await call("console", { filter: "RangeError" });
    assert.equal(sub.total, 1);
    assert.equal(sub.messages[0].seq, 4);

    // Stateless /gi regex must match every consecutive matching item without lastIndex drop
    const re = await call("console", { filter: "/script-src|deprecated/gi" });
    assert.equal(re.total, 2);
    assert.deepEqual(re.messages.map((/** @type {any} */ m) => m.seq), [2, 5]);
  } finally {
    browser?.close();
    await close();
  }
});

test("CON-U02 console clear: true clears DOM and CDP console buffers", async () => {
  let domCleared = false;
  let cdpCleared = false;
  const { daemon, port, call, close } = await startDaemon({
    cdp: () => ({
      isAttached: () => true,
      consoleMessages: () => [{ seq: 1, level: "error", text: "cors blocked", at: 2000, source: "cdp.log" }],
      clearConsole: () => {
        cdpCleared = true;
      },
      detach: async () => {},
      forgetTab: () => {},
      close: () => {},
    }),
  });
  let browser;
  try {
    browser = await connectFakeBrowser(port, {
      handlers: {
        "dom.call": ({ op }) => {
          if (op === "consoleClear") {
            domCleared = true;
            return { frames: [{ frameId: 0, result: { ok: true, cleared: true } }] };
          }
          return { ok: true };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    const res = await call("console", { clear: true });
    assert.equal(res.ok, true);
    assert.equal(res.lane, "cdp");
    assert.equal(res.cleared, true);
    assert.deepEqual(res.messages, []);
    assert.equal(res.total, 0);
    assert.equal(domCleared, true);
    assert.equal(cdpCleared, true);
  } finally {
    browser?.close();
    await close();
  }
});

test("CON-U03 console merges CDP Log/Runtime entries with deduplication and rejects invalid regex", async () => {
  const cdpLog = [
    { seq: 1, level: "error", text: "boom", at: 1050, source: "cdp.console" },
    { seq: 2, level: "error", text: "CORS policy blocked request", url: "https://api.test/", at: 1200, source: "cdp.log" },
  ];
  const domLog = [{ seq: 1, docId: "docA", level: "error", text: "boom", at: 1000, source: "console" }];
  const { daemon, port, call, close } = await startDaemon({
    cdp: () => ({
      isAttached: () => true,
      consoleMessages: () => [...cdpLog],
      clearConsole: () => {},
      detach: async () => {},
      forgetTab: () => {},
      close: () => {},
    }),
  });
  let browser;
  try {
    browser = await connectFakeBrowser(port, {
      handlers: {
        "dom.call": ({ op }) => {
          if (op === "consoleLog") return { frames: [{ frameId: 0, result: { ok: true, messages: [...domLog] } }] };
          return { ok: true };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    const merged = await call("console", {});
    assert.equal(merged.ok, true);
    assert.equal(merged.lane, "cdp");
    assert.equal(merged.total, 2);
    assert.deepEqual(merged.messages.map((/** @type {any} */ m) => m.text), ["boom", "CORS policy blocked request"]);

    const bad = await call("console", { filter: "/[unclosed/" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, "INVALID_PARAMS");
  } finally {
    browser?.close();
    await close();
  }
});

test("CON-U04 console-shim captures boot logs, multi-line Error stacks, and resource errors; docId prevents seq collision across navigation; lane auto falls back on PAGE_UNSCRIPTABLE", async () => {
  // 1. Verify console-shim.js captures from document_start without requiring an armed DOM attribute
  const shimSource = fs.readFileSync(path.resolve("extension/runtime/console-shim.js"), "utf8");
  /** @type {Map<string, {fn: Function, capture: boolean}[]>} */
  const winListeners = new Map();
  /** @type {Map<string, Function[]>} */
  const docListeners = new Map();
  /** @type {Record<string, (...args: any[]) => void>} */
  const fakeConsole = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
  const fakeWin = {
    addEventListener(/** @type {string} */ type, /** @type {Function} */ fn, /** @type {any} */ opts) {
      const list = winListeners.get(type) ?? [];
      list.push({ fn, capture: opts === true || Boolean(opts?.capture) });
      winListeners.set(type, list);
    },
    dispatchEvent(/** @type {any} */ ev) {
      for (const { fn } of winListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };
  const fakeDoc = {
    addEventListener(/** @type {string} */ type, /** @type {Function} */ fn) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
  };
  class FakeCustomEvent {
    /** @param {string} type @param {{detail?: any}} [init] */
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  }
  vm.runInNewContext(shimSource, { window: fakeWin, document: fakeDoc, console: fakeConsole, CustomEvent: FakeCustomEvent, Error });

  // Emit boot console error with multi-line stack + resource load error
  const stackedErr = new Error("boot failure");
  stackedErr.stack = "Error: boot failure\n    at init (app.js:10:5)\n    at main (app.js:25:3)";
  fakeConsole.error("boot:", stackedErr);
  for (const { fn, capture } of winListeners.get("error") ?? []) {
    assert.equal(capture, true, "error listener uses capture phase for resource load failures");
    fn({ type: "error", target: { tagName: "SCRIPT", src: "https://cdn.test/missing.js" } });
  }
  /** @type {any} */
  let bridgeReply = null;
  winListeners.set("__bctl_console_res_tok1", [{ fn: (/** @type {any} */ ev) => (bridgeReply = JSON.parse(ev.detail)), capture: false }]);
  fakeWin.dispatchEvent(new FakeCustomEvent("__bctl_console_cmd", { detail: JSON.stringify({ op: "read", since: 0, token: "tok1" }) }));
  assert.equal(bridgeReply.messages.length, 2);
  assert.match(bridgeReply.messages[0].text, /at init \(app\.js:10:5\)/, "multi-line stack preserved");
  assert.match(bridgeReply.messages[1].text, /Failed to load <script>: https:\/\/cdn\.test\/missing\.js/);
  assert.equal(typeof bridgeReply.messages[0].docId, "string");

  // 2. Verify docId prevents seq collision across navigation + PAGE_UNSCRIPTABLE falls back to CDP on lane: "auto"
  let currentDoc = "doc1";
  let unscriptable = false;
  let ensuredCdp = false;
  const { daemon, port, call, close } = await startDaemon({
    cdp: () => ({
      isAttached: () => ensuredCdp,
      ensureConsole: async () => {
        ensuredCdp = true;
      },
      consoleMessages: () => [{ seq: 1, level: "warn", text: "from-cdp", at: 1500, source: "cdp.log" }],
      clearConsole: () => {},
      detach: async () => {},
      forgetTab: () => {},
      close: () => {},
    }),
  });
  let browser;
  try {
    browser = await connectFakeBrowser(port, {
      handlers: {
        "dom.call": ({ op }) => {
          if (op === "consoleLog") {
            if (unscriptable) throw Object.assign(new Error("Cannot access a chrome:// URL"), { code: "PAGE_UNSCRIPTABLE" });
            return {
              frames: [
                {
                  frameId: 0,
                  result: {
                    ok: true,
                    messages: [{ seq: 1, docId: currentDoc, level: "log", text: `msg-${currentDoc}`, at: currentDoc === "doc1" ? 1000 : 2000, source: "console" }],
                  },
                },
              ],
            };
          }
          return { ok: true };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    const first = await call("console", {});
    assert.equal(first.messages[0].seq, 1);
    currentDoc = "doc2";
    const second = await call("console", {});
    assert.equal(second.messages[0].seq, 2, "new document seq=1 gets fresh monotonic tab seq=2");

    unscriptable = true;
    const domRefused = await call("console", { lane: "dom" });
    assert.equal(domRefused.ok, false);
    assert.equal(domRefused.error.code, "PAGE_UNSCRIPTABLE");

    const autoFallback = await call("console", {});
    assert.equal(autoFallback.ok, true);
    assert.equal(autoFallback.lane, "cdp");
    assert.equal(autoFallback.messages[0].text, "from-cdp");
  } finally {
    browser?.close();
    await close();
  }
});

test("STO-U01 storage cookies get, set, delete, and clear without debugger bar", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    /** @type {any[]} */
    let store = [
      { name: "sid", value: "abc", domain: ".example.com", path: "/", secure: true, httpOnly: true },
      { name: "theme", value: "dark", domain: ".example.com", path: "/", secure: false, httpOnly: false },
      { name: "other", value: "1", domain: ".other.test", path: "/", secure: true, httpOnly: false },
    ];
    /** @type {any[]} */
    const setCalls = [];
    /** @type {any[]} */
    const removeCalls = [];

    browser = await connectFakeBrowser(port, {
      handlers: {
        "cookies.getAll": (q) => ({
          cookies: store.filter((c) => (!q.url || q.url.includes(c.domain.replace(/^\./, ""))) && (!q.name || c.name === q.name)),
        }),
        "cookies.set": (details) => {
          setCalls.push(details);
          const cookie = { domain: ".example.com", path: "/", ...details };
          store = store.filter((c) => c.name !== cookie.name).concat(cookie);
          return { cookie };
        },
        "cookies.remove": (details) => {
          removeCalls.push(details);
          const before = store.length;
          store = store.filter((c) => c.name !== details.name);
          return { removed: store.length < before, details };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const got = await call("storage", { url: "https://example.com/", key: "sid" });
    assert.equal(got.ok, true);
    assert.equal(got.lane, "dom");
    assert.equal(got.count, 1);
    assert.equal(got.cookies[0].name, "sid");
    assert.equal(got.cookies[0].httpOnly, true);

    const setRes = await call("storage", {
      action: "set",
      key: "token",
      url: "https://example.com/",
      value: { value: "xyz", httpOnly: true, secure: true, sameSite: "lax" },
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.lane, "dom");
    assert.equal(setCalls[0].name, "token");
    assert.equal(setCalls[0].value, "xyz");
    assert.equal(setCalls[0].httpOnly, true);
    assert.equal(setCalls[0].secure, true);

    const delRes = await call("storage", { action: "delete", key: "token", url: "https://example.com/" });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.removed, true);

    const clrRes = await call("storage", { action: "clear", url: "https://example.com/" });
    assert.equal(clrRes.ok, true);
    assert.equal(clrRes.cleared, 2);
    assert.equal(removeCalls.length, 3);
  } finally {
    browser?.close();
    await close();
  }
});

test("STO-U02 storage preserves CHIPS partitionKey, forwards Incognito cookieStoreId from tab, and allows browser-wide get without a tab", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    /** @type {any[]} */
    const getQueries = [];
    /** @type {any[]} */
    const removeCalls = [];
    const chipsCookie = {
      name: "__Host-chips",
      value: "p1",
      domain: "embed.test",
      path: "/",
      secure: true,
      storeId: "1",
      partitionKey: { topLevelSite: "https://parent.test" },
    };
    browser = await connectFakeBrowser(port, {
      handlers: {
        "tabs.get": ({ tabId }) => ({ tabId, url: "https://embed.test/frame", title: "Incognito", cookieStoreId: "1" }),
        "cookies.getAll": (q) => {
          getQueries.push(q);
          return { cookies: [chipsCookie] };
        },
        "cookies.remove": (d) => {
          removeCalls.push(d);
          return { removed: true, details: d };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    // Browser-wide get with no owned tab and no url
    const allBrowser = await call("storage", { action: "get" });
    assert.equal(allBrowser.ok, true);
    assert.equal(allBrowser.count, 1);

    // Owned Incognito tab forwards storeId="1" and clear forwards partitionKey
    await call("tabs", { action: "new" });
    const tabCookies = await call("storage", { action: "get" });
    assert.equal(tabCookies.ok, true);
    assert.equal(getQueries.at(-1).storeId, "1");

    const cleared = await call("storage", { action: "clear" });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.cleared, 1);
    assert.deepEqual(removeCalls[0].partitionKey, { topLevelSite: "https://parent.test" });
    assert.equal(removeCalls[0].storeId, "1");
  } finally {
    browser?.close();
    await close();
  }
});

test("STO-U03 storage validates required parameters", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    browser = await connectFakeBrowser(port);
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    for (const params of [
      { action: "set", url: "https://app.test/", value: "x" },
      { action: "delete", url: "https://app.test/" },
      { action: "bogus" },
    ]) {
      const res = await call("storage", params);
      assert.equal(res.ok, false, JSON.stringify(params));
      assert.equal(res.error.code, "INVALID_PARAMS", JSON.stringify(params));
    }
  } finally {
    browser?.close();
    await close();
  }
});

test("DL-U01 downloads list filters by filter (substring and /regex/), limit, and browser alias", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    const items = [
      { id: 1, url: "https://files.test/report-2026.pdf", filename: "/tmp/report-2026.pdf", mime: "application/pdf", state: "complete", bytesReceived: 1000, totalBytes: 1000 },
      { id: 2, url: "https://files.test/archive.zip", filename: "/tmp/archive.zip", mime: "application/zip", state: "in_progress", bytesReceived: 500, totalBytes: 2000 },
      { id: 3, url: "https://files.test/report-2025.pdf", filename: "/tmp/report-2025.pdf", mime: "application/pdf", state: "complete", bytesReceived: 800, totalBytes: 800 },
    ];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "downloads.list": () => ({ downloads: items }),
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    const alias = daemon.browsers.connected()[0].alias;

    const limited = await call("downloads", { action: "list", browser: alias, limit: 2 });
    assert.equal(limited.ok, true);
    assert.equal(limited.lane, "dom");
    assert.equal(limited.total, 3);
    assert.equal(limited.downloads.length, 2);

    const unlimited = await call("downloads", { action: "list", limit: 0 });
    assert.equal(unlimited.downloads.length, 3);

    const pdfs = await call("downloads", { filter: "/report-\\d+\\.pdf$/" });
    assert.equal(pdfs.ok, true);
    assert.equal(pdfs.total, 2);
    assert.equal(pdfs.downloads[0].id, 1);

    const zip = await call("downloads", { filter: "archive.zip" });
    assert.equal(zip.total, 1);
    assert.equal(zip.downloads[0].id, 2);
  } finally {
    browser?.close();
    await close();
  }
});

test("DL-U02 downloads wait ignores stale historical completed downloads and resolves on fresh or in-progress completion", async () => {
  const { daemon, port, call, close } = await startDaemon();
  /** @type {Awaited<ReturnType<typeof connectFakeBrowser>> | undefined} */
  let browser;
  try {
    const now = Date.now();
    const items = [
      // Historical download from 1 hour ago with the SAME filename: must be ignored!
      {
        id: 9,
        url: "https://files.test/report.csv",
        filename: "/tmp/report.csv",
        state: "complete",
        startTime: new Date(now - 3600_000).toISOString(),
        endTime: new Date(now - 3599_000).toISOString(),
        bytesReceived: 100,
        totalBytes: 100,
      },
      // Fresh download completed 1 second ago: resolves immediately
      {
        id: 10,
        url: "https://files.test/done.csv",
        filename: "/tmp/done.csv",
        state: "complete",
        startTime: new Date(now - 1000).toISOString(),
        endTime: new Date(now - 500).toISOString(),
        bytesReceived: 100,
        totalBytes: 100,
      },
      { id: 11, url: "https://files.test/pending.csv", filename: "/tmp/pending.csv", state: "in_progress", bytesReceived: 10, totalBytes: 100 },
    ];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "downloads.list": ({ id }) => ({ downloads: id !== undefined ? items.filter((d) => d.id === id) : items }),
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const immediate = await call("downloads", { action: "wait", filter: "done.csv", timeout: 5 });
    assert.equal(immediate.ok, true);
    assert.equal(immediate.download.id, 10);

    // Waiting for "report.csv" ignores stale id=9 from 1 hour ago and waits for new id=12
    const waitingNew = call("downloads", { action: "wait", filter: "report.csv", timeout: 5 });
    setTimeout(() => {
      items.unshift({
        id: 12,
        url: "https://files.test/report.csv",
        filename: "/tmp/report (1).csv",
        state: "complete",
        startTime: new Date().toISOString(),
        endTime: new Date().toISOString(),
        bytesReceived: 250,
        totalBytes: 250,
      });
      browser?.emit("downloads.changed", { id: 12, state: "complete" });
    }, 80);
    const freshReport = await waitingNew;
    assert.equal(freshReport.ok, true);
    assert.equal(freshReport.download.id, 12, "must resolve on new download, not 1h-old history");

    const waitingInProgress = call("downloads", { action: "wait", filter: "pending.csv", timeout: 5 });
    setTimeout(() => {
      const pending = items.find((d) => d.id === 11);
      if (pending) pending.state = "complete";
      browser?.emit("downloads.changed", { id: 11, state: "complete" });
    }, 80);
    const finished = await waitingInProgress;
    assert.equal(finished.ok, true);
    assert.equal(finished.download.id, 11);
  } finally {
    browser?.close();
    await close();
  }
});

test("DL-U03 downloads wait timeout and cancel action", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    /** @type {number[]} */
    const canceledIds = [];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "downloads.list": () => ({
          downloads: [{ id: 20, url: "https://files.test/slow.bin", filename: "/tmp/slow.bin", state: "in_progress", bytesReceived: 1, totalBytes: 999 }],
        }),
        "downloads.cancel": ({ id }) => {
          canceledIds.push(id);
          return { canceled: true, id };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const timedOut = await call("downloads", { action: "wait", filter: "slow.bin", timeout: 1 });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error.code, "TIMEOUT");

    const canceled = await call("downloads", { action: "cancel", filter: "slow.bin" });
    assert.equal(canceled.ok, true);
    assert.equal(canceled.canceled, true);
    assert.equal(canceled.id, 20);
    assert.deepEqual(canceledIds, [20]);
  } finally {
    browser?.close();
    await close();
  }
});
