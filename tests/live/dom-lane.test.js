// @ts-check
// DOM-lane tabs, navigation, settle and actions against fixture pages in background tabs; no
// debugger anywhere. Reading, locators and evaluate are in dom-read.test.js.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { freshPage, pageLog, refIn, sleep, startHarness } from "./harness.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let h;

before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});
// each test opens its own tabs: close them so a long file does not pile tabs up
afterEach(() => h.closeTabs());

describe("tabs and navigate", () => {
  test("TABS-E03 adopt a free tab, release it: owned, then free and still open", async () => {
    const owner = h.newSession();
    const tab = await freshPage(h, owner);
    await h.ok("tabs", { action: "release", tab }, owner);
    const s = h.newSession();
    await h.ok("tabs", { action: "adopt", tab }, s);
    assert.ok((await h.ok("tabs", { action: "list" }, s)).tabs.some((/** @type {any} */ t) => t.tab === tab && t.mine));
    await h.ok("tabs", { action: "release", tab }, s);
    const all = await h.ok("tabs", { action: "list" }, s);
    const after = all.tabs.find((/** @type {any} */ t) => t.tab === tab);
    assert.ok(after, "still open");
    assert.equal(after.holder, null);
  });

  test("NAV-E01 navigate with no current tab opens one", async () => {
    const s = h.newSession();
    const r = await h.ok("navigate", { url: `${h.base}/other.html` }, s);
    assert.equal(r.title, "Other page");
    assert.equal(r.settled, true);
  });

  test("NAV-E02 back, forward, reload; back with no history", async () => {
    // no history: a tab the user opened at the page (a tab of the session starts at about:blank)
    const single = h.newSession();
    await h.userTab(`${h.base}/other.html`);
    const only = (await h.ok("tabs", { action: "list" }, single)).tabs.find((/** @type {any} */ t) => t.url.endsWith("other.html"));
    await h.ok("tabs", { action: "adopt", tab: only.tab }, single);
    const none = await h.ok("navigate", { action: "back" }, single);
    assert.deepEqual([none.urlChanged, none.title], [false, "Other page"]);
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("navigate", { url: `${h.base}/other.html` }, s);
    assert.equal((await h.ok("navigate", { action: "back" }, s)).title, "Fixture page");
    assert.equal((await h.ok("navigate", { action: "forward" }, s)).title, "Other page");
    assert.equal((await h.ok("navigate", { action: "reload" }, s)).title, "Other page");
  });

  test("SES-U04 / TABS-E04 another session's tab is refused, adopt with force takes it", async () => {
    const a = h.newSession();
    const b = h.newSession();
    const tab = await freshPage(h, a);
    assert.equal((await h.call("snapshot", { tab }, b)).error.code, "TAB_NOT_OWNED");
    assert.equal((await h.call("tabs", { action: "adopt", tab }, b)).error.code, "TAB_NOT_OWNED");
    await h.ok("tabs", { action: "adopt", tab, force: true }, b);
    assert.equal((await h.call("snapshot", { tab }, a)).error.code, "TAB_NOT_OWNED");
  });

  test("TABS-E05 closing the current tab leaves no current tab", async () => {
    const s = h.newSession();
    const tab = await freshPage(h, s);
    const r = await h.ok("tabs", { action: "close", tab }, s);
    assert.equal(r.current, null);
    assert.equal((await h.call("click", { target: "#native" }, s)).error.code, "NO_TAB");
  });

  test("SES-E04 a session created with X-Browserctl-Close-Tabs closes the tabs it owns when it ends", async () => {
    const free = h.newSession();
    const adopted = await freshPage(h, free);
    await h.ok("tabs", { action: "release", tab: adopted }, free);
    const closing = h.newSession();
    const owned = (await h.ok("tabs", { action: "new", url: `${h.base}/page.html` }, closing, { "x-browserctl-close-tabs": "1" })).tab.tab;
    await h.ok("tabs", { action: "adopt", tab: adopted }, closing);
    const keeping = h.newSession();
    const kept = await freshPage(h, keeping);
    await h.endSession(closing);
    await h.endSession(keeping);
    const open = (await h.ok("tabs", { action: "list" }, h.newSession())).tabs.map((/** @type {any} */ t) => t.tab);
    assert.ok(!open.includes(owned), "owned tab closed");
    assert.ok(open.includes(adopted), "adopted tab stays");
    assert.ok(open.includes(kept), "a session without the header keeps its tab");
  });

  test("API-E04 the MCP server with BROWSERCTL_CLOSE_TABS=1 closes its tabs on exit", async () => {
    /** @param {Record<string, string>} extra */
    const openTabThenExit = async (extra) => {
      const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, "src/mcp/main.js")], env: { ...process.env, BROWSERCTL_PORT: String(h.port), ...extra } });
      const client = new Client({ name: "live-test", version: "1" });
      await client.connect(transport);
      const result = /** @type {any} */ (await client.callTool({ name: "tabs", arguments: { action: "new", url: `${h.base}/page.html` } }));
      const tab = JSON.parse(result.content[0].text).tab.tab;
      await client.close();
      return tab;
    };
    const closed = await openTabThenExit({ BROWSERCTL_CLOSE_TABS: "1" });
    const kept = await openTabThenExit({});
    let open = [];
    for (let i = 0; i < 20; i++) {
      open = (await h.ok("tabs", { action: "list" }, h.newSession())).tabs.map((/** @type {any} */ t) => t.tab);
      if (!open.includes(closed)) break;
      await sleep(100);
    }
    assert.ok(!open.includes(closed), "closed on exit");
    assert.ok(open.includes(kept), "kept without the variable");
  });
});

describe("settle", () => {
  const done = async (/** @type {string} */ s) => (await h.ok("evaluate", { function: "() => [...document.querySelectorAll('.done')].map((e) => e.textContent)" }, s)).value;

  test("SET-E01 a click that changes nothing returns quickly with domChanged false", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    const started = Date.now();
    const r = await h.ok("click", { target: "#nothing" }, s);
    assert.ok(Date.now() - started < 1200, `took ${Date.now() - started} ms`);
    assert.equal(r.outcome.domChanged, false);
    assert.equal(r.outcome.settled, true);
  });

  test("SET-E02 / SET-E06 a reaction from a 0 ms timer and a spinner-then-content chain are waited for, background and foreground", async () => {
    for (const focus of [false, true]) {
      const s = h.newSession();
      const tab = await freshPage(h, s, "reactions.html");
      if (focus) await h.ok("tabs", { action: "select", tab, focus: true }, s);
      const later = await h.ok("click", { target: "#t0" }, s);
      assert.equal(later.outcome.domChanged, true);
      const chain = await h.ok("click", { target: "#chain" }, s);
      assert.equal(chain.outcome.settled, true);
      assert.deepEqual(await done(s), ["done t0", "done spinner", "done chain"], `focus: ${focus}`);
    }
  });

  test("SET-E03 / CLICK-E08 a ticker that never stops returns at 3 s with settled false", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    const started = Date.now();
    const r = await h.ok("click", { target: "#ticker" }, s);
    const took = Date.now() - started;
    assert.equal(r.outcome.settled, false);
    assert.ok(took >= 2900 && took < 4500, `took ${took} ms`);
  });

  test("SET-E08 an attribute changing forever does not hold the action", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    const started = Date.now();
    const r = await h.ok("click", { target: "#churn" }, s);
    const took = Date.now() - started;
    assert.equal(r.outcome.settled, true);
    assert.equal(r.outcome.domChanged, true);
    assert.ok(took < 1500, `took ${took} ms`);
  });

  test("SET-E04 a link to a page the server delays 2 s waits for it", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    const r = await h.ok("click", { target: "#slowlink" }, s);
    assert.equal(r.outcome.urlChanged, true);
    assert.equal(r.outcome.title, "Other page");
    assert.equal(r.outcome.settled, true);
  });

  test("SET-E05 a pushState navigation reports the new URL without a load wait", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    const started = Date.now();
    const r = await h.ok("click", { target: "#push" }, s);
    assert.equal(r.outcome.urlChanged, true);
    assert.match(r.outcome.url, /#pushed$/);
    assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
  });

  test("SET-E07 a reaction 2.5 s later needs wait on the action", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    await h.ok("click", { target: "#t2500" }, s);
    assert.deepEqual(await done(s), []);
    await freshPage(h, s, "reactions.html");
    const r = await h.ok("click", { target: "#t2500", wait: { text: "done t2500" } }, s);
    assert.equal(r.waited.ok, true);
    assert.ok(r.waited.waitedMs > 0, "the wait did the waiting");
    assert.deepEqual(await done(s), ["done t2500"]);
  });
});

describe("acting", () => {
  test("CLICK-E11 errors: covered, disabled, ambiguous, unknown ref, bad selector", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const covered = await h.call("click", { target: "#covered", timeout: 1 }, s);
    assert.equal(covered.error.code, "TARGET_COVERED");
    assert.match(covered.error.message, /overlay/);
    assert.equal((await h.call("click", { target: "#disabled", timeout: 1 }, s)).error.code, "TARGET_DISABLED");
    const ambiguous = await h.call("click", { target: "role=button" }, s);
    assert.equal(ambiguous.error.code, "AMBIGUOUS_TARGET");
    assert.ok(ambiguous.error.candidates.length === 5);
    assert.equal((await h.call("click", { target: "e9999" }, s)).error.code, "REF_NOT_FOUND");
    assert.equal((await h.call("click", { target: "role=button[name=" }, s)).error.code, "INVALID_TARGET");
  });

  test("CLICK-E03 / CLICK-E07 link navigation settles; old refs then fail", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const snap = (await h.ok("snapshot", {}, s)).snapshot;
    const link = refIn(snap, 'link "Go to other"');
    const r = await h.ok("click", { target: link }, s);
    assert.equal(r.outcome.urlChanged, true);
    assert.equal(r.outcome.title, "Other page");
    assert.equal(r.outcome.settled, true);
    assert.equal((await h.call("click", { target: link }, s)).error.code, "REF_NOT_FOUND");
  });

  test("TYPE-E01 / TYPE-E03 / DOM-E04 tracked input, contenteditable, submit", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    assert.equal((await h.ok("type", { target: "#tracked", text: "abc" }, s)).value, "abc");
    assert.equal((await h.ok("type", { target: "#editor", text: "xyz" }, s)).value, "xyz");
    await h.ok("type", { target: "#query", text: "hello", submit: true }, s);
    const log = await pageLog(h, s);
    assert.ok(log.includes("tracked abc") && log.includes("editor xyz") && log.includes("submitted hello"), String(log));
  });

  test("TYPE-E05 / FORM-E03 an editor that renders a microtask later; value before submit", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    const text = 'Draft <b>&amp; "q" \'s\' é 你好 😀 \\ / | ~';
    assert.equal((await h.ok("type", { target: "#lex", text }, s)).value, text);
    const form = await h.ok("fill_form", { fields: [{ target: "#lex", value: "second" }] }, s);
    assert.equal(form.fields[0].value, "second");
    assert.equal((await h.ok("type", { target: "#q", text: "hello", submit: true }, s)).value, "hello");
    assert.deepEqual(await pageLog(h, s), ["query key Enter", "submitted hello"]);
  });

  test("TYPE-E07 contenteditable Range fill, caret insertion, line breaks, trust and undo", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    const filled = await h.ok("type", { target: "#range-editor", text: "One\nTwo" }, s);
    assert.equal(filled.value, "One\nTwo");
    assert.equal((await h.ok("press_key", { key: "!" }, s)).defaultAction, "insertText");
    assert.equal((await h.ok("press_key", { key: "Enter" }, s)).defaultAction, "newline");
    const afterEdits = (await h.ok("get", { target: "#range-editor" }, s)).value;
    assert.deepEqual(await pageLog(h, s), [
      `range before insertText ${JSON.stringify("One\nTwo")} old false`,
      `range input insertText ${JSON.stringify("One\nTwo")} 1 false`,
      `range before insertText ${JSON.stringify("!")}  false`,
      `range input insertText ${JSON.stringify("!")} 1 false`,
      "range before insertLineBreak null  false",
      "range input insertLineBreak null 2 false",
    ]);
    await h.ok("press_key", { key: "ControlOrMeta+Z", lane: "cdp" }, s);
    assert.equal((await h.ok("get", { target: "#range-editor" }, s)).value, afterEdits);
  });

  test("TYPE-E08 slowly normalizes a newline in a single-line input without Enter", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    const result = await h.ok("type", { target: "#q", text: "A\r\nB", slowly: true }, s);
    assert.equal(result.value, "AB");
    assert.deepEqual(await pageLog(h, s), []);
  });

  test("TYPE-E09 canceled beforeinput leaves a text input and its later events untouched", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    const result = await h.ok("type", { target: "#cancel", text: "new" }, s);
    assert.equal(result.value, "old");
    assert.deepEqual(await pageLog(h, s), [`cancel before insertText ${JSON.stringify("new")}`]);
  });

  test("TYPE-E10 an editor that reads its own text node back keeps every character", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    assert.equal((await h.ok("type", { target: "#fast", text: "gamma 3", slowly: true }, s)).value, "gamma 3");
    assert.equal((await h.ok("press_key", { key: "x" }, s)).defaultAction, "insertText");
    const state = await h.ok("evaluate", { function: "() => [document.getElementById('fast').childNodes.length, document.getElementById('fast').textContent]" }, s);
    assert.deepEqual(state.value, [1, "gamma 3x"]);
  });

  test("TYPE-E11 slowly stops at its time budget and types nothing afterwards", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    const r = await h.call("type", { target: "#slow", text: "x".repeat(20), slowly: true }, s);
    assert.equal(r.error.code, "TIMEOUT");
    assert.match(r.error.message, /typed \d+ of 20 characters before the time limit/);
    const length = "() => document.getElementById('slow').textContent.length";
    const typed = (await h.ok("evaluate", { function: length }, s)).value;
    assert.ok(typed > 0 && typed < 20, String(typed));
    await sleep(1000);
    assert.equal((await h.ok("evaluate", { function: length }, s)).value, typed);
  });

  test("KEY-E08 Ctrl+A selects a contenteditable editing host", async () => {
    const s = h.newSession();
    await freshPage(h, s, "editors.html");
    await h.ok("type", { target: "#range-editor", text: "One\nTwo" }, s);
    assert.equal((await h.ok("press_key", { target: "#range-editor", key: "Control+A" }, s)).defaultAction, "selectAll");
    await h.ok("press_key", { key: "X" }, s);
    assert.equal((await h.ok("get", { target: "#range-editor" }, s)).value, "X");
  });

  test("FORM-E01 / FORM-E02 / FORM-U01 fill_form sets text, checkbox, select; stops at the failing field", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r = await h.ok("fill_form", { fields: [{ target: "#name", value: "Ann" }, { target: "#agree", value: true }, { target: "#color", value: "Green" }] }, s);
    assert.equal(r.failed, null);
    assert.deepEqual(r.fields.map((/** @type {any} */ f) => f.value), ["Ann", true, ["g"]]);
    const bad = await h.ok("fill_form", { fields: [{ target: "#name", value: "Bob" }, { target: "#agree", value: "yes" }] }, s);
    assert.equal(bad.failed.index, 1);
    assert.equal(bad.failed.error.code, "INVALID_PARAMS");
    const missing = await h.ok("fill_form", { fields: [{ target: "#name", value: "Cy" }, { target: "#agree", value: false }, { target: "#nope", value: "x" }], timeout: 0.3 }, s);
    assert.deepEqual([missing.failed.index, missing.failed.error.code], [2, "TARGET_NOT_FOUND"]);
    assert.equal((await h.ok("get", { target: "#name", what: "value" }, s)).value, "Cy");
    assert.equal((await h.ok("get", { target: "#agree", what: "value" }, s)).value, false);
  });

  test("KEY-E01 / KEY-E02 Enter submits, Tab moves focus", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("type", { target: "#query", text: "q1" }, s);
    const enter = await h.ok("press_key", { key: "Enter", target: "#query" }, s);
    assert.equal(enter.defaultAction, "submit");
    await h.ok("click", { target: "#name" }, s);
    const tab = await h.ok("press_key", { key: "Tab" }, s);
    assert.equal(tab.defaultAction, "focus");
    const focused = await h.ok("evaluate", { function: "() => document.activeElement.id" }, s);
    assert.equal(focused.value, "tracked");
    assert.equal((await h.call("press_key", { key: "Foo" }, s)).error.code, "INVALID_PARAMS");
  });

  test("SCR-E01 / SCR-E06 scroll page and bring into view", async () => {
    const s = h.newSession();
    await freshPage(h, s, "table.html");
    const down = await h.ok("scroll", { direction: "down" }, s);
    assert.ok(down.after.y > down.before.y);
    const bottom = await h.ok("scroll", { to: "bottom" }, s);
    assert.equal(bottom.atEnd, true);
    const top = await h.ok("scroll", { to: "top" }, s);
    assert.equal(top.after.y, 0);
  });
});

describe("extension health", () => {
  test("API-E01 the extension's Errors page stays empty", async () => {
    assert.deepEqual(await h.extensionErrors(), []);
  });
});
