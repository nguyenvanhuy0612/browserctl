// @ts-check
// The daemon against fake extensions: browsers, sessions, the HTTP API, and the tools' parameter
// and error handling that need no page (specs/sessions.md, interface.md, tools/*.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, test } from "node:test";
import { REF } from "../../src/daemon/targets.js";
import { Daemon } from "../../src/daemon/app.js";
import { mapPlaywrightError } from "../../src/daemon/cdp/lane.js";
import { sliceText } from "../../src/daemon/tools/read-tools.js";
import { connectFakeBrowser, startDaemon, until } from "./fake-browser.js";

/** @type {(() => Promise<void> | void)[]} */
const cleanup = [];
after(async () => {
  for (const fn of cleanup.reverse()) await fn();
});

/** @param {Parameters<typeof startDaemon>[0]} [options] */
async function daemon(options) {
  const d = await startDaemon(options);
  cleanup.push(() => d.close());
  return d;
}

/** @param {number} port @param {Parameters<typeof connectFakeBrowser>[1]} [options] */
async function browser(port, options) {
  const b = await connectFakeBrowser(port, options);
  cleanup.push(() => b.close());
  return b;
}

test("SES-U01 / SES-U03 / TABS-U03 two browsers keep their own aliases; tabs new without browser is ambiguous", async () => {
  const d = await daemon();
  await browser(d.port, { instanceId: "a" });
  await browser(d.port, { instanceId: "b" });
  await until(() => d.daemon.browsers.connected().length === 2);
  assert.deepEqual(d.daemon.browsers.connected().map((b) => b.alias).sort(), ["chrome-1", "chrome-2"]);
  const r = await d.call("tabs", { action: "new" });
  assert.equal(r.error.code, "AMBIGUOUS_BROWSER");
  assert.deepEqual([...r.error.browsers].sort(), ["chrome-1", "chrome-2"]);
});

test("SES-U02 a reconnect with the same instanceId replaces its socket and keeps the alias", async () => {
  const d = await daemon();
  const first = await browser(d.port, { instanceId: "same" });
  await until(() => d.daemon.browsers.connected().length === 1);
  const alias = d.daemon.browsers.connected()[0].alias;
  await browser(d.port, { instanceId: "same" });
  await until(() => first.socket.readyState === first.socket.CLOSED);
  assert.equal(d.daemon.browsers.connected().length, 1);
  assert.equal(d.daemon.browsers.connected()[0].alias, alias);
});

test("SES-U05 a tab a page opens joins the source tab's session, not the session of Chrome's openerTabId", async () => {
  const d = await daemon();
  const b = await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const source = (await d.call("tabs", { action: "new" }, "s1")).tab.tab;
  const active = (await d.call("tabs", { action: "new" }, "s2")).tab.tab;
  const popup = b.addTab({ openerTabId: active });
  b.emit("tabs.created", { tabId: popup.tabId, openerTabId: active, url: "" });
  b.emit("nav.createdTarget", { tabId: popup.tabId, sourceTabId: source, url: "about:blank" });
  await until(() => Boolean(d.daemon.sessions.ownerOf("fake-1", popup.tabId)));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(d.daemon.sessions.ownerOf("fake-1", popup.tabId)?.sessionId, "s1");
});

test("SES-U06 an idle session ends: debugger detached, tabs kept", async () => {
  const d = await daemon({ sessionIdleMs: 50 });
  const b = await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const tab = (await d.call("tabs", { action: "new" }, "idle")).tab.tab;
  await new Promise((r) => setTimeout(r, 80));
  await d.daemon.sweep();
  assert.equal(d.daemon.sessions.sessions.has("idle"), false);
  assert.ok(b.requests.some((r) => r.method === "debugger.detach" && r.params.tabId === tab));
  assert.ok(b.tabs.some((t) => t.tabId === tab), "tab kept");
});

test("SES-U10 heartbeats keep a session past the idle limit; without them it ends; an unknown session is not created", async () => {
  const d = await daemon({ sessionIdleMs: 150 });
  const beat = async (/** @type {string} */ id) => (await fetch(`http://127.0.0.1:${d.port}/sessions/${id}/heartbeat`, { method: "POST" })).json();
  await d.call("status", {}, "hb");
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 70));
    assert.deepEqual(await beat("hb"), { ok: true, known: true });
    await d.daemon.sweep();
    assert.equal(d.daemon.sessions.sessions.has("hb"), true);
  }
  await new Promise((r) => setTimeout(r, 200));
  await d.daemon.sweep();
  assert.equal(d.daemon.sessions.sessions.has("hb"), false);
  assert.deepEqual(await beat("nobody"), { ok: true, known: false });
  assert.equal(d.daemon.sessions.sessions.has("nobody"), false);
});

test("SES-U11 another session's tab is refused with the holder and the take-over hint, on a tool and on adopt", async () => {
  const d = await daemon();
  await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const tab = (await d.call("tabs", { action: "new" }, "owner")).tab.tab;
  for (const r of [await d.call("click", { target: "#x", tab }, "other"), await d.call("tabs", { action: "adopt", tab }, "other")]) {
    assert.equal(r.error.code, "TAB_NOT_OWNED");
    assert.equal(r.error.holder, "owner");
    assert.match(r.error.hint, new RegExp(`tabs\\(\\{action: "adopt", tab: ${tab}, force: true\\}\\)`));
  }
  assert.equal((await d.call("tabs", { action: "adopt", tab, force: true }, "other")).current, tab);
});

test("SES-U12 actions on one tab run one at a time; a forced adopt waits for the action in flight", async () => {
  const d = await daemon();
  /** @type {{start: number, end: number}[]} */
  const clicks = [];
  await browser(d.port, {
    handlers: {
      "dom.call": async ({ tabId, op, allFrames }, b) => {
        if (op === "click") {
          const span = { start: Date.now(), end: 0 };
          clicks.push(span);
          await new Promise((r) => setTimeout(r, 150));
          span.end = Date.now();
          return { ok: true, resolved: {} };
        }
        const tab = b.tabs.find((t) => t.tabId === tabId);
        const result = op === "info" ? { ok: true, url: tab?.url, title: tab?.title, mutations: 0 } : op === "dialogLog" ? { ok: true, dialogs: [] } : { ok: true };
        return allFrames ? { frames: [{ frameId: 0, result }] } : result;
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  const tab = (await d.call("tabs", { action: "new" }, "a")).tab.tab;
  const [one, two] = await Promise.all([d.call("click", { target: "#x" }, "a"), d.call("click", { target: "#y" }, "a")]);
  assert.equal(one.ok && two.ok, true);
  assert.equal(clicks.length, 2);
  // the first click's settle (500 ms navigation watch + 300 ms quiet) ends before the second starts
  assert.ok(clicks[1].start - clicks[0].end >= 500, `second click started ${clicks[1].start - clicks[0].end} ms after the first ended`);

  /** @type {string[]} */
  const order = [];
  const acting = d.call("click", { target: "#x" }, "a").then(() => order.push("click"));
  await until(() => clicks.length === 3);
  const taking = d.call("tabs", { action: "adopt", tab, force: true }, "b").then((r) => order.push(r.ok ? "adopt" : "adopt failed"));
  await Promise.all([acting, taking]);
  assert.deepEqual(order, ["click", "adopt"]);
});

test("SES-U13 the current tab closed in the browser is TAB_CLOSED; navigate then opens a new tab", async () => {
  const d = await daemon();
  const b = await browser(d.port, {
    handlers: {
      "tabs.navigate": ({ tabId, url }, fake) => {
        for (const name of ["nav.beforeNavigate", "nav.domContentLoaded"]) fake.emit(name, { tabId, frameId: 0, url });
        return {};
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  const tab = (await d.call("tabs", { action: "new" }, "s")).tab.tab;
  b.tabs = b.tabs.filter((t) => t.tabId !== tab);
  b.emit("tabs.removed", { tabId: tab });
  await until(() => !d.daemon.sessions.ownerOf("fake-1", tab));
  assert.equal((await d.call("get", { target: "#x" }, "s")).error.code, "TAB_CLOSED");
  const opened = await d.call("navigate", { url: "about:blank" }, "s");
  assert.equal(opened.ok, true, JSON.stringify(opened));
  assert.notEqual(opened.tab, tab);
  assert.equal(d.daemon.sessions.sessions.get("s")?.current?.tabId, opened.tab);
});

test("API-U07 a result names the tab it acted on; tabs keeps its own tab field", async () => {
  const d = await daemon();
  await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const tab = (await d.call("tabs", { action: "new" }, "s")).tab.tab;
  const got = await d.call("get", { target: "#x" }, "s");
  assert.equal(got.ok, true, JSON.stringify(got));
  assert.equal(got.tab, tab);
  const listed = await d.call("tabs", { action: "list" }, "s");
  assert.equal(listed.tab, undefined);
  assert.equal(typeof (await d.call("tabs", { action: "select", tab }, "s")).tab, "object");
});

test("API-U10 the daemon tells the extension which tabs to watch after every change of ownership", async () => {
  const d = await daemon();
  const b = await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const watched = () => b.events.filter((e) => e.event === "watch").map((e) => [...e.data.tabIds].sort());
  await until(() => watched().length === 1);
  assert.deepEqual(watched().at(-1), []);
  const one = (await d.call("tabs", { action: "new" }, "s")).tab.tab;
  await until(() => watched().some((ids) => ids.includes(one)));
  const two = (await d.call("tabs", { action: "new" }, "s")).tab.tab;
  await until(() => watched().some((ids) => ids.length === 2));
  await d.call("tabs", { action: "release", tab: one }, "s");
  await until(() => String(watched().at(-1)) === String([two]));
});

test("SES-U07 ownership survives a daemon restart through sessions.json", async () => {
  const first = await startDaemon();
  const b = await connectFakeBrowser(first.port);
  await until(() => first.daemon.browsers.connected().length === 1);
  const tab = (await first.call("tabs", { action: "new" }, "keep")).tab.tab;
  b.close();
  await first.close();
  const second = await daemon({ home: first.home });
  const again = await browser(second.port);
  again.tabs = b.tabs;
  await until(() => second.daemon.browsers.connected().length === 1);
  const list = await second.call("tabs", { action: "list" }, "keep");
  assert.ok(list.tabs.some((/** @type {any} */ t) => t.tab === tab && t.mine), JSON.stringify(list));
});

test("STAT-U01 no browser: browsers empty, setup names loading the extension", async () => {
  const d = await daemon();
  const r = await d.call("status");
  assert.deepEqual(r.browsers, []);
  assert.match(r.setup.join("\n"), /load the browserctl extension/);
});

test("STAT-U02 / STAT-U03 userScripts off is a setup step; allowDebugger clears a cancel", async () => {
  const d = await daemon();
  await browser(d.port, { userScripts: false });
  await until(() => d.daemon.browsers.connected().length === 1);
  d.daemon.browsers.connected()[0].debuggerCanceled = true;
  const before = await d.call("status");
  assert.equal(before.browsers[0].userScripts, false);
  assert.match(before.setup.join("\n"), /Allow User Scripts/);
  assert.equal(before.browsers[0].debuggerCanceled, true);
  const cleared = await d.call("status", { allowDebugger: true });
  assert.equal(cleared.browsers[0].debuggerCanceled, false);
});

test("TABS-U01 / TABS-U02 close needs a tab; each session sees only its own tabs as mine", async () => {
  const d = await daemon();
  await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  assert.equal((await d.call("tabs", { action: "close" })).error.code, "INVALID_PARAMS");
  const a = (await d.call("tabs", { action: "new" }, "a")).tab.tab;
  const b = (await d.call("tabs", { action: "new" }, "b")).tab.tab;
  const mine = async (/** @type {string} */ s) => (await d.call("tabs", { action: "list" }, s)).tabs.filter((/** @type {any} */ t) => t.mine).map((/** @type {any} */ t) => t.tab);
  assert.deepEqual(await mine("a"), [a]);
  assert.deepEqual(await mine("b"), [b]);
});

test("CLICK-U01 refs and frame refs are told apart from selectors", () => {
  for (const ref of ["e5", "f1e7"]) assert.match(ref, REF);
  for (const selector of ["#save", "text=Save", "e5x", "role=button"]) assert.doesNotMatch(selector, REF);
  assert.equal(Daemon.frameOf("f1e7"), 1);
  assert.equal(Daemon.frameOf("e5"), 0);
  assert.equal(Daemon.frameOf("#save"), 0);
});

test("CLICK-U04 / API-U02 invalid click parameters are INVALID_PARAMS naming the valid ones", async () => {
  const d = await daemon();
  for (const params of [{ target: "#x", modifiers: ["Shift", "Shift"] }, { target: "#x", button: "back" }, { selector: "#x" }]) {
    const r = await d.call("click", params);
    assert.equal(r.error.code, "INVALID_PARAMS", JSON.stringify(params));
    assert.match(r.error.hint, /Valid parameters: target, button, doubleClick, modifiers, timeout, scroll, wait, lane, tab\./);
  }
});

test("CLICK-U05 a tab another session owns is refused before the extension is asked", async () => {
  const d = await daemon();
  const b = await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const tab = (await d.call("tabs", { action: "new" }, "owner")).tab.tab;
  const asked = b.requests.length;
  const r = await d.call("click", { target: "#x", tab }, "other");
  assert.equal(r.error.code, "TAB_NOT_OWNED");
  assert.ok(!b.requests.slice(asked).some((q) => q.method === "dom.call" || q.method.startsWith("debugger.")));
});

test("CLICK-U06 Playwright errors map to the public codes", () => {
  const cases = [
    ["locator.click: Error: strict mode violation: locator('button') resolved to 2 elements", "AMBIGUOUS_TARGET"],
    ["<div id=\"overlay\"></div> intercepts pointer events\nretrying click action", "TARGET_COVERED"],
    ["element is not enabled", "TARGET_DISABLED"],
    ["locator.click: Timeout 1500ms exceeded.\n  - element is inert", "TARGET_DISABLED"],
    ["element is not visible", "TARGET_HIDDEN"],
    ["Error: Element is not an <input>, <textarea> or [contenteditable] element", "TARGET_NOT_EDITABLE"],
    ["Target page, context or browser has been closed", "TAB_CLOSED"],
    ["Timeout 5000ms exceeded.", "TIMEOUT"],
  ];
  for (const [message, code] of cases) assert.equal(mapPlaywrightError(new Error(message)).code, code, message);
});

test("NAV-U01 / NAV-U02 navigate takes exactly one of url and action; a bare host gets https", async () => {
  const d = await daemon();
  const b = await browser(d.port, {
    handlers: {
      "tabs.navigate": ({ tabId, url }, fake) => {
        const tab = fake.tabs.find((t) => t.tabId === tabId);
        if (tab) tab.url = url;
        for (const name of ["nav.beforeNavigate", "nav.committed", "nav.domContentLoaded"]) fake.emit(name, { tabId, frameId: 0, url });
        return {};
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  assert.equal((await d.call("navigate", { url: "https://a.test", action: "back" })).error.code, "INVALID_PARAMS");
  assert.equal((await d.call("navigate", {})).error.code, "INVALID_PARAMS");
  await d.call("navigate", { url: "example.com" });
  assert.equal(b.requests.find((r) => r.method === "tabs.navigate")?.params.url, "https://example.com");
});

test("READ-U01 slices end at a line boundary and the last one has no nextOffset", () => {
  const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
  const first = sliceText(text, 0, 100);
  assert.ok(first.text.endsWith("\n"));
  assert.equal(first.nextOffset, first.text.length);
  let offset = 0;
  let joined = "";
  for (;;) {
    const slice = sliceText(text, offset, 100);
    joined += slice.text;
    if (slice.nextOffset === null) break;
    offset = slice.nextOffset;
  }
  assert.equal(joined, text);
  assert.deepEqual(sliceText(text, text.length, 100), { text: "", nextOffset: null });
});

test("READ-U02 maxChars: 0 returns full remaining text with nextOffset: null", () => {
  const text = Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n");
  assert.deepEqual(sliceText(text, 0, 0), { text, nextOffset: null });
  assert.deepEqual(sliceText(text, 10, 0), { text: text.slice(10), nextOffset: null });
});

test("EVAL-U01 serialization: undefined, node, cycle, deep nesting, Web types, and >1 MB string unlimited", async () => {
  const d = await daemon();
  await browser(d.port, { handlers: { "eval.user": async ({ code }) => ({ ok: true, value: await (0, eval)(code) }) } });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });
  const undef = await d.call("evaluate", { function: "() => undefined" });
  assert.deepEqual([undef.value, undef.type], [null, "undefined"]);
  class FakeNode {
    nodeType = 1;
    outerHTML = `<p>${"x".repeat(400)}</p>`;
  }
  /** @type {any} */ (globalThis).Node = FakeNode;
  try {
    const nodeFull = await d.call("evaluate", { function: "() => new Node()" });
    assert.equal(nodeFull.type, "node");
    assert.equal(nodeFull.value.__type, "node");
    assert.equal(nodeFull.value.preview, `<p>${"x".repeat(400)}</p>`);
  } finally {
    delete (/** @type {any} */ (globalThis).Node);
  }
  const cycle = await d.call("evaluate", { function: "() => { const a = { name: 'a' }; a.self = a; return a; }" });
  assert.deepEqual(cycle.value, { name: "a", self: "[circular]" });
  const deepUnlimited = await d.call("evaluate", { function: "() => { let o = { leaf: 1 }; for (let i = 0; i < 30; i++) o = { n: o }; return o; }" });
  assert.ok(!JSON.stringify(deepUnlimited.value).includes("[too deep]"));
  const webTypes = await d.call("evaluate", {
    function: `() => {
      const fd = new FormData();
      fd.append("k", "v");
      const err = new TypeError("bad");
      err.cause = new Error("root");
      return {
        headers: new Headers({ "x-a": "1" }),
        params: new URLSearchParams("a=1&b=2"),
        url: new URL("https://example.com/p"),
        re: /abc/gi,
        fd,
        bytes: new Uint8Array([1, 2, 3]),
        map: new Map([["m", 2]]),
        set: new Set([3, 4]),
        big: 42n,
        date: new Date("2026-01-01T00:00:00.000Z"),
        err,
      };
    }`,
  });
  assert.deepEqual(webTypes.value.headers, { "x-a": "1" });
  assert.deepEqual(webTypes.value.params, { a: "1", b: "2" });
  assert.equal(webTypes.value.url, "https://example.com/p");
  assert.equal(webTypes.value.re, "/abc/gi");
  assert.deepEqual(webTypes.value.fd, { k: "v" });
  assert.deepEqual(webTypes.value.bytes, { __type: "bytes", base64: Buffer.from([1, 2, 3]).toString("base64"), byteLength: 3 });
  assert.deepEqual(webTypes.value.map, { m: 2 });
  assert.deepEqual(webTypes.value.set, [3, 4]);
  assert.equal(webTypes.value.big, "42");
  assert.equal(webTypes.value.date, "2026-01-01T00:00:00.000Z");
  assert.equal(webTypes.value.err.__type, "error");
  assert.equal(webTypes.value.err.name, "TypeError");
  assert.equal(webTypes.value.err.message, "bad");
  assert.equal(webTypes.value.err.cause.message, "root");
  const over1MB = await d.call("evaluate", { function: "() => 'y'.repeat(1024 * 1024 + 10)" });
  assert.equal(over1MB.truncated, false);
  assert.equal(over1MB.value.length, 1024 * 1024 + 10);
});

test("EVAL-U02 arg is passed to (arg) => ... and (el, arg) => ... with target", async () => {
  const d = await daemon();
  await browser(d.port, {
    handlers: {
      "dom.call": ({ op }) => {
        if (op === "mark") return { ok: true, nonce: "n1" };
        if (op === "unmark") return { ok: true };
        return { ok: true, url: "", title: "", mutations: 0, dialogs: [] };
      },
      "eval.user": async ({ code }) => {
        const fakeEl = { tagName: "BUTTON", removed: false, removeAttribute() { this.removed = true; } };
        const savedDoc = /** @type {any} */ (globalThis).document;
        /** @type {any} */ (globalThis).document = {
          querySelector: (/** @type {string} */ s) => (s.includes("n1") ? fakeEl : null),
          querySelectorAll: () => [],
        };
        try {
          return { ok: true, value: await (0, eval)(code) };
        } finally {
          if (savedDoc === undefined) delete (/** @type {any} */ (globalThis).document);
          else /** @type {any} */ (globalThis).document = savedDoc;
        }
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });
  const r1 = await d.call("evaluate", { function: "(a) => ({ sum: a.x + a.y })", arg: { x: 2, y: 3 } });
  assert.deepEqual(r1.value, { sum: 5 });
  const r2 = await d.call("evaluate", { function: "(el, a) => `${el.tagName}:${a.label}`", target: "e1", arg: { label: "go" } });
  assert.equal(r2.value, "BUTTON:go");
});

test("EVAL-U03 closed shadow root cleans mark and suggests get; USER_SCRIPTS_OFF when disabled", async () => {
  const d = await daemon();
  let unmarked = 0;
  await browser(d.port, {
    userScripts: true,
    handlers: {
      "dom.call": ({ op }) => {
        if (op === "mark") return { ok: true, nonce: "closed1" };
        if (op === "unmark") {
          unmarked++;
          return { ok: true };
        }
        return { ok: true, url: "", title: "", mutations: 0, dialogs: [] };
      },
      "eval.user": async ({ code }) => {
        const savedDoc = /** @type {any} */ (globalThis).document;
        /** @type {any} */ (globalThis).document = { querySelector: () => null, querySelectorAll: () => [] };
        try {
          return { ok: true, value: await (0, eval)(code) };
        } finally {
          if (savedDoc === undefined) delete (/** @type {any} */ (globalThis).document);
          else /** @type {any} */ (globalThis).document = savedDoc;
        }
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });
  const missed = await d.call("evaluate", { function: "(el) => el.tagName", target: "e1" });
  assert.equal(missed.ok, false);
  assert.equal(missed.error.code, "EVAL_ERROR");
  assert.match(missed.error.hint, /get/i);
  assert.match(missed.error.hint, /closed shadow roots/i);
  assert.equal(unmarked, 1);
  const savedChrome = /** @type {any} */ (globalThis).chrome;
  /** @type {any} */ (globalThis).chrome = {};
  try {
    const swDom = await import("../../extension/sw/dom.js");
    await assert.rejects(() => swDom.evaluate({ tabId: 1, frameId: 0, code: "1 + 2" }), { code: "USER_SCRIPTS_OFF" });
  } finally {
    if (savedChrome === undefined) delete (/** @type {any} */ (globalThis).chrome);
    else /** @type {any} */ (globalThis).chrome = savedChrome;
  }
});

test("EVAL-U04 frame resolution: integer, f2 prefix, URL substring, all, and missing URL", async () => {
  const d = await daemon();
  /** @type {number[]} */
  const seenFrames = [];
  await browser(d.port, {
    handlers: {
      "dom.frames": () => ({
        frames: [
          { frameId: 0, parentFrameId: -1, url: "https://main.test/" },
          { frameId: 2, parentFrameId: 0, url: "https://widget.test/embed" },
        ],
      }),
      "eval.user": async ({ frameId, code }) => {
        seenFrames.push(frameId);
        const val = await (0, eval)(code);
        return { ok: true, value: { ...val, value: `${frameId}:${val.value}` } };
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });
  const byInt = await d.call("evaluate", { function: "() => 'ok'", frame: 2 });
  assert.equal(byInt.value, "2:ok");
  const byPrefix = await d.call("evaluate", { function: "() => 'ok'", frame: "f2" });
  assert.equal(byPrefix.value, "2:ok");
  const byUrl = await d.call("evaluate", { function: "() => 'ok'", frame: "widget.test" });
  assert.equal(byUrl.value, "2:ok");
  const all = await d.call("evaluate", { function: "() => 'ok'", frame: "all" });
  assert.equal(all.lane, "dom");
  assert.equal(all.frames.length, 2);
  assert.deepEqual(all.frames.map((/** @type {any} */ f) => [f.frameId, f.url, f.value]), [
    [0, "https://main.test/", "0:ok"],
    [2, "https://widget.test/embed", "2:ok"],
  ]);
  const missing = await d.call("evaluate", { function: "() => 'ok'", frame: "missing.test" });
  assert.equal(missing.error.code, "TARGET_NOT_FOUND");
  assert.deepEqual(seenFrames, [2, 2, 2, 0, 2]);
});

test("EVAL-U06 lane auto falls back to CDP on USER_SCRIPTS_OFF and closed shadow root; lane dom refuses fallback; init and action+wait work", async () => {
  /** @type {any[]} */
  const cdpEvals = [];
  /** @type {any[]} */
  const inits = [];
  let userScriptsOff = true;
  const d = await daemon({
    cdp: () => ({
      async evaluate(/** @type {any} */ _ref, /** @type {any} */ fn, /** @type {any} */ target, /** @type {any} */ opts) {
        cdpEvals.push({ fn, target, opts });
        return { value: target ? `cdp:${target}` : "cdp-fallback-ok", type: "string" };
      },
      async addInitScript(/** @type {any} */ _ref, /** @type {any} */ fn, /** @type {any} */ opts) {
        inits.push({ fn, opts });
      },
      async detach() {},
      forgetTab() {},
      close() {},
    }),
  });
  await browser(d.port, {
    handlers: {
      "dom.call": ({ op, allFrames }) => {
        if (op === "mark") return { ok: true, nonce: "closed-shadow" };
        if (op === "unmark") return { ok: true };
        if (op === "findText") {
          const hit = { ok: true, found: true, element: { ref: "e9", role: "status", name: "Saved" } };
          return allFrames ? { frames: [{ frameId: 0, result: hit }] } : hit;
        }
        const info = { ok: true, url: "https://app.test/", title: "App", mutations: 1, content: 1, dialogs: [] };
        return allFrames ? { frames: [{ frameId: 0, result: info }] } : info;
      },
      "eval.user": async ({ code }) => {
        if (userScriptsOff) throw Object.assign(new Error("userScripts off"), { code: "USER_SCRIPTS_OFF" });
        const savedDoc = /** @type {any} */ (globalThis).document;
        /** @type {any} */ (globalThis).document = { querySelector: () => null, querySelectorAll: () => [] };
        try {
          return { ok: true, value: await (0, eval)(code) };
        } finally {
          if (savedDoc === undefined) delete (/** @type {any} */ (globalThis).document);
          else /** @type {any} */ (globalThis).document = savedDoc;
        }
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });

  // 1. lane: "dom" refuses fallback and surfaces USER_SCRIPTS_OFF
  const domOnly = await d.call("evaluate", { function: "() => 1", lane: "dom" });
  assert.equal(domOnly.ok, false);
  assert.equal(domOnly.error.code, "USER_SCRIPTS_OFF");

  // 2. default lane: "auto" automatically falls back to CDP on USER_SCRIPTS_OFF
  const autoFallback = await d.call("evaluate", { function: "() => 1" });
  assert.equal(autoFallback.ok, true);
  assert.equal(autoFallback.lane, "cdp");
  assert.equal(autoFallback.value, "cdp-fallback-ok");

  // 3. closed shadow root in DOM lane automatically falls back to CDP when lane is "auto"
  userScriptsOff = false;
  const closedAuto = await d.call("evaluate", { function: "(el) => el.tagName", target: "e5" });
  assert.equal(closedAuto.ok, true);
  assert.equal(closedAuto.lane, "cdp");
  assert.equal(closedAuto.value, "cdp:e5");

  // 4. init: true registers tab-scoped document_start script via CDP (refused on lane: "dom")
  assert.equal((await d.call("evaluate", { function: "() => {}", init: true, lane: "dom" })).error.code, "INVALID_PARAMS");
  const initRes = await d.call("evaluate", { function: "(cfg) => { window.__cfg = cfg; }", arg: { flag: 1 }, init: true });
  assert.equal(initRes.ok, true);
  assert.equal(initRes.lane, "cdp");
  assert.equal(initRes.registered, true);
  assert.equal(inits.length, 1);
  assert.deepEqual(inits[0].opts, { arg: { flag: 1 }, hasArg: true });

  // 5. action: true + wait settles and returns outcome and waited
  const acted = await d.call("evaluate", { function: "() => 'clicked'", lane: "cdp", action: true, wait: { text: "Saved" } });
  assert.equal(acted.ok, true);
  assert.equal(acted.lane, "cdp");
  assert.ok(acted.outcome);
  assert.equal(acted.waited.ok, true);
});

test("TABS-U04 tabs new select: false preserves current tab; close and release purge per-tab daemon/CDP state", async () => {
  /** @type {number[]} */
  const forgotten = [];
  const d = await daemon({
    cdp: () => ({
      forgetTab(/** @type {any} */ ref) {
        forgotten.push(ref.tabId);
      },
      async detach(/** @type {any} */ ref) {
        forgotten.push(ref.tabId);
      },
      close() {},
    }),
  });
  const b = await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  const t1 = (await d.call("tabs", { action: "new" })).tab.tab;
  const t2Res = await d.call("tabs", { action: "new", select: false });
  assert.equal(t2Res.ok, true);
  assert.notEqual(t2Res.tab.tab, t1);
  assert.equal(t2Res.current, t1, "select: false keeps current on first tab");

  // Seed per-tab request and console state on t2, then release it -> state must be purged
  b.emit("net.request", { phase: "send", tabId: t2Res.tab.tab, requestId: "r1", method: "GET", url: "https://a.test/", type: "xmlhttprequest", at: 1 });
  await until(() => (d.daemon.requests.get(`fake-1:${t2Res.tab.tab}`)?.length ?? 0) === 1);
  await d.call("tabs", { action: "release", tab: t2Res.tab.tab });
  assert.equal(d.daemon.requests.has(`fake-1:${t2Res.tab.tab}`), false);
  assert.ok(forgotten.includes(t2Res.tab.tab));
});

test("EVAL-U05 transparent IPC chunking reassembles >16 MB return value", async () => {
  const savedChrome = /** @type {any} */ (globalThis).chrome;
  let execCount = 0;
  /** @type {any} */ (globalThis).chrome = {
    userScripts: {
      async execute(/** @type {any} */ opts) {
        execCount++;
        return [{ result: await (0, eval)(opts.js[0].code) }];
      },
    },
  };
  try {
    const swDom = await import("../../extension/sw/dom.js");
    const { evaluateSource } = await import("../../src/daemon/tools/other-tools.js");
    const code = evaluateSource("() => 'a'.repeat(17 * 1024 * 1024)", null);
    const ans = await swDom.evaluate({ tabId: 1, frameId: 0, code });
    assert.equal(ans.ok, true);
    assert.equal(ans.value.value.length, 17 * 1024 * 1024);
    assert.ok(execCount >= 4, `expected initial + >=2 slice reads + cleanup, got ${execCount}`);
    assert.deepEqual(Object.keys(/** @type {any} */ (globalThis).__bctlChunks ?? {}), []);
  } finally {
    delete (/** @type {any} */ (globalThis).__bctlChunks);
    if (savedChrome === undefined) delete (/** @type {any} */ (globalThis).chrome);
    else /** @type {any} */ (globalThis).chrome = savedChrome;
  }
});

test("RUN-U01 run returns >1 MB value unlimited and >200 console lines uncapped", async () => {
  const bigValue = "r".repeat(1024 * 1024 + 100);
  const manyLines = Array.from({ length: 250 }, (_, i) => `line-${i}`);
  const d = await daemon({
    cdp: () => ({
      async run() {
        return { value: bigValue, console: manyLines };
      },
      close() {},
    }),
  });
  await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });
  const r = await d.call("run", { code: "return 'big'" });
  assert.equal(r.ok, true);
  assert.equal(r.truncated, false);
  assert.equal(r.value.length, bigValue.length);
  assert.equal(r.console.length, 250);
  // Also verify run-worker.js has no 200-line cap and preserves binary/collections/DAGs cleanly.
  const workerSrc = fs.readFileSync(path.resolve("src/daemon/cdp/run-worker.js"), "utf8");
  assert.ok(!workerSrc.includes("lines.length < 200"), "run-worker.js must not cap console at 200 lines");
  const { serializeValue } = await import("../../src/daemon/cdp/run-worker.js");
  const shared = { ok: 1 };
  const serialized = /** @type {any} */ (
    serializeValue({
      buf: Buffer.from([1, 2, 3]),
      u8: new Uint8Array([4, 5]),
      map: new Map([["k", "v"]]),
      set: new Set([1, 2]),
      err: new Error("worker-boom"),
      a: shared,
      b: shared,
    })
  );
  assert.deepEqual(serialized.buf, { __type: "bytes", base64: Buffer.from([1, 2, 3]).toString("base64"), byteLength: 3 });
  assert.deepEqual(serialized.u8, { __type: "bytes", base64: Buffer.from([4, 5]).toString("base64"), byteLength: 2 });
  assert.deepEqual(serialized.map, { k: "v" });
  assert.deepEqual(serialized.set, [1, 2]);
  assert.equal(serialized.err.__type, "error");
  assert.match(serialized.err.stack, /worker-boom/);
  assert.deepEqual(serialized.a, { ok: 1 });
  assert.deepEqual(serialized.b, { ok: 1 });
});

test("API-U03 a browser speaking another protocol gets EXTENSION_OUTDATED", async () => {
  const d = await daemon();
  await browser(d.port, { protocol: 999 });
  await until(() => d.daemon.browsers.connected().length === 1);
  assert.equal((await d.call("tabs", { action: "new" })).error.code, "EXTENSION_OUTDATED");
});

test("API-U04 the call log records evaluate's code in full, with the browser alias", async () => {
  const d = await daemon();
  await browser(d.port, { handlers: { "eval.user": async ({ code }) => ({ ok: true, value: await (0, eval)(code) }) } });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" }, "logged");
  const code = `() => ${JSON.stringify("z".repeat(5000))}.length`;
  await d.call("evaluate", { function: code }, "logged");
  const lines = fs.readFileSync(path.join(d.home, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const entry = lines.find((l) => l.tool === "evaluate");
  assert.equal(entry.params.function, code);
  assert.equal(entry.browser, "chrome-1");
  assert.equal(entry.session, "logged");
  assert.equal(entry.ok, true);
});

test("DOM-U01 a call that meets a document being replaced is repeated on the new one; a removed child frame is gone", async () => {
  const d = await daemon();
  let replaced = 0;
  await browser(d.port, {
    handlers: {
      "dom.call": ({ op, frameId }) => {
        if (op === "get" && replaced++ === 0) throw Object.assign(new Error("Frame with ID 0 was removed."), { code: "DOCUMENT_REPLACED" });
        if (op === "get" && frameId === 3) throw Object.assign(new Error("Frame with ID 3 was removed."), { code: "DOCUMENT_REPLACED" });
        return op === "get" ? { ok: true, value: "after", resolved: { ref: null, role: "button", name: "" }, cut: 0 } : { ok: true, url: "", title: "", mutations: 0, dialogs: [] };
      },
    },
  });
  await until(() => d.daemon.browsers.connected().length === 1);
  await d.call("tabs", { action: "new" });
  const r = await d.call("get", { target: "#x" });
  assert.equal(r.value, "after", JSON.stringify(r));
  assert.equal(replaced, 2);
  assert.equal((await d.call("get", { target: "f3e1" })).error.code, "REF_NOT_FOUND");
});

test("DOM-U02 dialog-shim leaves unarmed pages untouched and survives poisoned globals when armed", async () => {
  const vmMod = await import("node:vm");
  const shimSource = fs.readFileSync(path.resolve("extension/runtime/dialog-shim.js"), "utf8");
  /** @type {Map<string, Function[]>} */
  const winListeners = new Map();
  /** @type {Map<string, Function[]>} */
  const docListeners = new Map();
  let rawWindowHandler = /** @type {any} */ (null);
  const nativeWindowDesc = {
    configurable: true,
    enumerable: true,
    get() {
      return rawWindowHandler;
    },
    set(/** @type {any} */ fn) {
      rawWindowHandler = fn;
    },
  };
  function FakeEvent() {}
  let prevented = false;
  FakeEvent.prototype.preventDefault = function () {
    prevented = true;
  };
  function FakeBeforeUnloadEvent() {}
  Object.setPrototypeOf(FakeBeforeUnloadEvent.prototype, FakeEvent.prototype);
  let assignedReturnValue = "";
  const nativeReturnDesc = {
    configurable: true,
    enumerable: true,
    get() {
      return assignedReturnValue;
    },
    set(/** @type {string} */ v) {
      assignedReturnValue = v;
    },
  };
  Object.defineProperty(FakeBeforeUnloadEvent.prototype, "returnValue", nativeReturnDesc);
  function FakeBody() {}
  Object.defineProperty(FakeBody.prototype, "onbeforeunload", { ...nativeWindowDesc });
  function FakeFrameSet() {}
  Object.defineProperty(FakeFrameSet.prototype, "onbeforeunload", { ...nativeWindowDesc });

  const docEl = { dataset: /** @type {Record<string, string>} */ ({}) };
  const fakeDoc = {
    documentElement: docEl,
    readyState: "loading",
    createElement(/** @type {string} */ name) {
      return name === "frameset" ? Object.create(FakeFrameSet.prototype) : {};
    },
    addEventListener(/** @type {string} */ type, /** @type {Function} */ fn) {
      docListeners.set(type, [...(docListeners.get(type) ?? []), fn]);
    },
  };
  const fakeWin = {
    alert: () => "native-alert",
    confirm: () => true,
    prompt: () => "native-prompt",
    addEventListener(/** @type {string} */ type, /** @type {Function} */ fn) {
      winListeners.set(type, [...(winListeners.get(type) ?? []), fn]);
    },
    dispatchEvent(/** @type {{type: string}} */ ev) {
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
    },
  };
  Object.defineProperty(fakeWin, "onbeforeunload", nativeWindowDesc);

  const ctx = vmMod.createContext({
    window: fakeWin,
    Window: function FakeWindow() {},
    document: fakeDoc,
    Event: FakeEvent,
    BeforeUnloadEvent: FakeBeforeUnloadEvent,
    HTMLBodyElement: FakeBody,
    Object,
    JSON,
    Math,
    Date,
    String,
  });
  vmMod.runInContext(shimSource, ctx);

  // 1. Unarmed document: BeforeUnloadEvent and window.onbeforeunload descriptors stay native
  assert.equal(Object.getOwnPropertyDescriptor(fakeWin, "onbeforeunload")?.set, nativeWindowDesc.set);
  assert.equal(Object.getOwnPropertyDescriptor(FakeBeforeUnloadEvent.prototype, "returnValue")?.set, nativeReturnDesc.set);
  assert.equal(docListeners.has("DOMContentLoaded"), false);

  // 2. Page sets window.onbeforeunload and then poisons addEventListener (DOM-E03 hostile page)
  let ranCount = 0;
  /** @type {any} */ (fakeWin).onbeforeunload = () => {
    ranCount += 1;
    return "leave?";
  };
  fakeDoc.addEventListener = () => {
    throw new Error("no listeners today");
  };
  fakeWin.addEventListener = () => {
    throw new Error("no listeners today");
  };

  // 3. Arming lazily via __bctl_dialog_arm does not throw, wraps handler, and suppresses prompt return value
  docEl.dataset.bctlDialogPolicy = JSON.stringify({ alert: "accept", confirm: "dismiss", prompt: "dismiss", scope: "always" });
  assert.doesNotThrow(() => fakeWin.dispatchEvent({ type: "__bctl_dialog_arm" }));
  assert.equal(typeof rawWindowHandler, "function");
  assert.equal(rawWindowHandler({}), undefined);
  assert.equal(ranCount, 1);
  const buEvent = /** @type {any} */ (new FakeBeforeUnloadEvent());
  buEvent.preventDefault();
  buEvent.returnValue = "stay";
  assert.equal(prevented, false);
  assert.equal(assignedReturnValue, "");
});

/**
 * A raw HTTP request, so the test controls Host and Origin (fetch does not let it set Host).
 * @param {number} port @param {string} method @param {string} pathname @param {Record<string, string>} [headers] @param {string} [body]
 * @returns {Promise<{status: number, headers: import("node:http").IncomingHttpHeaders, body: any}>}
 */
function raw(port, method, pathname, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: "127.0.0.1", port, method, path: pathname, headers: { host: `127.0.0.1:${port}`, ...headers } }, (response) => {
      /** @type {Buffer[]} */
      const chunks = [];
      response.on("data", (c) => chunks.push(c));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed = text;
        try {
          parsed = JSON.parse(text);
        } catch {}
        resolve({ status: /** @type {number} */ (response.statusCode), headers: response.headers, body: parsed });
      });
    });
    request.on("error", reject);
    request.end(body);
  });
}

/**
 * A raw WebSocket handshake: the status the daemon answers (101 when it accepts), or 0 when it
 * drops the socket without an answer.
 * @param {number} port @param {string} pathname @param {Record<string, string>} [headers]
 * @returns {Promise<number>}
 */
function upgrade(port, pathname, headers = {}) {
  return new Promise((resolve) => {
    const request = http.request({
      host: "127.0.0.1",
      port,
      path: pathname,
      headers: { host: `127.0.0.1:${port}`, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers },
    });
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(/** @type {number} */ (response.statusCode));
    });
    request.on("response", (response) => {
      response.resume();
      resolve(/** @type {number} */ (response.statusCode));
    });
    request.on("error", () => resolve(0));
    request.end();
  });
}

test("API-U11 HTTP: a web Origin or a foreign Host is refused before routing; local callers and /health are answered", async () => {
  const d = await daemon();
  const json = { "content-type": "application/json" };
  const port = d.port;
  const calls = [
    ["POST", "/tools/tabs", JSON.stringify({ action: "list" }), 200],
    ["GET", "/tools", undefined, 200],
    ["POST", "/sessions/probe/heartbeat", undefined, 200],
    ["DELETE", "/sessions/probe", undefined, 200],
    ["GET", "/nowhere", undefined, 404],
  ];
  const origins = ["http://evil.example", "null", "", "chrome-extension://x"];
  const hosts = [`evil.example:${port}`, `localhost.:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`];
  for (const [method, pathname, body, status] of calls) {
    const send = (/** @type {Record<string, string>} */ headers) => raw(port, /** @type {string} */ (method), /** @type {string} */ (pathname), { ...json, ...headers }, /** @type {any} */ (body));
    for (const host of [`127.0.0.1:${port}`, `LOCALHOST:${port}`]) {
      const local = await send({ host, "x-browserctl-session": "local" });
      assert.equal(local.status, status, `${method} ${pathname} from a local caller via ${host}`);
      assert.equal(local.headers["access-control-allow-origin"], undefined);
    }
    const refusals = [...origins.map((value) => ["origin", value]), ...hosts.map((value) => ["host", value])];
    for (const [header, value] of refusals) {
      const refused = await send({ "x-browserctl-session": "web", [header]: value });
      const what = `${method} ${pathname} with ${header}: "${value}"`;
      assert.equal(refused.status, 403, what);
      assert.equal(refused.body.ok, false, what);
      assert.equal(refused.body.error.code, "REQUEST_REFUSED", what);
      assert.match(refused.body.error.message, header === "origin" ? /Origin header/ : /Host header/, what);
      assert.match(refused.body.error.hint, new RegExp(`http://127\\.0\\.0\\.1:${port} from a local process`), what);
      assert.equal(refused.headers["access-control-allow-origin"], undefined, what);
    }
  }
  const heartbeat = await raw(port, "POST", "/sessions/web/heartbeat");
  assert.equal(heartbeat.body.known, false, "a refused call creates no session");
  const log = fs.readFileSync(path.join(d.home, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(log.some((l) => l.session === "local"), "local calls are logged");
  assert.ok(!log.some((l) => l.session === "web"), "refused calls are not logged");

  const fromExtension = await raw(port, "GET", "/health", { origin: "chrome-extension://fakeextensionid" });
  assert.equal(fromExtension.status, 200);
  assert.equal(fromExtension.headers["access-control-allow-origin"], "chrome-extension://fakeextensionid");
  const fromPage = await raw(port, "GET", "/health", { origin: "http://evil.example" });
  assert.equal(fromPage.status, 200);
  assert.equal(fromPage.headers["access-control-allow-origin"], undefined);
  assert.equal((await raw(port, "GET", "/health")).headers["access-control-allow-origin"], undefined);
  assert.equal((await raw(port, "GET", "/health", { host: `evil.example:${port}` })).status, 403);
});

test("API-U12 WebSocket: /extension only from an extension origin, /cdp only without Origin, both only on the daemon's Host", async () => {
  /** @type {string[]} */
  const served = [];
  const d = await daemon({ cdp: () => ({ serveWorker: (/** @type {string} */ session, /** @type {any} */ ws) => (served.push(session), ws.close()), close() {} }) });
  await assert.rejects(browser(d.port, { origin: null }), "no Origin on /extension");
  await assert.rejects(browser(d.port, { origin: "http://evil.example" }), "a web Origin on /extension");
  assert.equal(await upgrade(d.port, "/extension", { origin: "http://evil.example" }), 403);
  assert.equal(await upgrade(d.port, "/extension", { origin: "null" }), 403);
  assert.equal(await upgrade(d.port, "/extension", { origin: "chrome-extension://fakeextensionid", host: `evil.example:${d.port}` }), 403);
  assert.equal(d.daemon.browsers.connected().length, 0);
  await browser(d.port);
  await until(() => d.daemon.browsers.connected().length === 1);

  assert.equal(await upgrade(d.port, "/cdp?session=x", { origin: "http://evil.example" }), 403);
  assert.equal(await upgrade(d.port, "/cdp?session=x", { origin: "null" }), 403);
  assert.equal(await upgrade(d.port, "/cdp?session=x", { host: `evil.example:${d.port}` }), 403);
  assert.deepEqual(served, []);
  assert.equal(await upgrade(d.port, "/cdp?session=x"), 101);
  await until(() => served.length === 1);
  assert.deepEqual(served, ["x"]);
});
